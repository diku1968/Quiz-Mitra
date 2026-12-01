-- QuizMitra RLS Allow / Deny Verification Suite
-- Run inside Supabase SQL Editor or psql AFTER applying migrations 0001 and 0002.
-- Executes inside a transaction and rolls back cleanly leaving zero test rows.

begin;

do $$
declare
  v_owner_id uuid := '11111111-1111-4111-8111-111111111111';
  v_other_id uuid := '22222222-2222-4222-8222-222222222222';
  v_admin_id uuid := '33333333-3333-4333-8333-333333333333';
  v_cat_id uuid;
  v_pub_quiz_id uuid;
  v_priv_quiz_id uuid;
  v_question_id uuid;
  v_game_id uuid;
  v_player_id uuid;
  v_count integer;
  v_blocked boolean;
begin
  -- Seed mock auth users & profiles (runs as postgres/migration owner)
  insert into auth.users (id, email)
  values
    (v_owner_id, 'owner@rls.test'),
    (v_other_id, 'other@rls.test'),
    (v_admin_id, 'admin@rls.test')
  on conflict (id) do nothing;

  update public.profiles set role = 'admin' where id = v_admin_id;
  select id into v_cat_id from public.categories limit 1;

  insert into public.quizzes (owner_id, category_id, title, language, visibility, status)
  values (v_owner_id, v_cat_id, 'Public Space Quiz', 'en', 'public', 'published')
  returning id into v_pub_quiz_id;

  insert into public.quizzes (owner_id, category_id, title, language, visibility, status)
  values (v_owner_id, v_cat_id, 'Private Draft Quiz', 'en', 'private', 'draft')
  returning id into v_priv_quiz_id;

  insert into public.questions (quiz_id, position, question_text, options, timer_seconds, points)
  values (
    v_pub_quiz_id,
    0,
    'Which planet is closest to the Sun?',
    '[{"id":"a","text":"Mercury"},{"id":"b","text":"Venus"}]'::jsonb,
    20,
    1000
  )
  returning id into v_question_id;

  insert into public.quiz_answer_keys (question_id, quiz_id, correct_option_id, explanation)
  values (v_question_id, v_pub_quiz_id, 'a', 'Mercury orbits closest to the Sun.');

  insert into public.live_games (quiz_id, host_id, pin, status)
  values (v_pub_quiz_id, v_owner_id, '918273', 'WAITING')
  returning id into v_game_id;

  insert into public.game_players (game_id, nickname, nickname_normalized, reconnect_token_hash, score)
  values (v_game_id, 'GuestOne', 'guestone', 'sha256_secret_hash', 500)
  returning id into v_player_id;

  -- ── TEST 1: Anonymous user ALLOW/DENY checks ────────────────────────────────
  perform set_config('request.jwt.claim.role', 'anon', true);
  perform set_config('request.jwt.claim.sub', '', true);
  set local role anon;

  select count(*) into v_count from public.quizzes where id = v_pub_quiz_id;
  if v_count <> 1 then
    raise exception 'FAIL: anon must be able to read published public quiz';
  end if;

  select count(*) into v_count from public.quizzes where id = v_priv_quiz_id;
  if v_count <> 0 then
    raise exception 'FAIL: anon must NOT see private draft quiz';
  end if;

  select count(*) into v_count from public.quiz_answer_keys where question_id = v_question_id;
  if v_count <> 0 then
    raise exception 'FAIL: anon must NOT read quiz_answer_keys';
  end if;

  v_blocked := false;
  begin
    execute 'select reconnect_token_hash from public.game_players limit 1';
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: anon must NOT have column SELECT on game_players.reconnect_token_hash';
  end if;

  -- ── TEST 2: Non-owner authenticated user DENY checks ────────────────────────
  reset role;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_other_id::text, true);
  set local role authenticated;

  -- Cannot read another owner's answer keys
  select count(*) into v_count from public.quiz_answer_keys where question_id = v_question_id;
  if v_count <> 0 then
    raise exception 'FAIL: non-owner must NOT read quiz_answer_keys';
  end if;

  -- Cannot update another owner's answer keys
  update public.quiz_answer_keys set correct_option_id = 'b' where question_id = v_question_id;
  get diagnostics v_count = row_count;
  if v_count <> 0 then
    raise exception 'FAIL: non-owner must NOT update another owner quiz_answer_keys';
  end if;

  -- Cannot insert a question into another owner's quiz
  v_blocked := false;
  begin
    insert into public.questions (quiz_id, position, question_text, options, timer_seconds, points)
    values (
      v_pub_quiz_id,
      99,
      'Unauthorized question',
      '[{"id":"a","text":"X"},{"id":"b","text":"Y"}]'::jsonb,
      20,
      1000
    );
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: non-owner must NOT insert questions into another owner quiz';
  end if;

  -- Cannot edit another owner's quiz
  update public.quizzes set title = 'Hijacked' where id = v_pub_quiz_id;
  get diagnostics v_count = row_count;
  if v_count <> 0 then
    raise exception 'FAIL: non-owner must NOT update another owner quiz';
  end if;

  -- Cannot escalate own role to admin
  v_blocked := false;
  begin
    update public.profiles set role = 'admin' where id = v_other_id;
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then
    raise exception 'FAIL: user role escalation MUST be blocked';
  end if;

  -- Cannot tamper with live game player score directly
  update public.game_players set score = 999999 where id = v_player_id;
  get diagnostics v_count = row_count;
  if v_count <> 0 then
    raise exception 'FAIL: player must NOT directly mutate game_players.score';
  end if;

  -- Cannot read internal rate_limits table
  select count(*) into v_count from public.rate_limits;
  if v_count <> 0 then
    raise exception 'FAIL: authenticated client must NOT read rate_limits';
  end if;

  -- ── TEST 3: Quiz owner ALLOW checks ─────────────────────────────────────────
  reset role;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_owner_id::text, true);
  set local role authenticated;

  select count(*) into v_count from public.quiz_answer_keys where question_id = v_question_id;
  if v_count <> 1 then
    raise exception 'FAIL: quiz owner must be able to read own answer key for editing';
  end if;

  -- ── TEST 4: Admin ALLOW checks ──────────────────────────────────────────────
  reset role;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', v_admin_id::text, true);
  set local role authenticated;

  select count(*) into v_count from public.quizzes where id = v_priv_quiz_id;
  if v_count <> 1 then
    raise exception 'FAIL: admin must be able to inspect quizzes for moderation';
  end if;

  update public.quizzes set status = 'unpublished' where id = v_pub_quiz_id;
  get diagnostics v_count = row_count;
  if v_count <> 1 then
    raise exception 'FAIL: admin must be able to moderate/unpublish quiz';
  end if;

  reset role;
  raise notice 'ALL QUIZMITRA RLS ALLOW/DENY TESTS PASSED.';
end;
$$;

rollback;
