-- QuizMitra Migration 0002: Strict Row Level Security, Scoped Realtime & Bounded Storage

-- ── Helper: Verified Admin Check ──────────────────────────────────────────────
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'admin'
      and is_active = true
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, service_role;

-- ── Enable RLS on EVERY table (Deny by Default) ───────────────────────────────
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.quizzes enable row level security;
alter table public.questions enable row level security;
alter table public.quiz_answer_keys enable row level security;
alter table public.quiz_results enable row level security;
alter table public.live_games enable row level security;
alter table public.game_players enable row level security;
alter table public.game_answers enable row level security;
alter table public.game_events enable row level security;
alter table public.reports enable row level security;
alter table public.rate_limits enable row level security;

-- ── Column-level defense-in-depth on reconnect_token_hash ─────────────────────
revoke select (reconnect_token_hash) on public.game_players from anon, authenticated;

-- ── 1. profiles policies ──────────────────────────────────────────────────────
create policy "profiles_select_self_or_admin"
  on public.profiles for select
  to authenticated
  using (id = auth.uid() or public.is_admin());

create policy "profiles_update_self_safe_fields"
  on public.profiles for update
  to authenticated
  using (id = auth.uid() and is_active = true)
  with check (id = auth.uid() and is_active = true);

-- ── 2. categories policies ────────────────────────────────────────────────────
create policy "categories_select_active_public"
  on public.categories for select
  to anon, authenticated
  using (is_active = true or public.is_admin());

create policy "categories_admin_insert"
  on public.categories for insert
  to authenticated
  with check (public.is_admin());

create policy "categories_admin_update"
  on public.categories for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy "categories_admin_delete"
  on public.categories for delete
  to authenticated
  using (public.is_admin());

-- ── 3. quizzes policies ───────────────────────────────────────────────────────
create policy "quizzes_select_public_published"
  on public.quizzes for select
  to anon, authenticated
  using (
    (status = 'published' and visibility = 'public')
    or owner_id = auth.uid()
    or public.is_admin()
  );

create policy "quizzes_insert_owner"
  on public.quizzes for insert
  to authenticated
  with check (
    owner_id = auth.uid()
    and status in ('draft', 'published')
  );

create policy "quizzes_update_owner_or_admin"
  on public.quizzes for update
  to authenticated
  using (owner_id = auth.uid() or public.is_admin())
  with check (
    (owner_id = auth.uid() and status in ('draft', 'published', 'unpublished'))
    or public.is_admin()
  );

create policy "quizzes_delete_owner_or_admin"
  on public.quizzes for delete
  to authenticated
  using (owner_id = auth.uid() or public.is_admin());

-- ── 4. questions policies (never contains correct answers; private quizzes stay protected) ──
create policy "questions_select_permitted_quizzes"
  on public.questions for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.quizzes q
      where q.id = questions.quiz_id
        and (
          (q.status = 'published' and q.visibility = 'public')
          or q.owner_id = auth.uid()
          or public.is_admin()
        )
    )
  );

create policy "questions_insert_owner_or_admin"
  on public.questions for insert
  to authenticated
  with check (
    exists (
      select 1 from public.quizzes q
      where q.id = questions.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

create policy "questions_update_owner_or_admin"
  on public.questions for update
  to authenticated
  using (
    exists (
      select 1 from public.quizzes q
      where q.id = questions.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  )
  with check (
    exists (
      select 1 from public.quizzes q
      where q.id = questions.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

create policy "questions_delete_owner_or_admin"
  on public.questions for delete
  to authenticated
  using (
    exists (
      select 1 from public.quizzes q
      where q.id = questions.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

-- ── 5. quiz_answer_keys policies (STRICT OWNER / ADMIN ISOLATION) ─────────────
-- Zero anon access. Zero non-owner player access. Edge Functions read via service_role.
create policy "answer_keys_select_owner_or_admin"
  on public.quiz_answer_keys for select
  to authenticated
  using (
    exists (
      select 1 from public.quizzes q
      where q.id = quiz_answer_keys.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

create policy "answer_keys_insert_owner_or_admin"
  on public.quiz_answer_keys for insert
  to authenticated
  with check (
    exists (
      select 1 from public.quizzes q
      where q.id = quiz_answer_keys.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

create policy "answer_keys_update_owner_or_admin"
  on public.quiz_answer_keys for update
  to authenticated
  using (
    exists (
      select 1 from public.quizzes q
      where q.id = quiz_answer_keys.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  )
  with check (
    exists (
      select 1 from public.quizzes q
      where q.id = quiz_answer_keys.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

create policy "answer_keys_delete_owner_or_admin"
  on public.quiz_answer_keys for delete
  to authenticated
  using (
    exists (
      select 1 from public.quizzes q
      where q.id = quiz_answer_keys.quiz_id
        and (q.owner_id = auth.uid() or public.is_admin())
    )
  );

-- ── 6. quiz_results policies (server-only writes via Edge Functions) ──────────
create policy "quiz_results_select_own_or_admin"
  on public.quiz_results for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- ── 7. live_games policies (server-authoritative mutations only) ──────────────
-- Direct client INSERT/UPDATE/DELETE intentionally omitted: all transitions run via Edge Functions.
create policy "live_games_select_active_or_host_or_admin"
  on public.live_games for select
  to anon, authenticated
  using (
    host_id = auth.uid()
    or public.is_admin()
    or status <> 'CANCELLED'
  );

-- ── 8. game_players policies (server-authoritative scoring only) ──────────────
-- Direct client INSERT/UPDATE/DELETE intentionally omitted: players cannot alter scores.
create policy "game_players_select_for_game_participants"
  on public.game_players for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.live_games g
      where g.id = game_players.game_id
        and (
          g.host_id = auth.uid()
          or public.is_admin()
          or g.status <> 'CANCELLED'
        )
    )
  );

-- ── 9. game_answers policies (server-authoritative submission only) ───────────
create policy "game_answers_select_host_or_admin"
  on public.game_answers for select
  to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_answers.game_id
        and g.host_id = auth.uid()
    )
  );

-- ── 10. game_events policies (host & admin audit read only) ───────────────────
create policy "game_events_select_host_or_admin"
  on public.game_events for select
  to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.live_games g
      where g.id = game_events.game_id
        and g.host_id = auth.uid()
    )
  );

-- ── 11. reports policies ──────────────────────────────────────────────────────
create policy "reports_insert_authenticated"
  on public.reports for insert
  to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

create policy "reports_select_own_or_admin"
  on public.reports for select
  to authenticated
  using (reporter_id = auth.uid() or public.is_admin());

create policy "reports_update_admin_only"
  on public.reports for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ── 12. rate_limits policies ──────────────────────────────────────────────────
-- Intentionally ZERO client policies. Accessed exclusively by Edge Functions via service_role.

-- ── Scoped Realtime Publication (Minimize Free-Tier Message Usage) ────────────
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'live_games'
    ) then
      alter publication supabase_realtime add table public.live_games;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'game_players'
    ) then
      alter publication supabase_realtime add table public.game_players;
    end if;
  end if;
end;
$$;

-- ── Bounded Storage Bucket for Quiz Cover & Question Images (<= 300 KB) ───────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'quiz-media',
  'quiz-media',
  true,
  307200,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "quiz_media_public_read" on storage.objects;
create policy "quiz_media_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'quiz-media');

drop policy if exists "quiz_media_owner_upload" on storage.objects;
create policy "quiz_media_owner_upload"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'quiz-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "quiz_media_owner_delete" on storage.objects;
create policy "quiz_media_owner_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'quiz-media'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_admin()
    )
  );
