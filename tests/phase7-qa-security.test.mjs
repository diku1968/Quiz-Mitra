import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {CONFIG, getLanguageLabel} from '../js/core/config.js';
import {
  computeRemainingSeconds,
  isTerminalGameState,
  sortLeaderboard,
} from '../js/core/game-service.js';
import {
  formatSupabaseError,
  getSupabaseClient,
  getSupabaseConfig,
  isSupabaseConfigured,
} from '../js/core/supabase-client.js';

const ALL_HTML_PAGES = [
  'index.html',
  'login.html',
  'signup.html',
  'dashboard.html',
  'discover.html',
  'create-quiz.html',
  'my-quizzes.html',
  'join.html',
  'host.html',
  'play.html',
  'game-screen.html',
  'results.html',
  'profile.html',
  'admin.html',
];

const ALL_EDGE_FUNCTIONS = [
  'create-quiz',
  'publish-quiz',
  'verify-selfplay-answer',
  'calculate-results',
  'create-game',
  'join-game',
  'start-game',
  'submit-answer',
  'reveal-answer',
  'next-question',
  'pause-game',
  'resume-game',
  'end-game',
  'moderate-quiz',
];

function listFilesRecursive(dir, extFilter) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, extFilter));
    } else if (!extFilter || extFilter.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

/* ============================================================================
 * 1. AUTHENTICATION & SUPABASE CONFIGURATION SAFETY
 * ========================================================================== */

test('Auth/Config: seamlessly uses public GitHub Pages defaults and rejects placeholders and sb_secret_ keys in browser', () => {
  const prevWindow = globalThis.window;
  try {
    // Missing env / window config automatically falls back to permanent public credentials
    globalThis.window = {location: {origin: 'https://quizmitra.pages.dev'}};
    assert.equal(isSupabaseConfigured(), true);
    assert.equal(getSupabaseConfig().url, 'https://osoimvmrzivjkmwplmuv.supabase.co');

    // Placeholder key must be rejected
    globalThis.window.__QUIZMITRA_CONFIG__ = {
      VITE_SUPABASE_URL: 'https://YOUR_PROJECT_REF.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_YOUR_KEY_HERE',
    };
    assert.equal(isSupabaseConfigured(), false);
    assert.equal(getSupabaseClient(), null);

    // Server-side secret key format must NEVER be accepted in browser
    globalThis.window.__QUIZMITRA_CONFIG__ = {
      VITE_SUPABASE_URL: 'https://realproj.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_super_secret_should_fail',
    };
    assert.equal(isSupabaseConfigured(), false);

    // Non-HTTPS non-localhost URL must be rejected
    globalThis.window.__QUIZMITRA_CONFIG__ = {
      VITE_SUPABASE_URL: 'http://insecure.example.com',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_valid_token_12345',
    };
    assert.equal(isSupabaseConfigured(), false);

    // Valid HTTPS URL + sb_publishable_ key passes configuration check
    globalThis.window.__QUIZMITRA_CONFIG__ = {
      VITE_SUPABASE_URL: 'https://realproj.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_valid_token_12345',
      VITE_SITE_URL: 'http://localhost:5173',
    };
    assert.equal(isSupabaseConfigured(), true);
    assert.equal(getSupabaseConfig().siteUrl, 'https://quizmitra.pages.dev');
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test('Auth/Free-Tier: formats 429 rate-limit and 503/paused Supabase errors gracefully', () => {
  const rateMsg = formatSupabaseError({status: 429, message: 'Too many requests'});
  assert.match(rateMsg, /rate limit/i);

  const pausedMsg = formatSupabaseError({status: 503, message: 'Project is paused'});
  assert.match(pausedMsg, /pause|inactivity|Supabase dashboard/i);

  const invalidLogin = formatSupabaseError({message: 'Invalid login credentials'});
  assert.match(invalidLogin, /Incorrect email or password/i);
});

test('Auth: login/signup/profile implement password reset, recovery, and never store passwords in tables', () => {
  const schemaSql = fs.readFileSync('supabase/migrations/202611290001_initial_schema.sql', 'utf8');
  assert.doesNotMatch(schemaSql, /\bpassword_hash\b|\bplain_password\b|\buser_password\b/i);

  const authService = fs.readFileSync('js/core/auth-service.js', 'utf8');
  assert.match(authService, /resetPasswordForEmail/);
  assert.match(authService, /updateUser\(\{password/);
  assert.match(authService, /signOut/);

  const loginHtml = fs.readFileSync('login.html', 'utf8');
  assert.match(loginHtml, /id="reset-form"/);
  assert.match(loginHtml, /id="recovery-panel"/);
});

/* ============================================================================
 * 2. QUIZ & SELF PLAY INTEGRITY
 * ========================================================================== */

test('Quiz/SelfPlay: public play queries never read quiz_answer_keys and delegate scoring to Edge Functions', () => {
  const selfPlayService = fs.readFileSync('js/core/selfplay-service.js', 'utf8');
  assert.doesNotMatch(selfPlayService, /\.from\(['"]quiz_answer_keys['"]\)/);
  assert.match(selfPlayService, /verify-selfplay-answer/);
  assert.match(selfPlayService, /calculate-results/);

  const verifyFn = fs.readFileSync('supabase/functions/verify-selfplay-answer/index.ts', 'utf8');
  assert.match(verifyFn, /from\('quiz_answer_keys'\)/);
  assert.match(verifyFn, /quiz\.status === 'published' && quiz\.visibility === 'public'/);
  assert.match(verifyFn, /Access denied for private or draft quiz/);

  const resultsFn = fs.readFileSync('supabase/functions/calculate-results/index.ts', 'utf8');
  assert.match(resultsFn, /from\('quiz_answer_keys'\)/);
  assert.match(resultsFn, /from\('quiz_results'\)\s*\.insert/);
});

test('Config: supports English, Hindi, Gujarati, required timers, points, and 300 KB image cap', () => {
  assert.deepEqual(CONFIG.TIMER_OPTIONS, [5, 10, 20, 30, 60, 90]);
  assert.deepEqual(CONFIG.POINTS_OPTIONS, [500, 1000, 1500, 2000]);
  assert.equal(CONFIG.MAX_IMAGE_BYTES, 300 * 1024);
  assert.equal(getLanguageLabel('en'), 'English');
  assert.match(getLanguageLabel('hi'), /Hindi/);
  assert.match(getLanguageLabel('gu'), /Gujarati/);
});

/* ============================================================================
 * 3. LIVE MULTIPLAYER GAME STATE MACHINE, SCORING & CLEANUP
 * ========================================================================== */

test('LiveGame: defines all 10 required game states and terminal-state detection', () => {
  const requiredStates = [
    'WAITING',
    'QUESTION_START',
    'ANSWER_SUBMISSION',
    'ANSWER_LOCKED',
    'ANSWER_REVEAL',
    'LEADERBOARD',
    'NEXT_QUESTION',
    'PAUSED',
    'CANCELLED',
    'FINAL_RESULTS',
  ];
  for (const state of requiredStates) {
    assert.equal(CONFIG.GAME_STATES[state], state);
  }
  assert.equal(isTerminalGameState('FINAL_RESULTS'), true);
  assert.equal(isTerminalGameState('CANCELLED'), true);
  assert.equal(isTerminalGameState('ANSWER_SUBMISSION'), false);
  assert.equal(isTerminalGameState('PAUSED'), false);
});

test('LiveGame: leaderboard sorting orders by score descending then joined_at ascending', () => {
  const sorted = sortLeaderboard([
    {id: '3', nickname: 'Riya', score: 1500, joined_at: '2026-11-30T10:02:00Z'},
    {id: '1', nickname: 'Aarav', score: 2000, joined_at: '2026-11-30T10:03:00Z'},
    {id: '2', nickname: 'Dev', score: 1500, joined_at: '2026-11-30T10:01:00Z'},
  ]);
  assert.deepEqual(
    sorted.map((p) => p.nickname),
    ['Aarav', 'Dev', 'Riya'],
  );
});

test('LiveGame: computeRemainingSeconds clamps expired deadlines to zero', () => {
  assert.equal(computeRemainingSeconds(null), 0);
  const pastIso = new Date(Date.now() - 5000).toISOString();
  assert.equal(computeRemainingSeconds(pastIso), 0);
  const futureIso = new Date(Date.now() + 9500).toISOString();
  const remaining = computeRemainingSeconds(futureIso);
  assert.ok(remaining >= 9 && remaining <= 10, `Expected 9-10s, got ${remaining}`);
});

test('LiveGame: Edge Functions enforce host-only controls, unique PIN/nickname, deadline grace, and zero answer leaks', () => {
  // All 14 Edge Functions exist
  for (const fnName of ALL_EDGE_FUNCTIONS) {
    const fnPath = path.join('supabase', 'functions', fnName, 'index.ts');
    assert.equal(fs.existsSync(fnPath), true, `Missing Edge Function: ${fnPath}`);
  }

  // PIN generation uses Web Crypto CSPRNG and retries on 23505 collision
  const helpers = fs.readFileSync('supabase/functions/_shared/game-helpers.ts', 'utf8');
  assert.match(helpers, /crypto\.getRandomValues/);
  assert.match(helpers, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(helpers, /ANSWER_DEADLINE_GRACE_MS/);

  const createGame = fs.readFileSync('supabase/functions/create-game/index.ts', 'utf8');
  assert.match(createGame, /23505/);

  // Join game enforces duplicate nickname check (23505) and reconnect token hashing
  const joinGame = fs.readFileSync('supabase/functions/join-game/index.ts', 'utf8');
  assert.match(joinGame, /23505/);
  assert.match(joinGame, /sha256Hex/);

  // Host-only authorization enforced on every host control Edge Function
  for (const hostFn of ['start-game', 'reveal-answer', 'next-question', 'pause-game', 'resume-game', 'end-game']) {
    const src = fs.readFileSync(`supabase/functions/${hostFn}/index.ts`, 'utf8');
    assert.match(src, /host_id !== auth\.userId && auth\.role !== 'admin'/, `${hostFn} missing host/admin check`);
  }

  // Submit answer enforces server deadline, player token, duplicate submission (23505), and NEVER reveals correctness early
  const submitFn = fs.readFileSync('supabase/functions/submit-answer/index.ts', 'utf8');
  assert.match(submitFn, /x-player-token/i);
  assert.match(submitFn, /ANSWER_DEADLINE_GRACE_MS/);
  assert.match(submitFn, /23505/);
  assert.doesNotMatch(submitFn, /correctOptionId|explanation/);

  // Realtime subscription cleans up on pagehide, beforeunload, and terminal states
  const gameService = fs.readFileSync('js/core/game-service.js', 'utf8');
  assert.match(gameService, /addEventListener\('pagehide'/);
  assert.match(gameService, /addEventListener\('beforeunload'/);
  assert.match(gameService, /removeChannel/);
  assert.match(gameService, /isTerminalGameState/);
});

/* ============================================================================
 * 4. SECURITY, RLS, ADMIN GUARD & SECRET HYGIENE
 * ========================================================================== */

test('Security: RLS is enabled on all 12 database tables and protects admin roles, answer keys, and tokens', () => {
  const schemaSql = fs.readFileSync('supabase/migrations/202611290001_initial_schema.sql', 'utf8');
  const rlsSql = fs.readFileSync('supabase/migrations/202611290002_rls_and_storage.sql', 'utf8');

  const tables = [
    'profiles',
    'categories',
    'quizzes',
    'questions',
    'quiz_answer_keys',
    'live_games',
    'game_players',
    'game_answers',
    'quiz_results',
    'reports',
    'game_events',
    'rate_limits',
  ];

  for (const table of tables) {
    const re = new RegExp(`alter table public\\.${table} enable row level security`, 'i');
    assert.match(rlsSql, re, `Missing RLS enablement for table ${table}`);
  }

  // Role escalation trigger exists on profiles
  assert.match(schemaSql, /prevent_profile_privilege_escalation/i);
  assert.match(schemaSql, /trg_profiles_protect_privileges/i);

  // reconnect_token_hash column select is revoked from anon and authenticated
  assert.match(rlsSql, /revoke select \(reconnect_token_hash\) on public\.game_players from anon, authenticated/i);

  // Scoped Realtime publication includes ONLY live_games and game_players
  assert.match(rlsSql, /alter publication supabase_realtime add table public\.live_games/i);
  assert.match(rlsSql, /alter publication supabase_realtime add table public\.game_players/i);
  assert.doesNotMatch(rlsSql, /supabase_realtime add table public\.quiz_answer_keys/i);
  assert.doesNotMatch(rlsSql, /supabase_realtime add table public\.game_answers/i);

  // Admin Edge Function verifies server-side admin role
  const moderateFn = fs.readFileSync('supabase/functions/moderate-quiz/index.ts', 'utf8');
  assert.match(moderateFn, /if \(auth\.role !== 'admin'\)/);
});

test('Security: zero unsafe DOM sinks, browser alerts, or secret keys in frontend source and .env.example', () => {
  const jsFiles = listFilesRecursive('js', ['.js']);
  assert.ok(jsFiles.length >= 15, 'Expected modular JS files in js/');

  for (const file of jsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /\.innerHTML\s*=/, `Unsafe innerHTML assignment found in ${file}`);
    assert.doesNotMatch(content, /\.outerHTML\s*=/, `Unsafe outerHTML assignment found in ${file}`);
    assert.doesNotMatch(content, /document\.write\(/, `Unsafe document.write found in ${file}`);
    assert.doesNotMatch(content, /\bwindow\.(alert|confirm|prompt)\(/, `Blocking browser dialog found in ${file}`);
    assert.doesNotMatch(content, /\bSUPABASE_SERVICE_ROLE_KEY\b/, `Service role key referenced in ${file}`);
    assert.doesNotMatch(content, /sb_secret_[a-zA-Z0-9_-]{8,}/, `Hardcoded sb_secret_ key found in ${file}`);
  }

  const envExample = fs.readFileSync('.env.example', 'utf8');
  const activeEnvLines = envExample
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('\n');
  assert.match(activeEnvLines, /^VITE_SUPABASE_URL=/m);
  assert.match(activeEnvLines, /^VITE_SUPABASE_PUBLISHABLE_KEY=/m);
  assert.match(activeEnvLines, /^VITE_SITE_URL=/m);
  assert.doesNotMatch(activeEnvLines, /SUPABASE_SERVICE_ROLE_KEY|sb_secret_/);

  const gitignore = fs.readFileSync('.gitignore', 'utf8');
  assert.match(gitignore, /\.env/);
  assert.match(gitignore, /sb_secret/);
});

/* ============================================================================
 * 5. RESPONSIVE UI, ACCESSIBILITY & ARCHITECTURE COMPLIANCE
 * ========================================================================== */

test('UI/Architecture: all 14 HTML5 pages exist with viewport meta, skip link, external CSS/JS, and zero frameworks', () => {
  for (const page of ALL_HTML_PAGES) {
    assert.equal(fs.existsSync(page), true, `Missing required page: ${page}`);
    const html = fs.readFileSync(page, 'utf8');
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1\.0"/i, `${page} missing viewport`);
    assert.match(html, /class="skip-link"/, `${page} missing skip-link`);
    assert.match(html, /<script type="module" src="\.\/js\/pages\/.+\.js"><\/script>/, `${page} missing external ES module`);
    // Ensure no executable inline scripts (only external module src tags and declarative importmap JSON)
    const inlineScriptMatch = html.match(/<script(?![^>]*(\bsrc=|type="importmap"))[^>]*>/i);
    assert.equal(inlineScriptMatch, null, `${page} must not contain inline scripts`);
    // Ensure zero React/Vue/Next references
    assert.doesNotMatch(html, /react-dom|__NEXT_DATA__|vue\.global/i, `${page} should be pure HTML5/Vanilla JS`);
  }

  // Verify responsive CSS breakpoints, touch target minimums, and reduced motion support
  const cssAll = ['css/tokens.css', 'css/base.css', 'css/components.css', 'css/pages.css']
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  assert.match(cssAll, /@media\s*\(min-width:/);
  assert.match(cssAll, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssAll, /44px|48px|52px/);

  // Verify Cloudflare Pages clean URL config exists
  assert.equal(fs.existsSync('_redirects'), true);
  assert.equal(fs.existsSync('_headers'), true);
});
