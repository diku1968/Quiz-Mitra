-- QuizMitra Migration 0004: Admin Bulk Import Questions (Transactional RPC & 15s Timer Support)
-- Safe to run multiple times in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Preserves all existing tables, data, and strict RLS policies.

-- 1. Safely expand public.questions timer_seconds check constraint to include 15 seconds
--    while preserving all existing values (5, 10, 20, 30, 60, 90).
do $$
declare
  v_constraint_name text;
begin
  select c.conname
  into v_constraint_name
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'questions'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%timer_seconds%';

  if v_constraint_name is not null then
    execute format('alter table public.questions drop constraint %I', v_constraint_name);
  end if;

  alter table public.questions
    add constraint questions_timer_seconds_check
    check (timer_seconds in (5, 10, 15, 20, 30, 60, 90));
end $$;

-- 2. Atomic, Admin-Only Transactional Bulk Import RPC
--    - Verifies active admin role via public.is_admin() (never bypasses admin authorization).
--    - Supports creating a new quiz OR safely appending to an existing quiz (never overwrites existing questions).
--    - Stores player-readable content in public.questions and answers strictly in public.quiz_answer_keys.
--    - Runs inside a single PostgreSQL transaction: any invalid row rolls back the entire import cleanly.
create or replace function public.admin_import_questions_rpc(
  p_mode text,
  p_quiz_id uuid default null,
  p_new_quiz jsonb default '{}'::jsonb,
  p_questions jsonb default '[]'::jsonb,
  p_skip_duplicates boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin_id uuid := auth.uid();
  v_quiz_id uuid;
  v_quiz_title text;
  v_title text;
  v_description text;
  v_category_id uuid;
  v_language text;
  v_visibility text;
  v_status text;
  v_next_pos integer := 0;
  v_existing_keys text[] := array[]::text[];
  v_seen_keys text[] := array[]::text[];
  v_item jsonb;
  v_idx integer := 0;
  v_q_text text;
  v_norm_key text;
  v_opt_a text;
  v_opt_b text;
  v_opt_c text;
  v_opt_d text;
  v_correct_id text;
  v_points integer;
  v_timer integer;
  v_explanation text;
  v_inserted_q_id uuid;
  v_imported_count integer := 0;
  v_skipped_duplicates integer := 0;
begin
  -- Strict server-side admin verification (active admin in public.profiles)
  if v_admin_id is null or not public.is_admin() then
    raise exception 'Unauthorized: Administrator privileges are required to import questions.'
      using errcode = '42501';
  end if;

  if p_questions is null or jsonb_typeof(p_questions) <> 'array' or jsonb_array_length(p_questions) = 0 then
    raise exception 'At least one valid question is required for import.';
  end if;

  if jsonb_array_length(p_questions) > 200 then
    raise exception 'Import batch cannot exceed 200 questions per request.';
  end if;

  -- Step A: Create new quiz or lock existing target quiz
  if p_mode = 'new' then
    v_title := trim(coalesce(p_new_quiz ->> 'title', ''));
    v_description := trim(coalesce(p_new_quiz ->> 'description', ''));
    v_language := lower(trim(coalesce(p_new_quiz ->> 'language', 'en')));
    v_visibility := lower(trim(coalesce(p_new_quiz ->> 'visibility', 'public')));
    v_status := lower(trim(coalesce(p_new_quiz ->> 'status', 'draft')));

    if char_length(v_title) < 3 or char_length(v_title) > 140 then
      raise exception 'Quiz title must be between 3 and 140 characters.';
    end if;
    if char_length(v_description) > 600 then
      raise exception 'Quiz description must be 600 characters or fewer.';
    end if;
    if v_language not in ('en', 'hi', 'gu') then
      raise exception 'Quiz language must be en, hi, or gu.';
    end if;
    if v_visibility not in ('public', 'private') then
      raise exception 'Quiz visibility must be public or private.';
    end if;
    if v_status not in ('draft', 'published') then
      raise exception 'Quiz status must be draft or published.';
    end if;

    if nullif(trim(coalesce(p_new_quiz ->> 'category_id', '')), '') is not null then
      v_category_id := (p_new_quiz ->> 'category_id')::uuid;
      if not exists (select 1 from public.categories where id = v_category_id) then
        raise exception 'Selected category does not exist.';
      end if;
    else
      v_category_id := null;
    end if;

    insert into public.quizzes (
      owner_id,
      category_id,
      title,
      description,
      language,
      visibility,
      status
    )
    values (
      v_admin_id,
      v_category_id,
      v_title,
      v_description,
      v_language,
      v_visibility,
      v_status
    )
    returning id, title into v_quiz_id, v_quiz_title;

    v_next_pos := 0;

  elsif p_mode = 'existing' then
    if p_quiz_id is null then
      raise exception 'A target quiz must be selected.';
    end if;

    select id, title
    into v_quiz_id, v_quiz_title
    from public.quizzes
    where id = p_quiz_id
    for update;

    if not found then
      raise exception 'Selected target quiz was not found.';
    end if;

    select coalesce(max(position), -1) + 1
    into v_next_pos
    from public.questions
    where quiz_id = v_quiz_id;

    select coalesce(
      array_agg(lower(regexp_replace(trim(question_text), '\s+', ' ', 'g'))),
      array[]::text[]
    )
    into v_existing_keys
    from public.questions
    where quiz_id = v_quiz_id;

  else
    raise exception 'Invalid import mode. Expected "new" or "existing".';
  end if;

  -- Step B: Validate and atomically insert questions + isolated answer keys
  for v_item in select * from jsonb_array_elements(p_questions)
  loop
    v_idx := v_idx + 1;
    v_q_text := trim(coalesce(v_item ->> 'question_text', ''));
    v_opt_a := trim(coalesce(v_item ->> 'option_a', ''));
    v_opt_b := trim(coalesce(v_item ->> 'option_b', ''));
    v_opt_c := trim(coalesce(v_item ->> 'option_c', ''));
    v_opt_d := trim(coalesce(v_item ->> 'option_d', ''));
    v_correct_id := lower(trim(coalesce(v_item ->> 'correct_option_id', '')));
    v_points := coalesce((v_item ->> 'points')::integer, 0);
    v_timer := coalesce((v_item ->> 'timer_seconds')::integer, 0);
    v_explanation := trim(coalesce(v_item ->> 'explanation', ''));

    if char_length(v_q_text) < 2 or char_length(v_q_text) > 500 then
      raise exception 'Row %: Question text must be between 2 and 500 characters.', v_idx;
    end if;
    if char_length(v_opt_a) < 1 or char_length(v_opt_a) > 140
      or char_length(v_opt_b) < 1 or char_length(v_opt_b) > 140
      or char_length(v_opt_c) < 1 or char_length(v_opt_c) > 140
      or char_length(v_opt_d) < 1 or char_length(v_opt_d) > 140 then
      raise exception 'Row %: All four options (A, B, C, D) are required (1-140 chars each).', v_idx;
    end if;
    if v_correct_id not in ('a', 'b', 'c', 'd') then
      raise exception 'Row %: Correct answer must be A, B, C, or D.', v_idx;
    end if;
    if v_points not in (500, 1000, 1500, 2000) then
      raise exception 'Row %: Points must be 500, 1000, 1500, or 2000.', v_idx;
    end if;
    if v_timer not in (5, 10, 15, 20, 30, 60, 90) then
      raise exception 'Row %: Time limit must be 5, 10, 15, 20, 30, or 60 seconds.', v_idx;
    end if;
    if char_length(v_explanation) > 500 then
      raise exception 'Row %: Explanation must be 500 characters or fewer.', v_idx;
    end if;

    v_norm_key := lower(regexp_replace(v_q_text, '\s+', ' ', 'g'));
    if p_skip_duplicates and (v_norm_key = any(v_existing_keys) or v_norm_key = any(v_seen_keys)) then
      v_skipped_duplicates := v_skipped_duplicates + 1;
      continue;
    end if;
    v_seen_keys := array_append(v_seen_keys, v_norm_key);

    insert into public.questions (
      quiz_id,
      position,
      question_text,
      options,
      timer_seconds,
      points
    )
    values (
      v_quiz_id,
      v_next_pos,
      v_q_text,
      jsonb_build_array(
        jsonb_build_object('id', 'a', 'text', v_opt_a),
        jsonb_build_object('id', 'b', 'text', v_opt_b),
        jsonb_build_object('id', 'c', 'text', v_opt_c),
        jsonb_build_object('id', 'd', 'text', v_opt_d)
      ),
      v_timer,
      v_points
    )
    returning id into v_inserted_q_id;

    insert into public.quiz_answer_keys (
      question_id,
      quiz_id,
      correct_option_id,
      explanation
    )
    values (
      v_inserted_q_id,
      v_quiz_id,
      v_correct_id,
      v_explanation
    );

    v_next_pos := v_next_pos + 1;
    v_imported_count := v_imported_count + 1;
  end loop;

  if v_imported_count = 0 and p_mode = 'new' then
    raise exception 'No questions were imported (all rows were duplicates). New quiz creation rolled back.';
  end if;

  return jsonb_build_object(
    'quizId', v_quiz_id,
    'quizTitle', v_quiz_title,
    'importedCount', v_imported_count,
    'skippedDuplicates', v_skipped_duplicates
  );
end;
$$;

revoke all on function public.admin_import_questions_rpc(text, uuid, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.admin_import_questions_rpc(text, uuid, jsonb, jsonb, boolean) to authenticated;
