# Routine

An installable web app for tracking a weekly routine: tick off each day, review the week, and see completion statistics.

- `index.html` – the whole app (UI, stats, sync logic)
- `supabase.js` – bundled Supabase client (v2.110.0) so the app opens offline
- `sw.js` – service worker that caches the app shell for offline use
- `manifest.webmanifest`, `icons/` – home-screen install metadata

Data lives in a Supabase project (`routine` and `logs` tables, row-level security, sign-ups limited to one account).
The key in `index.html` is a publishable key; it only grants what the database's security rules allow.
