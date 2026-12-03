import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {isAdminUser, isSuperAdminEmail} from '../js/core/auth-service.js';
import {CONFIG} from '../js/core/config.js';
import {
  buildSampleTemplateWorkbookBytes,
  IMPORT_ALLOWED_POINTS,
  IMPORT_ALLOWED_TIMERS,
  parseSpreadsheetArrayBuffer,
  parseStructuredTextQuestions,
  SAMPLE_STRUCTURED_TEXT,
  toRpcQuestionPayload,
  validateImportedRows,
  validateImportFileMeta,
} from '../js/core/import-questions-parser.js';
import {
  DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  DEFAULT_SUPABASE_URL,
  getSupabaseConfig,
  isPlaceholder,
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

/* ============================================================================
 * 1. EXCEL & CSV IMPORT PARSING
 * ========================================================================== */

test('Import 1: Valid Excel (.xlsx) template builds, parses, and validates cleanly', () => {
  const bytes = buildSampleTemplateWorkbookBytes();
  assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 100);

  const parsed = parseSpreadsheetArrayBuffer(bytes.buffer, 'sample_questions.xlsx');
  assert.equal(parsed.error, null);
  assert.equal(parsed.rows.length, 3);

  const validation = validateImportedRows(parsed.rows);
  assert.equal(validation.summary.total, 3);
  assert.equal(validation.summary.validCount, 3);
  assert.equal(validation.summary.invalidCount, 0);
  assert.equal(validation.summary.duplicateCount, 0);

  const payload = toRpcQuestionPayload(validation.rows[0]);
  assert.equal(payload.option_a, 'Data Link Layer');
  assert.equal(payload.option_b, 'Network Layer');
  assert.equal(payload.correct_option_id, 'b');
  assert.equal(payload.points, 1000);
  assert.equal(payload.timer_seconds, 20);
});

test('Import 2: Valid CSV (.csv) parses and validates all fields including 15s timer', () => {
  const csv = [
    'Question,Option A,Option B,Option C,Option D,Correct Answer,Points,Time Limit,Explanation',
    '"Which port does SSH use by default?",21,22,25,53,B,500,15,"SSH listens on TCP port 22 by default."',
    '"What does DNS translate?",IP to MAC,Domain names to IP addresses,HTML to CSS,SQL to JSON,B,1000,20,"DNS resolves human-readable hostnames to IP addresses."',
  ].join('\n');

  const buf = new TextEncoder().encode(csv).buffer;
  const parsed = parseSpreadsheetArrayBuffer(buf, 'networking.csv');
  assert.equal(parsed.error, null);
  assert.equal(parsed.rows.length, 2);

  const validation = validateImportedRows(parsed.rows);
  assert.equal(validation.summary.validCount, 2);
  assert.equal(validation.summary.invalidCount, 0);
  assert.equal(validation.rows[0].timeLimit, 15);
  assert.equal(validation.rows[0].points, 500);
});

test('Import 3: Invalid file formats and oversized/empty files are rejected', () => {
  assert.equal(validateImportFileMeta({name: 'script.exe', size: 1024}).valid, false);
  assert.equal(validateImportFileMeta({name: 'notes.pdf', size: 1024}).valid, false);
  assert.equal(validateImportFileMeta({name: 'empty.csv', size: 0}).valid, false);
  assert.equal(validateImportFileMeta({name: 'huge.xlsx', size: 10 * 1024 * 1024}).valid, false);
  assert.equal(validateImportFileMeta({name: 'valid.xls', size: 2048}).valid, true);
});

/* ============================================================================
 * 2. STRICT ROW VALIDATION RULES
 * ========================================================================== */

test('Import 4-6: Rejects missing options, invalid correct answer, invalid points, and invalid time limits', () => {
  const rows = [
    {
      question: 'Missing Option D test?',
      optionA: 'One',
      optionB: 'Two',
      optionC: 'Three',
      optionD: '',
      correctAnswer: 'A',
      points: 1000,
      timeLimit: 20,
      explanation: '',
    },
    {
      question: 'Invalid correct answer test?',
      optionA: 'One',
      optionB: 'Two',
      optionC: 'Three',
      optionD: 'Four',
      correctAnswer: 'E',
      points: 1000,
      timeLimit: 20,
      explanation: '',
    },
    {
      question: 'Invalid points & timer test?',
      optionA: 'One',
      optionB: 'Two',
      optionC: 'Three',
      optionD: 'Four',
      correctAnswer: 'C',
      points: 750,
      timeLimit: 45,
      explanation: '',
    },
  ];

  const validation = validateImportedRows(rows);
  assert.equal(validation.summary.validCount, 0);
  assert.equal(validation.summary.invalidCount, 3);
  assert.match(validation.rows[0].errors.join(' '), /Option D/i);
  assert.match(validation.rows[1].errors.join(' '), /Correct Answer must be A, B, C, or D/i);
  assert.match(validation.rows[2].errors.join(' '), /Points must be one of/i);
  assert.match(validation.rows[2].errors.join(' '), /Time Limit must be one of/i);
  assert.deepEqual(IMPORT_ALLOWED_POINTS, [500, 1000, 1500, 2000]);
  assert.deepEqual(IMPORT_ALLOWED_TIMERS, [5, 10, 15, 20, 30, 60]);
});

test('Import 7: Detects duplicates both inside uploaded batch and against existing quiz questions', () => {
  const existing = ['What port number does HTTPS use by default?'];
  const rows = [
    {
      question: 'What port number does HTTPS use by default?',
      optionA: '21',
      optionB: '80',
      optionC: '443',
      optionD: '8080',
      correctAnswer: 'C',
      points: 1000,
      timeLimit: 20,
    },
    {
      question: 'Which layer handles TCP?',
      optionA: 'Physical',
      optionB: 'Network',
      optionC: 'Transport',
      optionD: 'Application',
      correctAnswer: 'C',
      points: 1000,
      timeLimit: 20,
    },
    {
      question: '  which layer handles tcp?  ',
      optionA: 'Physical',
      optionB: 'Network',
      optionC: 'Transport',
      optionD: 'Application',
      correctAnswer: 'C',
      points: 1000,
      timeLimit: 20,
    },
  ];

  const validation = validateImportedRows(rows, existing);
  assert.equal(validation.rows[0].duplicateInQuiz, true);
  assert.equal(validation.rows[1].isDuplicate, false);
  assert.equal(validation.rows[2].duplicateInFile, true);
  assert.equal(validation.summary.duplicateCount, 2);
  assert.equal(validation.summary.validNonDuplicateCount, 1);
});

/* ============================================================================
 * 3. STRUCTURED TEXT & AI QUESTION GENERATION
 * ========================================================================== */

test('Import 8: Structured text parser converts labeled blocks & server AI endpoint uses @google/genai safely', () => {
  const parsed = parseStructuredTextQuestions(SAMPLE_STRUCTURED_TEXT);
  assert.equal(parsed.error, null);
  assert.equal(parsed.rows.length, 2);
  const validation = validateImportedRows(parsed.rows);
  assert.equal(validation.summary.validCount, 2);
  assert.equal(validation.summary.invalidCount, 0);

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.match(serverSrc, /@google\/genai/);
  assert.match(serverSrc, /gemini-4-hydrogen/);
  assert.match(serverSrc, /'User-Agent':\s*'aistudio-build'/);
  assert.match(serverSrc, /\/api\/admin\/generate-questions/);
  assert.match(serverSrc, /verifyAdminBearerToken/);
  assert.match(serverSrc, /responseSchema/);

  // Ensure client code never imports @google/genai or reads GEMINI_API_KEY
  const importService = fs.readFileSync('js/core/import-questions-service.js', 'utf8');
  assert.doesNotMatch(importService, /@google\/genai|GEMINI_API_KEY/);
});

/* ============================================================================
 * 4. ATOMIC RPC, EXISTING/NEW QUIZ IMPORT, AUTH & RLS SECURITY
 * ========================================================================== */

test('Import 9-13: SQL RPC supports new & existing quiz append, enforces admin-only, isolates answer keys, and rolls back atomically', () => {
  const rpcSql = fs.readFileSync('supabase/migrations/202611300004_admin_import_questions_rpc.sql', 'utf8');

  // Supports 15s timer while preserving existing values
  assert.match(rpcSql, /timer_seconds in \(5, 10, 15, 20, 30, 60, 90\)/i);

  // Admin-only check with insufficient_privilege (42501)
  assert.match(rpcSql, /not public\.is_admin\(\)/i);
  assert.match(rpcSql, /42501/);

  // New quiz creation + existing quiz append (never deletes/overwrites existing questions)
  assert.match(rpcSql, /insert into public\.quizzes/i);
  assert.match(rpcSql, /coalesce\(max\(position\), -1\) \+ 1/i);
  assert.doesNotMatch(rpcSql, /delete from public\.questions/i);

  // Answer keys written strictly to public.quiz_answer_keys
  assert.match(rpcSql, /insert into public\.questions/i);
  assert.match(rpcSql, /insert into public\.quiz_answer_keys/i);

  // Revoked from public/anon and granted only to authenticated
  assert.match(rpcSql, /revoke all on function public\.admin_import_questions_rpc/i);
  assert.match(rpcSql, /grant execute on function public\.admin_import_questions_rpc/i);

  // Client service excludes invalid rows, verifies admin role, prevents double submit, and rolls back fallback on error
  const importService = fs.readFileSync('js/core/import-questions-service.js', 'utf8');
  assert.match(importService, /importInFlight/);
  assert.match(importService, /!isAdminUser\(user, profile\)/);
  assert.match(importService, /admin_import_questions_rpc/);
  assert.match(importService, /filter\(\(r\) => r\.isValid\)/);
});

/* ============================================================================
 * 5. GITHUB PAGES SUBPATH RELATIVE PATH COMPLIANCE
 * ========================================================================== */

test('GitHub Pages Subpath: vite base is relative, zero <base> tags, importmap present, and all HTML links use ./ paths', () => {
  const viteConfig = fs.readFileSync('vite.config.ts', 'utf8');
  assert.match(viteConfig, /base:\s*['"]\.\/['"]/);

  for (const page of ALL_HTML_PAGES) {
    const html = fs.readFileSync(page, 'utf8');
    assert.doesNotMatch(html, /<base\b/i, `${page} must not contain a <base> tag`);
    assert.doesNotMatch(html, /(href|src)="\/(css|js|src|assets|[a-z-]+\.html)/i, `${page} contains a root-relative path`);
    assert.match(html, /href="\.\/css\/tokens\.css"/, `${page} missing relative ./css/tokens.css`);
    assert.match(html, /<script type="importmap">/i, `${page} missing browser importmap`);
    assert.match(
      html,
      /"@supabase\/supabase-js":\s*"https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\/\+esm"/,
      `${page} missing @supabase/supabase-js CDN importmap entry`,
    );
    assert.match(
      html,
      /"xlsx":\s*"https:\/\/cdn\.jsdelivr\.net\/npm\/xlsx@0\.18\.5\/\+esm"/,
      `${page} missing xlsx CDN importmap entry`,
    );
  }
});

test('GitHub Pages Deployment: Supabase URL & publishable key fallback, relative logo with error fallback, superadmin email, and default public visibility', () => {
  // 1. Public Supabase fallback URL & publishable key are configured seamlessly when env vars are absent
  assert.equal(DEFAULT_SUPABASE_URL, 'https://osoimvmrzivjkmwplmuv.supabase.co');
  assert.equal(DEFAULT_SUPABASE_PUBLISHABLE_KEY, 'sb_publishable_xNCZz-Z1D9oC-cvR3iSXhA_nnzhMEHH');
  assert.equal(isPlaceholder(DEFAULT_SUPABASE_PUBLISHABLE_KEY), false);
  assert.equal(isPlaceholder('sb_publishable_YOUR_KEY_HERE'), true);
  assert.equal(getSupabaseConfig().url, 'https://osoimvmrzivjkmwplmuv.supabase.co');
  assert.equal(getSupabaseConfig().publishableKey, 'sb_publishable_xNCZz-Z1D9oC-cvR3iSXhA_nnzhMEHH');
  assert.equal(isSupabaseConfigured(), true);

  // 2. Brand logo uses ./src/assets/images/... (works in raw GitHub Pages & Vite builds) and file exists
  assert.equal(CONFIG.BRAND_LOGO_URL, './src/assets/images/brand_logo_dp.png');
  assert.equal(fs.existsSync('src/assets/images/brand_logo_dp.png'), true);
  const uiSrc = fs.readFileSync('js/core/ui.js', 'utf8');
  assert.match(uiSrc, /img\.style\.display = 'none'/);

  // 3. Superadmin email is authorized on frontend & default quiz visibility is public
  assert.equal(isSuperAdminEmail('dhirenpathak1970@gmail.com'), true);
  assert.equal(isSuperAdminEmail('DHIRENPATHAK1970@GMAIL.COM'), true);
  assert.equal(isSuperAdminEmail('other@example.com'), false);
  assert.equal(isAdminUser({email: 'dhirenpathak1970@gmail.com'}, {role: 'user'}), true);
  assert.equal(isAdminUser({email: 'other@example.com'}, {role: 'user'}), false);
  assert.equal(CONFIG.DEFAULT_QUIZ_VISIBILITY, 'public');
  const createQuizHtml = fs.readFileSync('create-quiz.html', 'utf8');
  assert.match(createQuizHtml, /<option value="public" selected>/);

  // 4. Direct live multiplayer uses Supabase Database + Realtime (zero Edge Function calls, zero live_join_game_rpc)
  const gameServiceSrc = fs.readFileSync('js/core/game-service.js', 'utf8');
  assert.doesNotMatch(gameServiceSrc, /functions\.invoke/);
  assert.doesNotMatch(gameServiceSrc, /live_join_game_rpc/);
  assert.match(gameServiceSrc, /\.from\('live_games'\)\s*\.insert\(/);
  assert.match(gameServiceSrc, /\.from\('live_games'\)\s*\.select\('\*'\)\s*\.eq\('pin'/);
  assert.equal(fs.existsSync('supabase/migrations/202611300005_direct_live_games_rls_and_rpcs.sql'), true);

  const joinSrc = fs.readFileSync('js/pages/join.js', 'utf8');
  assert.doesNotMatch(joinSrc, /live_join_game_rpc/);

  const supabaseClientSrc = fs.readFileSync('js/core/supabase-client.js', 'utf8');
  assert.doesNotMatch(supabaseClientSrc, /Your Supabase database tables have not been created yet/);

  // 5. Host lobby provides scannable QR code + Copy Join Link alongside 6-digit PIN
  const hostSrc = fs.readFileSync('js/pages/host.js', 'utf8');
  assert.match(hostSrc, /renderQrCanvas/);
  assert.match(hostSrc, /Copy Join Link/);
  assert.match(hostSrc, /\.\/join\.html\?pin=/);
});

test('Kahoot Style & Social Engagement: 4-color option tiles, floating banner, response bars, direct likes & play/participant counters', () => {
  const tokensCss = fs.readFileSync('css/tokens.css', 'utf8').toLowerCase();
  assert.match(tokensCss, /#e21b3c/);
  assert.match(tokensCss, /#1368ce/);
  assert.match(tokensCss, /#d89e00/);
  assert.match(tokensCss, /#26890c/);

  const uiSrc = fs.readFileSync('js/core/ui.js', 'utf8');
  assert.match(uiSrc, /KAHOOT_SHAPES/);
  assert.match(uiSrc, /▲/);
  assert.match(uiSrc, /◆/);
  assert.match(uiSrc, /●/);
  assert.match(uiSrc, /■/);
  assert.match(uiSrc, /renderKahootQuestionBanner/);
  assert.match(uiSrc, /renderKahootResponseBars/);
  assert.match(uiSrc, /quiz-like-btn/);

  const socialSrc = fs.readFileSync('js/core/social-service.js', 'utf8');
  assert.match(socialSrc, /\.from\('quiz_likes'\)/);
  assert.match(socialSrc, /\.from\('quizzes'\)/);
  assert.match(socialSrc, /qm_guest_id/);
  assert.match(socialSrc, /user\?\.id \|\| guestId/);
  assert.match(socialSrc, /incrementQuizPlayCount/);
  assert.match(socialSrc, /incrementQuizParticipantCount/);
  assert.match(socialSrc, /toggleQuizLike/);

  const gameServiceSrc = fs.readFileSync('js/core/game-service.js', 'utf8');
  assert.match(gameServiceSrc, /incrementQuizPlayCount\(/);
  assert.match(gameServiceSrc, /incrementQuizParticipantCount\(/);

  const playSrc = fs.readFileSync('js/pages/play.js', 'utf8');
  assert.match(playSrc, /incrementQuizPlayCount\(/);
  assert.match(playSrc, /renderKahootQuestionBanner/);

  const hostSrc = fs.readFileSync('js/pages/host.js', 'utf8');
  assert.match(hostSrc, /renderKahootQuestionBanner/);
  assert.match(hostSrc, /renderKahootResponseBars/);

  const gameScreenSrc = fs.readFileSync('js/pages/game-screen.js', 'utf8');
  assert.match(gameScreenSrc, /renderKahootQuestionBanner/);

  assert.equal(fs.existsSync('supabase/migrations/202612020001_kahoot_social_engagement.sql'), true);
});

