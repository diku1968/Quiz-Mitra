-- QuizMitra Migration 0003: Server-Side Self-Play RPC Verification & Player Avatars
-- Safe to run multiple times in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Allows secure server-authoritative Self Play scoring directly inside PostgreSQL
-- (keeping quiz_answer_keys strictly isolated from public reads) AND adds player avatars to live games.

-- 1. Add optional player avatar column to live game players
alter table public.game_players
  add column if not exists avatar_url text;

-- 2. Server-authoritative Self Play single-question verification RPC
-- Runs as SECURITY DEFINER so players NEVER get direct SELECT access to quiz_answer_keys.
create or replace function public.verify_selfplay_answer_rpc(
  p_quiz_id uuid,
  p_question_id uuid,
  p_selected_option_id text,
  p_response_time_ms integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quiz record;
  v_question record;
  v_key record;
  v_caller uuid := auth.uid();
  v_is_admin boolean := false;
  v_is_correct boolean := false;
  v_total_ms numeric;
  v_clamped_ms numeric;
  v_points integer := 0;
  v_clean_opt text := trim(coalesce(p_selected_option_id, ''));
begin
  select id, owner_id, visibility, status
  into v_quiz
  from public.quizzes
  where id = p_quiz_id;

  if not found then
    raise exception 'Quiz not found.';
  end if;

  if not (v_quiz.status = 'published' and v_quiz.visibility = 'public') then
    if v_caller is null then
      raise exception 'Access denied for private or draft quiz.';
    end if;
    select exists (
      select 1 from public.profiles
      where id = v_caller and role = 'admin' and is_active = true
    ) into v_is_admin;
    if v_quiz.owner_id <> v_caller and not v_is_admin then
      raise exception 'Access denied for private or draft quiz.';
    end if;
  end if;

  select id, timer_seconds, points
  into v_question
  from public.questions
  where id = p_question_id and quiz_id = p_quiz_id;

  select correct_option_id, explanation
  into v_key
  from public.quiz_answer_keys
  where question_id = p_question_id and quiz_id = p_quiz_id;

  if v_question.id is null or v_key.correct_option_id is null then
    raise exception 'Question or answer key not found.';
  end if;

  v_is_correct := (v_clean_opt <> '' and v_clean_opt = v_key.correct_option_id);

  if v_is_correct then
    v_total_ms := greatest(1000, v_question.timer_seconds * 1000);
    v_clamped_ms := least(v_total_ms, greatest(0, coalesce(p_response_time_ms, 0)));
    v_points := round(v_question.points * (0.5 + 0.5 * (1 - v_clamped_ms / v_total_ms)))::integer;
  end if;

  return jsonb_build_object(
    'questionId', p_question_id,
    'isCorrect', v_is_correct,
    'correctOptionId', v_key.correct_option_id,
    'explanation', coalesce(v_key.explanation, ''),
    'pointsAwarded', v_points
  );
end;
$$;

revoke all on function public.verify_selfplay_answer_rpc(uuid, uuid, text, integer) from public;
grant execute on function public.verify_selfplay_answer_rpc(uuid, uuid, text, integer) to anon, authenticated;

-- 3. Server-authoritative Self Play finalization & result persistence RPC
create or replace function public.finalize_selfplay_results_rpc(
  p_quiz_id uuid,
  p_answers jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_quiz record;
  v_q record;
  v_caller uuid := auth.uid();
  v_is_admin boolean := false;
  v_total_score integer := 0;
  v_correct_count integer := 0;
  v_total_questions integer := 0;
  v_accuracy numeric(5, 2) := 0;
  v_saved_id uuid := null;
  v_review jsonb := '[]'::jsonb;
  v_ans jsonb;
  v_selected_id text;
  v_resp_ms integer;
  v_is_correct boolean;
  v_earned integer;
  v_total_ms numeric;
  v_clamped_ms numeric;
  v_selected_text text;
  v_correct_text text;
begin
  select id, owner_id, title, visibility, status, play_count
  into v_quiz
  from public.quizzes
  where id = p_quiz_id;

  if not found then
    raise exception 'Quiz not found.';
  end if;

  if not (v_quiz.status = 'published' and v_quiz.visibility = 'public') then
    if v_caller is null then
      raise exception 'Access denied for private or draft quiz.';
    end if;
    select exists (
      select 1 from public.profiles
      where id = v_caller and role = 'admin' and is_active = true
    ) into v_is_admin;
    if v_quiz.owner_id <> v_caller and not v_is_admin then
      raise exception 'Access denied for private or draft quiz.';
    end if;
  end if;

  for v_q in
    select
      q.id,
      q.position,
      q.question_text,
      q.options,
      q.timer_seconds,
      q.points,
      k.correct_option_id,
      k.explanation
    from public.questions q
    left join public.quiz_answer_keys k on k.question_id = q.id
    where q.quiz_id = p_quiz_id
    order by q.position asc
  loop
    v_total_questions := v_total_questions + 1;

    select elem
    into v_ans
    from jsonb_array_elements(coalesce(p_answers, '[]'::jsonb)) elem
    where elem ->> 'questionId' = v_q.id::text
    limit 1;

    v_selected_id := trim(coalesce(v_ans ->> 'selectedOptionId', ''));
    v_resp_ms := greatest(0, coalesce((v_ans ->> 'responseTimeMs')::integer, v_q.timer_seconds * 1000));
    v_is_correct := (v_q.correct_option_id is not null and v_selected_id <> '' and v_selected_id = v_q.correct_option_id);

    if v_is_correct then
      v_correct_count := v_correct_count + 1;
      v_total_ms := greatest(1000, v_q.timer_seconds * 1000);
      v_clamped_ms := least(v_total_ms, greatest(0, v_resp_ms));
      v_earned := round(v_q.points * (0.5 + 0.5 * (1 - v_clamped_ms / v_total_ms)))::integer;
    else
      v_earned := 0;
    end if;

    v_total_score := v_total_score + v_earned;

    select opt ->> 'text'
    into v_selected_text
    from jsonb_array_elements(v_q.options) opt
    where opt ->> 'id' = v_selected_id
    limit 1;

    select opt ->> 'text'
    into v_correct_text
    from jsonb_array_elements(v_q.options) opt
    where opt ->> 'id' = v_q.correct_option_id
    limit 1;

    v_review := v_review || jsonb_build_array(
      jsonb_build_object(
        'questionId', v_q.id,
        'questionText', v_q.question_text,
        'selectedText', coalesce(v_selected_text, 'No answer'),
        'correctText', coalesce(v_correct_text, ''),
        'explanation', coalesce(v_q.explanation, ''),
        'isCorrect', v_is_correct,
        'earned', v_earned
      )
    );
  end loop;

  if v_total_questions = 0 then
    raise exception 'Quiz has no questions.';
  end if;

  v_accuracy := round((v_correct_count::numeric / v_total_questions::numeric) * 100, 2);

  if v_caller is not null then
    insert into public.quiz_results (
      quiz_id,
      user_id,
      mode,
      total_score,
      correct_count,
      total_questions,
      accuracy_pct
    )
    values (
      p_quiz_id,
      v_caller,
      'self_play',
      v_total_score,
      v_correct_count,
      v_total_questions,
      v_accuracy
    )
    returning id into v_saved_id;
  end if;

  update public.quizzes
  set play_count = coalesce(play_count, 0) + 1
  where id = p_quiz_id;

  return jsonb_build_object(
    'mode', 'self_play',
    'quizId', p_quiz_id,
    'quizTitle', v_quiz.title,
    'score', v_total_score,
    'correctCount', v_correct_count,
    'totalQuestions', v_total_questions,
    'accuracyPct', v_accuracy,
    'savedResultId', v_saved_id,
    'review', v_review
  );
end;
$$;

revoke all on function public.finalize_selfplay_results_rpc(uuid, jsonb) from public;
grant execute on function public.finalize_selfplay_results_rpc(uuid, jsonb) to anon, authenticated;
