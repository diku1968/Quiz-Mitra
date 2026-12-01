-- QuizMitra Migration 0001: Core Schema, Constraints, Indexes & Security Triggers
-- PostgreSQL 15+ (Supabase Free Tier)

create extension if not exists pgcrypto;

-- ── Utility: Automatic updated_at trigger ─────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── 1. profiles ───────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(trim(display_name)) between 2 and 60),
  avatar_url text,
  preferred_language text not null default 'en' check (preferred_language in ('en', 'hi', 'gu')),
  role text not null default 'user' check (role in ('user', 'admin')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_role on public.profiles (role);

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

-- Prevent browser-side privilege escalation on role or account suspension flags
create or replace function public.prevent_profile_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if (new.role is distinct from old.role) or (new.is_active is distinct from old.is_active) then
    if jwt_role <> 'service_role' and current_user not in ('postgres', 'supabase_admin', 'service_role') then
      raise exception 'Role and account status can only be modified by an authorized server process.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_protect_privileges on public.profiles;
create trigger trg_profiles_protect_privileges
before update on public.profiles
for each row execute function public.prevent_profile_privilege_escalation();

-- Automatically provision a standard 'user' profile when a new auth user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_name text;
  raw_lang text;
begin
  raw_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    split_part(coalesce(new.email, 'QuizMitra User'), '@', 1)
  );
  if char_length(raw_name) < 2 then
    raw_name := 'QuizMitra User';
  end if;
  raw_name := left(raw_name, 60);

  raw_lang := coalesce(new.raw_user_meta_data ->> 'preferred_language', 'en');
  if raw_lang not in ('en', 'hi', 'gu') then
    raw_lang := 'en';
  end if;

  insert into public.profiles (id, display_name, preferred_language, role)
  values (new.id, raw_name, raw_lang, 'user')
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- Backfill profiles for any users who signed up before migrations were applied
insert into public.profiles (id, display_name, preferred_language, role)
select
  u.id,
  left(
    case
      when char_length(
        coalesce(
          nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
          split_part(coalesce(u.email, 'QuizMitra User'), '@', 1)
        )
      ) < 2 then 'QuizMitra User'
      else coalesce(
        nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
        split_part(coalesce(u.email, 'QuizMitra User'), '@', 1)
      )
    end,
    60
  ),
  case
    when (u.raw_user_meta_data ->> 'preferred_language') in ('en', 'hi', 'gu')
      then (u.raw_user_meta_data ->> 'preferred_language')
    else 'en'
  end,
  'user'
from auth.users u
on conflict (id) do nothing;

-- ── 2. categories ─────────────────────────────────────────────────────────────
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(trim(name)) between 2 and 60),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  description text not null default '',
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_categories_active_order on public.categories (is_active, sort_order, name);

drop trigger if exists trg_categories_updated_at on public.categories;
create trigger trg_categories_updated_at
before update on public.categories
for each row execute function public.set_updated_at();

insert into public.categories (name, slug, description, sort_order)
values
  ('Science', 'science', 'Physics, chemistry, biology, earth science, and space exploration.', 1),
  ('History & Culture', 'history-culture', 'World history, Indian heritage, civics, and cultural arts.', 2),
  ('Math & Logic', 'math-logic', 'Arithmetic, geometry, puzzles, and logical reasoning.', 3),
  ('Technology', 'technology', 'Computing, programming, web standards, and digital literacy.', 4),
  ('Languages', 'languages', 'English, Hindi, Gujarati grammar, vocabulary, and literature.', 5),
  ('General Knowledge', 'general-knowledge', 'Geography, current affairs, sports, and everyday trivia.', 6)
on conflict (slug) do nothing;

-- ── 3. quizzes ────────────────────────────────────────────────────────────────
create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  category_id uuid references public.categories (id) on delete set null,
  title text not null check (char_length(trim(title)) between 3 and 140),
  description text not null default '' check (char_length(description) <= 600),
  language text not null default 'en' check (language in ('en', 'hi', 'gu')),
  cover_image_url text,
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  status text not null default 'draft' check (status in ('draft', 'published', 'rejected', 'unpublished')),
  moderation_note text not null default '',
  question_count integer not null default 0 check (question_count >= 0),
  play_count integer not null default 0 check (play_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_quizzes_discover
  on public.quizzes (status, visibility, category_id, language, created_at desc);
create index if not exists idx_quizzes_owner
  on public.quizzes (owner_id, updated_at desc);

drop trigger if exists trg_quizzes_updated_at on public.quizzes;
create trigger trg_quizzes_updated_at
before update on public.quizzes
for each row execute function public.set_updated_at();

-- ── 4. questions (player-readable content ONLY — zero answer keys) ────────────
create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  position integer not null check (position >= 0),
  question_text text not null check (char_length(trim(question_text)) between 2 and 500),
  image_url text,
  options jsonb not null check (
    jsonb_typeof(options) = 'array'
    and jsonb_array_length(options) between 2 and 4
  ),
  timer_seconds integer not null default 20 check (timer_seconds in (5, 10, 20, 30, 60, 90)),
  points integer not null default 1000 check (points in (500, 1000, 1500, 2000)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (quiz_id, position)
);

create index if not exists idx_questions_quiz_position on public.questions (quiz_id, position);

drop trigger if exists trg_questions_updated_at on public.questions;
create trigger trg_questions_updated_at
before update on public.questions
for each row execute function public.set_updated_at();

-- Keep quizzes.question_count synchronized automatically
create or replace function public.sync_quiz_question_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_quiz_id uuid := coalesce(new.quiz_id, old.quiz_id);
begin
  update public.quizzes
  set question_count = (
    select count(*)::integer from public.questions where quiz_id = target_quiz_id
  )
  where id = target_quiz_id;
  return null;
end;
$$;

drop trigger if exists trg_questions_sync_count on public.questions;
create trigger trg_questions_sync_count
after insert or delete on public.questions
for each row execute function public.sync_quiz_question_count();

-- ── 5. quiz_answer_keys (STRICTLY ISOLATED from player/public reads) ──────────
create table if not exists public.quiz_answer_keys (
  question_id uuid primary key references public.questions (id) on delete cascade,
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  correct_option_id text not null check (char_length(trim(correct_option_id)) between 1 and 16),
  explanation text not null default '' check (char_length(explanation) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_answer_keys_quiz on public.quiz_answer_keys (quiz_id);

drop trigger if exists trg_answer_keys_updated_at on public.quiz_answer_keys;
create trigger trg_answer_keys_updated_at
before update on public.quiz_answer_keys
for each row execute function public.set_updated_at();

-- ── 6. live_games ─────────────────────────────────────────────────────────────
create table if not exists public.live_games (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete restrict,
  host_id uuid not null references public.profiles (id) on delete restrict,
  pin char(6) not null check (pin ~ '^[0-9]{6}$'),
  status text not null default 'WAITING' check (
    status in (
      'WAITING',
      'QUESTION_START',
      'ANSWER_SUBMISSION',
      'ANSWER_LOCKED',
      'ANSWER_REVEAL',
      'LEADERBOARD',
      'NEXT_QUESTION',
      'PAUSED',
      'CANCELLED',
      'FINAL_RESULTS'
    )
  ),
  current_question_index integer not null default 0 check (current_question_index >= 0),
  question_started_at timestamptz,
  answer_deadline_at timestamptz,
  paused_remaining_ms integer check (paused_remaining_ms is null or paused_remaining_ms >= 0),
  revealed_correct_option_id text,
  revealed_explanation text,
  max_players integer not null default 50 check (max_players between 2 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);

-- Guarantees no two active live games ever share the same 6-digit PIN
create unique index if not exists idx_live_games_active_pin
  on public.live_games (pin)
  where status not in ('FINAL_RESULTS', 'CANCELLED');

create index if not exists idx_live_games_host on public.live_games (host_id, created_at desc);
create index if not exists idx_live_games_status on public.live_games (status);

drop trigger if exists trg_live_games_updated_at on public.live_games;
create trigger trg_live_games_updated_at
before update on public.live_games
for each row execute function public.set_updated_at();

-- ── 7. quiz_results ───────────────────────────────────────────────────────────
create table if not exists public.quiz_results (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  live_game_id uuid references public.live_games (id) on delete set null,
  mode text not null check (mode in ('self_play', 'live')),
  total_score integer not null default 0 check (total_score >= 0),
  correct_count integer not null default 0 check (correct_count >= 0),
  total_questions integer not null check (total_questions > 0),
  accuracy_pct numeric(5, 2) not null default 0 check (accuracy_pct between 0 and 100),
  completed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_quiz_results_user on public.quiz_results (user_id, completed_at desc);
create index if not exists idx_quiz_results_quiz on public.quiz_results (quiz_id, completed_at desc);

-- ── 8. game_players ───────────────────────────────────────────────────────────
create table if not exists public.game_players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.live_games (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  nickname text not null check (char_length(trim(nickname)) between 2 and 24),
  nickname_normalized text not null check (char_length(trim(nickname_normalized)) between 2 and 24),
  reconnect_token_hash text not null,
  score integer not null default 0 check (score >= 0),
  correct_count integer not null default 0 check (correct_count >= 0),
  streak integer not null default 0 check (streak >= 0),
  is_connected boolean not null default true,
  last_seen_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  unique (game_id, nickname_normalized)
);

create index if not exists idx_game_players_leaderboard
  on public.game_players (game_id, score desc, joined_at asc);

-- ── 9. game_answers ───────────────────────────────────────────────────────────
create table if not exists public.game_answers (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.live_games (id) on delete cascade,
  player_id uuid not null references public.game_players (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  question_index integer not null check (question_index >= 0),
  selected_option_id text not null check (char_length(trim(selected_option_id)) between 1 and 16),
  is_correct boolean not null default false,
  response_time_ms integer not null default 0 check (response_time_ms >= 0),
  points_awarded integer not null default 0 check (points_awarded >= 0),
  submitted_at timestamptz not null default now(),
  unique (game_id, player_id, question_index)
);

create index if not exists idx_game_answers_game_q on public.game_answers (game_id, question_index);

-- ── 10. game_events ───────────────────────────────────────────────────────────
create table if not exists public.game_events (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.live_games (id) on delete cascade,
  actor_user_id uuid references public.profiles (id) on delete set null,
  event_type text not null check (char_length(trim(event_type)) between 2 and 64),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_game_events_game_created on public.game_events (game_id, created_at desc);

-- ── 11. reports ───────────────────────────────────────────────────────────────
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references public.profiles (id) on delete set null,
  quiz_id uuid references public.quizzes (id) on delete set null,
  live_game_id uuid references public.live_games (id) on delete set null,
  reason text not null check (char_length(trim(reason)) between 3 and 120),
  details text not null default '' check (char_length(details) <= 1000),
  status text not null default 'open' check (status in ('open', 'reviewing', 'resolved', 'dismissed')),
  reviewed_by uuid references public.profiles (id) on delete set null,
  resolution_note text not null default '' check (char_length(resolution_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_reports_status_created on public.reports (status, created_at desc);

drop trigger if exists trg_reports_updated_at on public.reports;
create trigger trg_reports_updated_at
before update on public.reports
for each row execute function public.set_updated_at();

-- ── 12. rate_limits (Internal Server-Only Table for Edge Functions) ───────────
create table if not exists public.rate_limits (
  bucket_key text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 1 check (request_count >= 1)
);
