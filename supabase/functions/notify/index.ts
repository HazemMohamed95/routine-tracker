// Routine reminders.
//   POST with header x-cron-secret       -> send any reminders due now (called every minute by pg_cron)
//   POST {mode:"mark", date, id, sig}    -> tick a task from a notification's "Done" button (HMAC-signed)
//   POST {mode:"test"} + user's JWT      -> send a test notification to every subscribed device
//   POST {mode:"key"}                    -> the public application server key the app subscribes with
// Secrets live in public.notify_config (RLS, no policies: service role only). The VAPID key pair is
// generated here on first use, so no secret ever leaves the server.
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.110.0";
import { CalculationMethod, Coordinates, PrayerTimes } from "npm:adhan@4.4.6";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
let CFG: Record<string, string> | null = null;
async function config() {
  if (CFG) return CFG;
  const read = async () => Object.fromEntries(((await sb.from("notify_config").select("key, value")).data ?? []).map((r) => [r.key, r.value]));
  let c = await read();
  if (!c.vapid_keys) {
    const keys = await webpush.generateVapidKeys({ extractable: true });
    await sb.from("notify_config").upsert([
      { key: "vapid_keys", value: JSON.stringify(await webpush.exportVapidKeys(keys)) },
      { key: "vapid_public", value: await webpush.exportApplicationServerKey(keys) },
    ], { onConflict: "key", ignoreDuplicates: true });
    c = await read(); // re-read so concurrent first runs agree on one key pair
  }
  return (CFG = c);
}
const APP_URL = "https://hazemmohamed95.github.io/routine-tracker/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Item = { id: string; time: string; title: string; cat: string; prayer?: boolean; pt?: string; rel?: { p: string; off: number } };
type Loc = { lat: number; lng: number; tz: string; method?: string };
const LOC0: Loc = { lat: 29.9389, lng: 30.9139, tz: "Africa/Cairo", method: "Egyptian" };

// Same calculation as the app (adhan, Egyptian method) so reminders follow the real prayer times each day.
function prayerTimes(date: string, loc?: Partial<Loc>) {
  const L = { ...LOC0, ...(loc ?? {}) };
  const [y, m, d] = date.split("-").map(Number);
  // deno-lint-ignore no-explicit-any
  const par = ((CalculationMethod as any)[L.method ?? "Egyptian"] ?? CalculationMethod.Egyptian)();
  const t = new PrayerTimes(new Coordinates(L.lat, L.lng), new Date(y, m - 1, d, 12), par);
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: L.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const mm = (x: Date) => { const p = Object.fromEntries(f.formatToParts(x).map((q) => [q.type, q.value])); return +p.hour * 60 + +p.minute; };
  return { fajr: mm(t.fajr), sunrise: mm(t.sunrise), dhuhr: mm(t.dhuhr), asr: mm(t.asr), maghrib: mm(t.maghrib), isha: mm(t.isha) } as Record<string, number>;
}
const fmt12 = (x: number) => { x = ((x % 1440) + 1440) % 1440; const h = Math.floor(x / 60); return `${h % 12 || 12}:${String(x % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
// deno-lint-ignore no-explicit-any
function itemsFor(routine: any, date: string): Item[] {
  const items: Item[] = routine?.days?.[dayOf(date)]?.items ?? [];
  if (!items.some((i) => i.pt || i.rel)) return items;
  let pt: Record<string, number>;
  try { pt = prayerTimes(date, routine?.loc); } catch { return items; }
  return items
    .map((i) => {
      const m = i.pt && pt[i.pt] != null ? pt[i.pt] : i.rel && pt[i.rel.p] != null ? pt[i.rel.p] + (+i.rel.off || 0) : null;
      return m == null ? i : { ...i, time: fmt12(m) };
    })
    .map((i, n) => [i, n] as const)
    .sort((a, b) => toMin(a[0].time) - toMin(b[0].time) || a[1] - b[1])
    .map((x) => x[0]);
}
const DEFAULTS = {
  enabled: true, lead: 0, summary: true, summaryTime: "21:30", tz: "Africa/Cairo",
  cats: { fa: true, gy: true, wk: true, ml: true, hm: true, sl: true },
};

let appServer: webpush.ApplicationServer | null = null;
async function server() {
  if (!appServer) {
    const keys = await webpush.importVapidKeys(JSON.parse((await config()).vapid_keys), { extractable: false });
    appServer = await webpush.ApplicationServer.new({ contactInformation: APP_URL, vapidKeys: keys });
  }
  return appServer;
}

function nowIn(tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
    }).formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, day: String(p.weekday).toLowerCase().slice(0, 3) };
}
const toMin = (t: string) => {
  const m = /(\d+):(\d+)\s*(am|pm)?/i.exec(t || "");
  if (!m) return -1;
  let h = +m[1];
  if (m[3]) { h %= 12; if (m[3].toLowerCase() === "pm") h += 12; }
  return h * 60 + +m[2];
};
const dayOf = (date: string) => ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(date + "T12:00:00Z").getUTCDay()];

async function sign(s: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode((await config()).action_secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(s)));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pushAll(payload: Record<string, unknown>) {
  const { data: subs } = await sb.from("push_subscriptions").select("endpoint, sub");
  const srv = await server();
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await srv.subscribe(s.sub).pushTextMessage(JSON.stringify(payload), { urgency: webpush.Urgency.High, ttl: 3600 });
      sent++;
    } catch (e) {
      if (e instanceof webpush.PushMessageError && e.isGone()) {
        await sb.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
      } else console.error("push failed", String(e));
    }
  }
  return sent;
}

async function claim(date: string, key: string) {
  const { data, error } = await sb.from("notifications_sent").upsert({ date, key }, { onConflict: "date,key", ignoreDuplicates: true }).select();
  return !error && (data?.length ?? 0) > 0;
}

async function tick() {
  const { data: st } = await sb.from("settings").select("data").eq("id", "notifications").maybeSingle();
  const cfg = { ...DEFAULTS, ...(st?.data ?? {}), cats: { ...DEFAULTS.cats, ...(st?.data?.cats ?? {}) } };
  if (!cfg.enabled) return { skipped: "disabled" };
  const now = nowIn(cfg.tz);
  const { data: r } = await sb.from("routine").select("data").eq("id", "current").maybeSingle();
  const items: Item[] = itemsFor(r?.data, now.date);
  const { data: lg } = await sb.from("logs").select("data").eq("date", now.date).maybeSingle();
  const done: Record<string, boolean> = lg?.data?.done ?? {};
  let sent = 0;
  for (const it of items) {
    if (cfg.cats[it.cat as keyof typeof cfg.cats] === false || done[it.id]) continue;
    const due = toMin(it.time) - (+cfg.lead || 0);
    if (due < 0 || now.min < due || now.min > due + 3) continue; // 3-minute window covers a missed cron run
    if (!(await claim(now.date, it.id))) continue;
    const soon = +cfg.lead > 0 ? `In ${cfg.lead} min · ${it.time}` : it.time;
    sent += await pushAll({
      title: it.prayer ? `Time for ${it.title}` : it.title,
      body: `${soon}. Tap Done once it's finished.`,
      tag: `${now.date}-${it.id}`, date: now.date, id: it.id, sig: await sign(`${now.date}|${it.id}`), kind: "item",
    });
  }
  if (cfg.summary) {
    const at = toMin(cfg.summaryTime);
    if (at >= 0 && now.min >= at && now.min <= at + 3 && items.length && (await claim(now.date, "summary"))) {
      const left = items.filter((i) => !done[i.id]);
      const c = items.length - left.length;
      sent += await pushAll({
        title: `${c} of ${items.length} done today`,
        body: left.length ? `Still open: ${left.slice(0, 4).map((i) => i.title).join(", ")}${left.length > 4 ? "…" : ""}` : "Everything ticked off. Great day.",
        tag: `${now.date}-summary`, kind: "summary",
      });
    }
  }
  if (now.min === 3 * 60) await sb.from("notifications_sent").delete().lt("sent_at", new Date(Date.now() - 14 * 864e5).toISOString());
  return { date: now.date, minute: now.min, sent };
}

async function mark(date: string, id: string, sig: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[\w-]{1,60}$/.test(id) || sig !== (await sign(`${date}|${id}`))) return json({ error: "bad signature" }, 403);
  const { data: lg } = await sb.from("logs").select("data").eq("date", date).maybeSingle();
  const log = lg?.data ?? { date, day: dayOf(date), done: {} };
  if (!log.plan?.length) {
    const { data: r } = await sb.from("routine").select("data").eq("id", "current").maybeSingle();
    log.plan = itemsFor(r?.data, date).map((i: Item) => ({ id: i.id, time: i.time, title: i.title, cat: i.cat, prayer: !!i.prayer }));
  }
  log.done = { ...(log.done ?? {}), [id]: true };
  // record the finish time (local "HH:MM") so on-time stats include ticks made from notifications
  const { data: st } = await sb.from("settings").select("data").eq("id", "notifications").maybeSingle();
  const now = nowIn(st?.data?.tz || DEFAULTS.tz);
  if (now.date === date) log.at = { ...(log.at ?? {}), [id]: `${String(Math.floor(now.min / 60)).padStart(2, "0")}:${String(now.min % 60).padStart(2, "0")}` };
  log.updatedAt = new Date().toISOString();
  const { error } = await sb.from("logs").upsert({ date, data: log });
  return error ? json({ error: error.message }, 500) : json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const cfg = await config();
  const cron = req.headers.get("x-cron-secret");
  if (cron && cfg.cron_secret && cron === cfg.cron_secret) return json(await tick());
  const body = await req.json().catch(() => ({}));
  if (body.mode === "key") return json({ key: cfg.vapid_public });
  if (body.mode === "mark") return await mark(String(body.date), String(body.id), String(body.sig));
  if (body.mode === "test") {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data.user) return json({ error: "sign in first" }, 401);
    const sent = await pushAll({ title: "Notifications are on", body: "You'll get a reminder when each task in your routine is due.", tag: "test", kind: "test" });
    return json({ sent });
  }
  return json({ error: "unauthorized" }, 401);
});
