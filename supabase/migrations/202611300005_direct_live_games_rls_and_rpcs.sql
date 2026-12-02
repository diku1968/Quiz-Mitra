-- QuizMitra Migration 0005: Direct Supabase Database + Realtime Live Multiplayer (Zero Edge Functions)
-- Safe to run multiple times in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Enables direct host live_games management via RLS + secure PostgreSQL RPCs for player join, answer scoring, and reveal.

-- Ensure avatar_url column exists on game_players
alter table public.game_players
  add column if not exists avatar_url text default '';
alter table public.game_players
  alter column avatar_url drop not null;

-- ── 1. Direct Host RLS Policies on public.live_games ──────────────────────────
drop policy if exists "live_games_insert_host" on public.live_games;
create policy "live_games_insert_host"
  on public.live_games for insert
  to authenticated
  with check (
    host_id = auth.uid()
    and exists (
      select 1 from public.quizzes q
      where q.id = live_games.quiz_id
        and (
          (q.status = 'published' and q.visibility = 'public')
          or q.owner_id = auth.uid()
          or public.is_admin()
        )
    )
  );

drop policy if exists "live_games_update_host_or_admin" on public.live_games;
create policy "live_games_update_host_or_admin"
  on public.live_games for update
  to authenticated
  using (host_id = auth.uid() or public.is_admin())
  with check (host_id = auth.uid() or public.is_admin());

-- Direct player join policy on public.game_players (guests + signed-in players joining an active room)
grant insert on public.game_players to anon, authenticated;

drop policy if exists "game_players_insert_active_game" on public.game_players;
create policy "game_players_insert_active_game"
  on public.game_players for insert
  to anon, authenticated
  with check (
    score = 0
    and correct_count = 0
    and streak = 0
    and (user_id is null or user_id = auth.uid())
    and exists (
      select 1 from public.live_games g
      where g.id = game_players.game_id
        and g.status not in ('FINAL_RESULTS', 'CANCELLED')
    )
  );

-- Direct player answer submission policy on public.game_answers (fallback when RPC is not used)
grant insert on public.game_answers to anon, authenticated;
grant update on public.game_players to authenticated;
grant update on public.game_answers to authenticated;

drop policy if exists "game_answers_insert_active_game" on public.game_answers;
create policy "game_answers_insert_active_game"
  on public.game_answers for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.live_games g
      where g.id = game_answers.game_id
        and g.status = 'ANSWER_SUBMISSION'
    )
    and exists (
      select 1 from public.game_players p
      where p.id = game_answers.player_id
        and p.game_id = game_answers.game_id
    )
  );

drop policy if exists "game_players_update_host_or_admin" on public.game_players;
create policy "game_players_update_host_or_admin"
  on public.game_players for update
  to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_players.game_id
        and g.host_id = auth.uid()
    )
  )
  with check (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_players.game_id
        and g.host_id = auth.uid()
    )
  );

drop policy if exists "game_answers_update_host_or_admin" on public.game_answers;
create policy "game_answers_update_host_or_admin"
  on public.game_answers for update
  to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_answers.game_id
        and g.host_id = auth.uid()
    )
  )
  with check (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_answers.game_id
        and g.host_id = auth.uid()
    )
  );

-- ── 2. RPC: Player Join / Reconnect Live Game (Guests + Authenticated) ────────
create or replace function public.live_join_game_rpc(
  p_pin text,
  p_nickname text default '',
  p_reconnect_token text default '',
  p_avatar_url text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pin text := regexp_replace(coalesce(p_pin, ''), '\D', '', 'g');
  v_nick text := trim(coalesce(p_nickname, ''));
  v_nick_norm text := lower(regexp_replace(trim(coalesce(p_nickname, '')), '\s+', ' ', 'g'));
  v_avatar text := left(trim(coalesce(p_avatar_url, '')), 120000);
  v_game public.live_games%rowtype;
  v_player public.game_players%rowtype;
  v_token text := trim(coalesce(p_reconnect_token, ''));
  v_token_hash text;
  v_player_count integer := 0;
  v_current_q jsonb := null;
  v_leaderboard jsonb := '[]'::jsonb;
begin
  if char_length(v_pin) <> 6 then
    raise exception 'Enter a valid 6-digit game PIN.';
  end if;

  select *
  into v_game
  from public.live_games
  where pin = v_pin
    and status not in ('FINAL_RESULTS', 'CANCELLED')
  order by created_at desc
  limit 1;

  if not found then
    raise exception 'No active live game found with PIN %.', v_pin;
  end if;

  -- Try reconnect first if reconnect token was provided
  if v_token <> '' then
    v_token_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');
    select *
    into v_player
    from public.game_players
    where game_id = v_game.id
      and reconnect_token_hash = v_token_hash
    limit 1;

    if found then
      update public.game_players
      set
        is_connected = true,
        last_seen_at = now(),
        avatar_url = case when v_avatar <> '' then v_avatar else avatar_url end
      where id = v_player.id
      returning * into v_player;
    end if;
  end if;

  -- New player join
  if v_player.id is null then
    if char_length(v_nick) < 2 or char_length(v_nick) > 24 then
      raise exception 'Nickname must be between 2 and 24 characters.';
    end if;

    select count(*)::integer
    into v_player_count
    from public.game_players
    where game_id = v_game.id;

    if v_player_count >= v_game.max_players then
      raise exception 'This live game room is full (max % players).', v_game.max_players;
    end if;

    if exists (
      select 1 from public.game_players
      where game_id = v_game.id and nickname_normalized = v_nick_norm
    ) then
      raise exception 'That nickname is already taken in this room. Please pick another nickname.';
    end if;

    v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    v_token_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

    insert into public.game_players (
      game_id,
      user_id,
      nickname,
      nickname_normalized,
      reconnect_token_hash,
      avatar_url,
      is_connected
    )
    values (
      v_game.id,
      auth.uid(),
      v_nick,
      v_nick_norm,
      v_token_hash,
      v_avatar,
      true
    )
    returning * into v_player;
  end if;

  -- Hydrate current question (player-safe fields ONLY, zero answer keys)
  if v_game.status <> 'WAITING' then
    select jsonb_build_object(
      'id', q.id,
      'position', q.position,
      'question_text', q.question_text,
      'image_url', q.image_url,
      'options', q.options,
      'timer_seconds', q.timer_seconds,
      'points', q.points
    )
    into v_current_q
    from public.questions q
    where q.quiz_id = v_game.quiz_id
      and q.position = v_game.current_question_index
    limit 1;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'nickname', p.nickname,
        'avatar_url', p.avatar_url,
        'score', p.score,
        'correct_count', p.correct_count,
        'streak', p.streak,
        'is_connected', p.is_connected,
        'joined_at', p.joined_at
      )
      order by p.score desc, p.joined_at asc
    ),
    '[]'::jsonb
  )
  into v_leaderboard
  from public.game_players p
  where p.game_id = v_game.id;

  return jsonb_build_object(
    'game', jsonb_build_object(
      'id', v_game.id,
      'pin', v_game.pin,
      'quiz_id', v_game.quiz_id,
      'status', v_game.status,
      'currentQuestionIndex', v_game.current_question_index,
      'answerDeadlineAt', v_game.answer_deadline_at,
      'revealedCorrectOptionId', case when v_game.status = 'ANSWER_REVEAL' then v_game.revealed_correct_option_id else null end,
      'revealedExplanation', case when v_game.status = 'ANSWER_REVEAL' then coalesce(v_game.revealed_explanation, '') else '' end
    ),
    'player', jsonb_build_object(
      'id', v_player.id,
      'nickname', v_player.nickname,
      'avatar_url', v_player.avatar_url,
      'score', v_player.score,
      'correct_count', v_player.correct_count,
      'streak', v_player.streak
    ),
    'reconnectToken', v_token,
    'currentQuestion', v_current_q,
    'leaderboard', v_leaderboard
  );
end;
$$;

revoke all on function public.live_join_game_rpc(text, text, text, text) from public;
grant execute on function public.live_join_game_rpc(text, text, text, text) to anon, authenticated;

-- ── 3. RPC: Player Submit Live Answer (Server-Authoritative Scoring, Zero Leaks)
create or replace function public.live_submit_answer_rpc(
  p_game_id uuid,
  p_player_id uuid,
  p_question_index integer,
  p_selected_option_id text,
  p_reconnect_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_game public.live_games%rowtype;
  v_player public.game_players%rowtype;
  v_question public.questions%rowtype;
  v_key public.quiz_answer_keys%rowtype;
  v_token_hash text;
  v_selected text := lower(trim(coalesce(p_selected_option_id, '')));
  v_is_correct boolean := false;
  v_response_ms integer := 0;
  v_total_ms numeric := 20000;
  v_remaining_ratio numeric := 0;
  v_points_awarded integer := 0;
begin
  if p_game_id is null or p_player_id is null or v_selected = '' then
    raise exception 'Invalid answer submission payload.';
  end if;

  select * into v_game from public.live_games where id = p_game_id;
  if not found then
    raise exception 'Live game not found.';
  end if;

  if v_game.status <> 'ANSWER_SUBMISSION' then
    raise exception 'Answers are currently locked for this round.';
  end if;

  if v_game.current_question_index <> p_question_index then
    raise exception 'This question is no longer active.';
  end if;

  if v_game.answer_deadline_at is not null and now() > (v_game.answer_deadline_at + interval '2 seconds') then
    raise exception 'Time is up for this question.';
  end if;

  v_token_hash := encode(sha256(convert_to(trim(coalesce(p_reconnect_token, '')), 'UTF8')), 'hex');
  select *
  into v_player
  from public.game_players
  where id = p_player_id
    and game_id = p_game_id
    and reconnect_token_hash = v_token_hash;

  if not found then
    raise exception 'Invalid player session token.' using errcode = '42501';
  end if;

  select *
  into v_question
  from public.questions
  where quiz_id = v_game.quiz_id
    and position = p_question_index
  limit 1;

  if not found then
    raise exception 'Question not found for this round.';
  end if;

  select *
  into v_key
  from public.quiz_answer_keys
  where question_id = v_question.id;

  v_is_correct := (v_key.question_id is not null and lower(trim(v_key.correct_option_id)) = v_selected);

  v_total_ms := greatest(1000, coalesce(v_question.timer_seconds, 20) * 1000);
  if v_game.question_started_at is not null then
    v_response_ms := greatest(0, least(v_total_ms::integer, floor(extract(epoch from (now() - v_game.question_started_at)) * 1000)::integer));
  end if;

  if v_is_correct then
    v_remaining_ratio := greatest(0, least(1, (v_total_ms - v_response_ms) / v_total_ms));
    v_points_awarded := round(v_question.points * (0.5 + 0.5 * v_remaining_ratio))::integer;
  else
    v_points_awarded := 0;
  end if;

  insert into public.game_answers (
    game_id,
    player_id,
    question_id,
    question_index,
    selected_option_id,
    is_correct,
    response_time_ms,
    points_awarded
  )
  values (
    p_game_id,
    p_player_id,
    v_question.id,
    p_question_index,
    v_selected,
    v_is_correct,
    v_response_ms,
    v_points_awarded
  );

  update public.game_players
  set
    score = score + v_points_awarded,
    correct_count = correct_count + case when v_is_correct then 1 else 0 end,
    streak = case when v_is_correct then streak + 1 else 0 end,
    last_seen_at = now()
  where id = p_player_id;

  -- Never reveal correctness or answer key before host triggers ANSWER_REVEAL
  return jsonb_build_object('accepted', true, 'questionIndex', p_question_index);
exception
  when unique_violation then
    raise exception 'You have already submitted an answer for this question.';
end;
$$;

revoke all on function public.live_submit_answer_rpc(uuid, uuid, integer, text, text) from public;
grant execute on function public.live_submit_answer_rpc(uuid, uuid, integer, text, text) to anon, authenticated;

-- ── 4. RPC: Host Reveal Answer (Host/Admin Only) ──────────────────────────────
create or replace function public.live_reveal_answer_rpc(
  p_game_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_game public.live_games%rowtype;
  v_question public.questions%rowtype;
  v_key public.quiz_answer_keys%rowtype;
  v_distribution jsonb := '{}'::jsonb;
  v_leaderboard jsonb := '[]'::jsonb;
begin
  select * into v_game from public.live_games where id = p_game_id for update;
  if not found then
    raise exception 'Live game not found.';
  end if;

  if auth.uid() is null or (v_game.host_id <> auth.uid() and not public.is_admin()) then
    raise exception 'Forbidden: Only the host or an Administrator can reveal answers.'
      using errcode = '42501';
  end if;

  select *
  into v_question
  from public.questions
  where quiz_id = v_game.quiz_id
    and position = v_game.current_question_index
  limit 1;

  if found then
    select * into v_key from public.quiz_answer_keys where question_id = v_question.id;
  end if;

  select coalesce(jsonb_object_agg(selected_option_id, cnt), '{}'::jsonb)
  into v_distribution
  from (
    select selected_option_id, count(*)::integer as cnt
    from public.game_answers
    where game_id = p_game_id
      and question_index = v_game.current_question_index
    group by selected_option_id
  ) sub;

  update public.live_games
  set
    status = 'ANSWER_REVEAL',
    paused_remaining_ms = null,
    revealed_correct_option_id = coalesce(v_key.correct_option_id, ''),
    revealed_explanation = coalesce(v_key.explanation, '')
  where id = p_game_id
  returning * into v_game;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'nickname', p.nickname,
        'avatar_url', p.avatar_url,
        'score', p.score,
        'correct_count', p.correct_count,
        'streak', p.streak,
        'is_connected', p.is_connected,
        'joined_at', p.joined_at
      )
      order by p.score desc, p.joined_at asc
    ),
    '[]'::jsonb
  )
  into v_leaderboard
  from public.game_players p
  where p.game_id = p_game_id;

  return jsonb_build_object(
    'game', to_jsonb(v_game),
    'distribution', v_distribution,
    'leaderboard', v_leaderboard
  );
end;
$$;

revoke all on function public.live_reveal_answer_rpc(uuid) from public, anon;
grant execute on function public.live_reveal_answer_rpc(uuid) to authenticated;
