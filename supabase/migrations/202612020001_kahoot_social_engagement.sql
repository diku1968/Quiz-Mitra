-- QuizMitra Migration 0006: Kahoot Social Engagement (Likes, Plays & Participants Counters)
-- Safe to run multiple times in Supabase Dashboard -> SQL Editor -> New query -> Run.

-- 1. Add social counter columns to public.quizzes (keeping play_count and plays_count aligned)
alter table public.quizzes
  add column if not exists plays_count integer not null default 0 check (plays_count >= 0);

alter table public.quizzes
  add column if not exists participants_count integer not null default 0 check (participants_count >= 0);

alter table public.quizzes
  add column if not exists likes_count integer not null default 0 check (likes_count >= 0);

-- Backfill plays_count from existing play_count
update public.quizzes
set plays_count = greatest(coalesce(plays_count, 0), coalesce(play_count, 0))
where coalesce(plays_count, 0) <> greatest(coalesce(plays_count, 0), coalesce(play_count, 0));

-- Keep play_count and plays_count synchronized whenever either changes
create or replace function public.sync_quiz_play_counts()
returns trigger
language plpgsql
as $$
begin
  if new.plays_count is distinct from old.plays_count and new.play_count = old.play_count then
    new.play_count := new.plays_count;
  elsif new.play_count is distinct from old.play_count and new.plays_count = old.plays_count then
    new.plays_count := new.play_count;
  else
    new.play_count := greatest(coalesce(new.play_count, 0), coalesce(new.plays_count, 0));
    new.plays_count := new.play_count;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_quizzes_sync_play_counts on public.quizzes;
create trigger trg_quizzes_sync_play_counts
before update on public.quizzes
for each row execute function public.sync_quiz_play_counts();

-- 2. Create public.quiz_likes table (supports both signed-in users and guest browsers via visitor_key)
create table if not exists public.quiz_likes (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete cascade,
  visitor_key text not null default '',
  created_at timestamptz not null default now(),
  constraint chk_quiz_likes_actor check (user_id is not null or char_length(trim(visitor_key)) >= 6)
);

create unique index if not exists idx_quiz_likes_quiz_user
  on public.quiz_likes (quiz_id, user_id)
  where user_id is not null;

create unique index if not exists idx_quiz_likes_quiz_visitor
  on public.quiz_likes (quiz_id, visitor_key)
  where user_id is null and visitor_key <> '';

create index if not exists idx_quiz_likes_quiz on public.quiz_likes (quiz_id);

-- Automatically keep quizzes.likes_count synced with quiz_likes rows
create or replace function public.sync_quiz_likes_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_quiz_id uuid := coalesce(new.quiz_id, old.quiz_id);
begin
  update public.quizzes
  set likes_count = (
    select count(*)::integer from public.quiz_likes where quiz_id = target_quiz_id
  )
  where id = target_quiz_id;
  return null;
end;
$$;

drop trigger if exists trg_quiz_likes_sync_count on public.quiz_likes;
create trigger trg_quiz_likes_sync_count
after insert or delete on public.quiz_likes
for each row execute function public.sync_quiz_likes_count();

-- 3. Enable RLS & Direct Client Policies on public.quiz_likes
alter table public.quiz_likes enable row level security;

grant select, insert, delete on public.quiz_likes to anon, authenticated;

drop policy if exists "quiz_likes_select_public" on public.quiz_likes;
create policy "quiz_likes_select_public"
  on public.quiz_likes for select
  to anon, authenticated
  using (true);

drop policy if exists "quiz_likes_insert_public" on public.quiz_likes;
create policy "quiz_likes_insert_public"
  on public.quiz_likes for insert
  to anon, authenticated
  with check (
    (user_id is null or user_id = auth.uid())
    and exists (
      select 1 from public.quizzes q
      where q.id = quiz_likes.quiz_id
        and (
          (q.status = 'published' and q.visibility = 'public')
          or q.owner_id = auth.uid()
          or public.is_admin()
        )
    )
  );

drop policy if exists "quiz_likes_delete_own" on public.quiz_likes;
create policy "quiz_likes_delete_own"
  on public.quiz_likes for delete
  to anon, authenticated
  using (
    (auth.uid() is not null and user_id = auth.uid())
    or (user_id is null and char_length(trim(visitor_key)) >= 6)
    or public.is_admin()
  );

-- 4. Allow direct public play/participant counter increments on public published quizzes
-- (Also keeps owner/admin update privileges intact; trigger prevents tampering with non-counter fields for non-owners)
grant update (play_count, plays_count, participants_count, likes_count) on public.quizzes to anon, authenticated;

drop policy if exists "quizzes_update_public_counters" on public.quizzes;
create policy "quizzes_update_public_counters"
  on public.quizzes for update
  to anon, authenticated
  using (status = 'published' and visibility = 'public')
  with check (status = 'published' and visibility = 'public');

-- Guard: prevent non-owners from mutating title/status/owner_id while allowing counter increments
create or replace function public.guard_quiz_public_counter_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if jwt_role = 'service_role' or current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;

  if auth.uid() is not null and (old.owner_id = auth.uid() or public.is_admin()) then
    return new;
  end if;

  if (new.owner_id is distinct from old.owner_id)
    or (new.title is distinct from old.title)
    or (new.description is distinct from old.description)
    or (new.visibility is distinct from old.visibility)
    or (new.status is distinct from old.status)
    or (new.category_id is distinct from old.category_id)
    or (new.language is distinct from old.language)
    or (new.cover_image_url is distinct from old.cover_image_url)
    or (new.moderation_note is distinct from old.moderation_note)
  then
    raise exception 'Only the quiz owner or an admin can edit quiz details.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_quizzes_guard_public_counter_update on public.quizzes;
create trigger trg_quizzes_guard_public_counter_update
before update on public.quizzes
for each row execute function public.guard_quiz_public_counter_update();

-- 5. Allow public profile display_name + avatar_url lookup for creator badges on Discover
drop policy if exists "profiles_select_public_creators" on public.profiles;
create policy "profiles_select_public_creators"
  on public.profiles for select
  to anon, authenticated
  using (
    is_active = true
    and exists (
      select 1 from public.quizzes q
      where q.owner_id = profiles.id
        and q.status = 'published'
        and q.visibility = 'public'
    )
  );
