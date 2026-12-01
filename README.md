# QuizMitra — Play. Learn. Compete.

**QuizMitra** is an open, responsive, Kahoot-inspired quiz platform built with pure **HTML5, CSS3, and Vanilla JavaScript ES Modules**, powered by the **Supabase Free Plan** and hosted on **Cloudflare Pages**.

Designed for classrooms, study groups, colleges, and community events, QuizMitra supports **Live Multiplayer Games** (with 6-digit PIN join and guest participation), **Self Play Quizzes**, a multilingual **Quiz Creator** (English, Hindi, and Gujarati), and a role-protected **Admin Moderation Dashboard**—all within strict free-tier limits.

---

## 1. Project Introduction

QuizMitra makes interactive learning fast, accessible, and free to host:
- **Zero frontend frameworks**: Built cleanly with semantic HTML5, modular CSS3, and native ES Modules (no React, Next.js, Vue, or paid UI libraries).
- **Server-authoritative gameplay**: Answer keys never leave the server; timers, speed-weighted scoring, leaderboards, and game states are verified inside Supabase Edge Functions.
- **Free-tier first**: Engineered with pagination, client-side image compression (`<= 300 KB`), rate limiting, scoped Realtime subscriptions with guaranteed cleanup, and graceful limit/paused-project error handling.

---

## 2. Features

- **Live Multiplayer Quiz (`host.html`, `join.html`, `game-screen.html`)**
  - Cryptographically random 6-digit active Game PINs with collision retry.
  - Guest and registered player join with unique per-game nicknames and reconnect token recovery.
  - Full 10-state server-managed lifecycle (`WAITING`, `QUESTION_START`, `ANSWER_SUBMISSION`, `ANSWER_LOCKED`, `ANSWER_REVEAL`, `LEADERBOARD`, `NEXT_QUESTION`, `PAUSED`, `CANCELLED`, `FINAL_RESULTS`).
  - Host controls: Start, Reveal Answer, Next / Skip Question, Pause / Resume, End Game, plus Winner Podium.
  - Usage-conscious Supabase Realtime sync (one channel per live game, auto-cleaned on `pagehide`, `beforeunload`, and terminal states).
- **Self Play Quiz (`discover.html`, `play.html`, `results.html`)**
  - Public quiz discovery with search, category, language filters, and database pagination.
  - Solo countdown play with instant server-verified answer feedback, explanations, accuracy tracking, and replay.
- **Multilingual Quiz Creator (`create-quiz.html`, `my-quizzes.html`)**
  - Create, edit, duplicate, reorder, preview, save drafts, and publish quizzes in **English**, **Hindi (हिन्दी)**, and **Gujarati (ગુજરાતી)**.
  - Configurable timers (`5s`, `10s`, `20s`, `30s`, `60s`, `90s`), points (`500`, `1000`, `1500`, `2000`), visibility (`Public` / `Private`), and automatic client-side image compression (`<= 300 KB`).
- **Role-Based Access & Moderation (`dashboard.html`, `profile.html`, `admin.html`)**
  - **Admin**: View platform stats, approve/reject/unpublish/delete quizzes, manage categories, suspend/reactivate accounts, and resolve content reports.
  - **Registered User**: Create/manage own quizzes, host live games, play quizzes, and view personal attempt & hosting history.
  - **Guest**: Join public live games with a PIN + nickname and play public Self Play quizzes without creating an account.

---

## 3. Screenshots

> _Add production screenshots here after deploying your Cloudflare Pages instance:_
> - `docs/screenshots/home.png` — Landing page & quick Join-by-PIN arena
> - `docs/screenshots/create-quiz.png` — Multilingual Quiz Creator with live preview
> - `docs/screenshots/live-host.png` — Live Host lobby, countdown & leaderboard
> - `docs/screenshots/live-player.png` — Mobile dual-coded answer tiles & podium
> - `docs/screenshots/admin.png` — Admin moderation & category management

---

## 4. Technology Stack

| Layer | Technology | Tier |
|---|---|---|
| **Frontend** | HTML5, CSS3, Vanilla JavaScript (ES Modules), Vite (static multi-page bundler) | Free / Open Source |
| **Hosting** | Cloudflare Pages (connected to public GitHub repo `quizmitra`) | Free Plan |
| **Auth** | Supabase Auth (Email/Password, Password Reset, PKCE session persistence) | Free Plan |
| **Database** | Supabase PostgreSQL with Row Level Security (RLS) on all tables | Free Plan |
| **Realtime** | Supabase Realtime (scoped strictly to `live_games` and `game_players`) | Free Plan |
| **Server Logic** | 14 Supabase Edge Functions (Deno / TypeScript) | Free Plan |
| **Media Storage** | Supabase Storage (`quiz-media` bucket, `300 KB` file cap, JPEG/PNG/WebP) | Free Plan |

---

## 5. Local Setup

### Prerequisites
- **Node.js 20+** and **npm**
- **Supabase CLI** (for deploying migrations and Edge Functions)

### Install & Run Locally

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/quizmitra.git
cd quizmitra

# 2. Install dependencies
npm install

# 3. Create your local environment file (never commit .env.local)
cp .env.example .env.local
# Edit .env.local with your Supabase Project URL and Publishable key (sb_publishable_...)

# 4. Start the local dev server (http://localhost:3000)
npm run dev

# 5. Run automated QA & security tests
npm test

# 6. Build static production output into dist/
npm run build
```

> **Preview Mode without Supabase**: If `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are not configured yet, QuizMitra renders cleanly in interactive local preview mode without crashing or making failing network requests.

---

## 6. Supabase Setup

1. Create a free project at [supabase.com](https://supabase.com/) (stay on the **Free** plan; do not enable paid add-ons).
2. In your Supabase Dashboard, go to **Project Settings → API Keys** and copy:
   - **Project URL** → `VITE_SUPABASE_URL`
   - **Publishable Key (`sb_publishable_...`)** → `VITE_SUPABASE_PUBLISHABLE_KEY`
   - **Secret Key (`sb_secret_...`)** → Store **ONLY** in Supabase Edge Function secrets (never in frontend files, `.env.local` `VITE_*` variables, browser bundles, or GitHub).
3. In **Authentication → URL Configuration**, set:
   - **Site URL**: Your production Cloudflare Pages URL (e.g. `https://quizmitra.pages.dev`)
   - **Redirect URLs**:
     - `http://localhost:3000/login.html`
     - `http://localhost:3000/dashboard.html`
     - `https://<your-pages-domain>/login.html`
     - `https://<your-pages-domain>/dashboard.html`

See `/supabase/SETUP_PHASE2.md` for additional step-by-step setup and Admin promotion notes.

---

## 7. Database Migration Instructions

Link your local workspace to your Supabase project and apply both migrations:

```bash
supabase login
supabase link --project-ref <YOUR_PROJECT_REF>
supabase db push
```

This applies:
1. `supabase/migrations/202611290001_initial_schema.sql` — Creates all 11 application tables (`profiles`, `categories`, `quizzes`, `questions`, `quiz_answer_keys`, `live_games`, `game_players`, `game_answers`, `quiz_results`, `reports`, `game_events`) plus internal `rate_limits`, active-PIN uniqueness index, and the privilege-escalation protection trigger.
2. `supabase/migrations/202611290002_rls_and_storage.sql` — Enables RLS on all 12 tables, revokes client read access to `game_players.reconnect_token_hash`, scopes Realtime to `live_games` and `game_players`, and configures the bounded `quiz-media` Storage bucket (`300 KB` max).

### Verify RLS & Promote Your First Admin
- Run `/supabase/tests/rls_verification.sql` in the **Supabase SQL Editor** to verify that anonymous/browser roles cannot read `quiz_answer_keys` or escalate their own role.
- To promote your own account to Admin (browser-side role edits are permanently blocked by trigger):
  ```sql
  update public.profiles
  set role = 'admin'
  where id = '<YOUR_AUTH_USER_UUID>';
  ```

---

## 8. Edge Function Deployment Instructions

Configure server-side Edge Function secrets first (never put `sb_secret_...` in frontend env vars):

```bash
supabase secrets set \
  SUPABASE_SECRET_KEY="sb_secret_your_secret_key_here" \
  ALLOWED_ORIGINS="https://quizmitra.pages.dev,http://localhost:3000"
```

Deploy all 14 Edge Functions:

```bash
for fn in \
  create-quiz \
  publish-quiz \
  verify-selfplay-answer \
  calculate-results \
  create-game \
  join-game \
  start-game \
  submit-answer \
  reveal-answer \
  next-question \
  pause-game \
  resume-game \
  end-game \
  moderate-quiz
do
  supabase functions deploy "$fn"
done
```

> Note: Public guest/self-play functions (`join-game`, `submit-answer`, `verify-selfplay-answer`, `calculate-results`) support unauthenticated guests while verifying player reconnect tokens or public quiz status server-side. If your Supabase project enforces JWT verification at the Edge gateway by default, deploy those four with `--no-verify-jwt`:
> ```bash
> supabase functions deploy join-game --no-verify-jwt
> supabase functions deploy submit-answer --no-verify-jwt
> supabase functions deploy verify-selfplay-answer --no-verify-jwt
> supabase functions deploy calculate-results --no-verify-jwt
> ```

---

## 9. Environment Configuration

Only **public** configuration variables belong in frontend `.env.local` or Cloudflare Pages:

| Variable | Scope | Description |
|---|---|---|
| `VITE_SUPABASE_URL` | Frontend (Public) | Your Supabase Project URL (`https://<project-ref>.supabase.co`) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Frontend (Public) | Your Supabase Publishable API key (`sb_publishable_...`) |
| `VITE_SITE_URL` | Frontend (Public) | Canonical site URL for auth redirects (e.g. `https://quizmitra.pages.dev`) |
| `SUPABASE_SECRET_KEY` | **Edge Functions Only (Private)** | Server-side Supabase secret key (`sb_secret_...`), set via `supabase secrets set` |
| `ALLOWED_ORIGINS` | **Edge Functions Only (Private)** | Comma-separated allowed CORS origins for your Cloudflare Pages & local URLs |

The frontend client (`js/core/supabase-client.js`) explicitly blocks initialization if a `sb_secret_` or `service_role` string is ever accidentally supplied to `VITE_SUPABASE_PUBLISHABLE_KEY`.

---

## 10. Cloudflare Pages Deployment

1. Create a **public** GitHub repository named `quizmitra` and push your code (double-check that `.env.local` and any private keys are excluded by `.gitignore`).
2. In the [Cloudflare Dashboard](https://dash.cloudflare.com/), go to **Workers & Pages → Create → Pages → Connect to Git**.
3. Select the `quizmitra` repository and configure:
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. Under **Settings → Environment variables** (Production & Preview), add ONLY the 3 public variables:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_PUBLISHABLE_KEY`
   - `VITE_SITE_URL` (e.g. `https://quizmitra.pages.dev`)
5. Deploy! The build automatically copies `/_redirects` (clean extensionless routes like `/discover`, `/join`, `/host`) and `/_headers` (security headers) into `dist/`.

---

## 11. Security Notes

- **Answer-Key Isolation**: Correct answers and explanations live exclusively in `public.quiz_answer_keys`. RLS denies all read access to guests and non-owner players; scoring runs strictly inside Edge Functions.
- **Role-Escalation Defense**: A `BEFORE UPDATE` PostgreSQL trigger (`prevent_profile_privilege_escalation`) blocks any browser client from modifying `profiles.role` or `profiles.is_active`. Every Admin action in `moderate-quiz` independently verifies `auth.role === 'admin'` server-side.
- **Anti-Cheat Live Gameplay**:
  - 6-digit Game PINs are generated via `crypto.getRandomValues` with active-game uniqueness enforced by a PostgreSQL partial unique index.
  - Answer submissions are validated against server-stored `question_deadline_at` (plus a `1.5s` network grace window), duplicate submissions are rejected via unique constraint, and `submit-answer` never reveals correctness before `reveal-answer`.
  - Guest player reconnect tokens are stored as SHA-256 hashes in `game_players.reconnect_token_hash`, with column-level `REVOKE SELECT` from `anon` and `authenticated`.
- **XSS & DOM Safety**: All user-generated text (titles, questions, options, nicknames, moderation notes) is rendered strictly via `textContent` and safe DOM node builders—zero raw `innerHTML` sinks or inline scripts.
- **No Secret Leakage**: `.gitignore` blocks `.env*`, `*service-role*`, and `*sb_secret*`. Automated QA tests verify zero secrets in source files and compiled `dist/` bundles.

---

## 12. Free-Tier Limitations

QuizMitra is designed to run strictly on free tiers with **no automatic paid upgrades or billing**:

- **Supabase Free Inactivity Auto-Pause**: Supabase Free projects automatically pause after **7 consecutive days of inactivity**. When paused, QuizMitra shows a clear maintenance/paused message instead of crashing; sign in to the Supabase Dashboard and click **Restore project** to resume.
- **Realtime Connection Quota**: Each live game uses a single scoped Realtime channel (`game:<gameId>`) listening only to `live_games` and `game_players`, and automatically unsubscribes on `pagehide`, `beforeunload`, `FINAL_RESULTS`, and `CANCELLED`. Very large simultaneous rooms may approach Supabase Free concurrent connection limits (typically up to 200 concurrent connections).
- **Storage & Image Cap**: Uploaded cover and question images are automatically compressed in the browser to WebP/JPEG at **<= 300 KB** before upload and enforced by the `quiz-media` Storage bucket limit to stay well inside the Supabase Free storage quota (1 GB).
- **Rate Limits**: Server-side rate limiting protects quiz creation, live game creation, game joins, and moderation endpoints against excessive requests; when triggered, users receive a clear HTTP `429` retry message.
- **Cloudflare Pages Free**: Unlimited static requests and bandwidth with standard free-tier build minute limits.

---

## License

_No license file has been added yet. Please choose your preferred open-source license (such as MIT or Apache-2.0) before publishing to GitHub._
