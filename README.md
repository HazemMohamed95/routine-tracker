# Routine

An installable web app for tracking a weekly routine: tick off each day, review the week, and see completion statistics.

- `index.html` – the whole app (UI, stats, sync logic)
- `supabase.js` – bundled Supabase client (v2.110.0) so the app opens offline
- `sw.js` – service worker that caches the app shell for offline use
- `manifest.webmanifest`, `icons/` – home-screen install metadata

Data lives in a Supabase project (`routine` and `logs` tables, row-level security, sign-ups limited to one account).
The key in `index.html` is a publishable key; it only grants what the database's security rules allow.

## Reminders

- `supabase/functions/notify/` – Edge Function that sends Web Push reminders. A `pg_cron` job calls it every minute;
  it reminds you of each task that is due (and not yet ticked) and sends an evening summary.
  Notifications have a **Done** button that ticks the task via an HMAC-signed request.
- Secrets (VAPID keys, cron and action secrets) are generated server-side and kept in `public.notify_config`,
  which has row-level security with no policies, so only the server can read it.
- Settings (timing, categories, summary) are edited in the app's Reminders tab and stored in `public.settings`.
