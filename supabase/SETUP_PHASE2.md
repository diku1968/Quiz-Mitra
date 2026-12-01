# Phase 2 Manual Setup Checklist — Supabase Free Plan (New API Key Format)

No credentials have been invented or hardcoded. Complete these steps in your Supabase Free Plan dashboard:

## 1. Create a Supabase Free Plan Project
1. Sign in to [supabase.com](https://supabase.com) and create a new **Free Plan** project named `quizmitra`.
2. Choose a region closest to your primary users and save your database password safely outside this repository.
3. Never enable paid upgrades or add a billing card unless you choose to later.

## 2. Configure Frontend Environment Variables (Publishable Key Only)
1. Copy `.env.example` to `.env` (gitignored) or configure your deployment environment variables:
   - `VITE_SUPABASE_URL` -> Project URL from **Project Settings -> API Keys / Data API**
   - `VITE_SUPABASE_PUBLISHABLE_KEY` -> Your `sb_publishable_...` key (safe for browser use ONLY with RLS enabled)
   - `VITE_SITE_URL` -> Your application URL (e.g. `http://localhost:3000` locally, or your Cloudflare Pages URL in production)
2. **Server-Side Secret Keys (`sb_secret_...`)**:
   - **NEVER** put any `sb_secret_` key in `.env`, `VITE_` variables, HTML/CSS/JS, browser bundles, or GitHub.
   - Configure `sb_secret_` keys **exclusively** via server-side Supabase Edge Function secrets (`supabase secrets set SUPABASE_SECRET_KEY=...` or Supabase Dashboard -> **Edge Functions -> Secrets**).

## 3. Configure Supabase Authentication
1. Go to **Authentication -> Providers -> Email** and ensure **Email** provider is enabled.
2. Go to **Authentication -> URL Configuration**:
   - **Site URL**: Your `VITE_SITE_URL` value
   - **Redirect URLs**:
     - `<VITE_SITE_URL>/login.html`
     - `<VITE_SITE_URL>/login.html?mode=recovery`
     - `<VITE_SITE_URL>/dashboard.html`
     - `<VITE_SITE_URL>/profile.html`

## 4. Run Database Migrations & Verify RLS
Run the SQL files in order via **Supabase SQL Editor** (or `supabase db push` via Supabase CLI):
1. `supabase/migrations/202611290001_initial_schema.sql`
2. `supabase/migrations/202611290002_rls_and_storage.sql`
3. Execute `supabase/tests/rls_verification.sql` in SQL Editor and confirm the notice:
   `ALL QUIZMITRA RLS ALLOW/DENY TESTS PASSED.` (runs inside a transaction and rolls back cleanly).

## 5. Verify Scoped Realtime & Storage
1. Under **Database -> Publications -> supabase_realtime**, confirm ONLY `public.live_games` and `public.game_players` are enabled (to conserve Free-Tier Realtime message quota).
2. Under **Storage**, confirm the `quiz-media` bucket exists with 300 KB max file size and allowed MIME types `image/jpeg`, `image/png`, `image/webp`.

## 6. Promote Your Initial Admin Account (Server-Only SQL)
1. Register your owner account via `/signup.html`.
2. In **Supabase SQL Editor**, run:
   ```sql
   update public.profiles
   set role = 'admin'
   where id = (
     select id from auth.users where email = 'YOUR_ADMIN_EMAIL@example.com'
   );
   ```
3. Confirm in `/profile.html` that your account role now displays `admin`. Ordinary users cannot change their role from the browser.

## Free-Tier Note
Supabase Free projects automatically pause after **7 days of inactivity**. If paused, open the Supabase Dashboard and click **Restore project** — QuizMitra will display a clear notice rather than failing silently.
