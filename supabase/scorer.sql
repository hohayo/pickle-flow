-- ==================== 多場地賽程：場地記分員 ====================
-- 在 Supabase 後台 → SQL Editor 貼上整份執行一次即可（可重複執行）。
--
-- 設計：
--   - 主辦人發布賽程時帶一把主辦金鑰（host key）與每個場地的記分金鑰（court token）。
--     雲端只存金鑰的 SHA-256 雜湊，不存金鑰本身。
--   - 記分員的連結只帶自己場地的 token，只能讀賽程、寫自己場地的比分。
--   - 主辦人用 host key 讀回所有場地的比分。
--   - 資料表不開放直接存取（RLS 開啟且無 policy），一律經由下方 security definer 函式。
--   - 30 天沒更新的賽程會在下次有人發布時自動清掉。

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.pickle_sched (
  id          text primary key,
  host_hash   text not null,
  court_hash  jsonb not null,          -- ["<sha256 hex>", ...]，第 i 個是場地 i+1
  data        jsonb not null,
  updated_at  timestamptz not null default now()
);

create table if not exists public.pickle_sched_score (
  sched_id    text not null references public.pickle_sched(id) on delete cascade,
  round_no    int  not null,           -- 從 1 開始
  court_no    int  not null,           -- 從 1 開始
  score_a     int  not null,
  score_b     int  not null,
  final       boolean not null default false,
  client_ms   bigint not null,         -- 記分員手機上的時間，用來處理離線補送的先後
  updated_at  timestamptz not null default now(),
  primary key (sched_id, round_no, court_no)
);

alter table public.pickle_sched enable row level security;
alter table public.pickle_sched_score enable row level security;
revoke all on public.pickle_sched, public.pickle_sched_score from anon, authenticated;

create or replace function public.pickle_sha256(p text)
returns text language sql immutable
set search_path = public, extensions
as $$ select encode(extensions.digest(coalesce(p, ''), 'sha256'), 'hex') $$;

-- 主辦人發布（或更新）賽程
create or replace function public.pickle_sched_publish(
  p_id text, p_key text, p_tokens jsonb, p_data jsonb
) returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_courts int;
  v_hashes jsonb;
  v_existing text;
begin
  if p_id !~ '^[0-9a-f]{8,32}$' or length(coalesce(p_key, '')) < 16 then
    raise exception 'invalid id or key';
  end if;
  if jsonb_typeof(p_tokens) <> 'array' or jsonb_typeof(p_data) <> 'object' then
    raise exception 'invalid payload';
  end if;
  v_courts := jsonb_array_length(p_tokens);
  if v_courts < 1 or v_courts > 4 or pg_column_size(p_data) > 200000 then
    raise exception 'invalid payload size';
  end if;
  if exists (select 1 from jsonb_array_elements_text(p_tokens) t where length(t) < 16) then
    raise exception 'invalid token';
  end if;

  select jsonb_agg(public.pickle_sha256(t) order by ord)
    into v_hashes
    from jsonb_array_elements_text(p_tokens) with ordinality as x(t, ord);

  select host_hash into v_existing from public.pickle_sched where id = p_id;
  if v_existing is not null and v_existing <> public.pickle_sha256(p_key) then
    raise exception 'forbidden';
  end if;

  insert into public.pickle_sched (id, host_hash, court_hash, data, updated_at)
  values (p_id, public.pickle_sha256(p_key), v_hashes, p_data, now())
  on conflict (id) do update
    set court_hash = excluded.court_hash, data = excluded.data, updated_at = now();

  delete from public.pickle_sched where updated_at < now() - interval '30 days';
  return true;
end $$;

-- 記分員：讀賽程與自己場地已上傳的比分
create or replace function public.pickle_sched_get(
  p_id text, p_court int, p_token text
) returns jsonb
language plpgsql security definer stable
set search_path = public, extensions
as $$
declare
  v public.pickle_sched;
begin
  select * into v from public.pickle_sched where id = p_id;
  if v.id is null
     or p_court < 1 or p_court > jsonb_array_length(v.court_hash)
     or v.court_hash ->> (p_court - 1) <> public.pickle_sha256(p_token) then
    return null;
  end if;
  return jsonb_build_object(
    'data', v.data,
    'scores', coalesce((
      select jsonb_agg(jsonb_build_object('round', round_no, 'a', score_a, 'b', score_b,
                                          'final', final, 'client_ms', client_ms))
        from public.pickle_sched_score
       where sched_id = p_id and court_no = p_court), '[]'::jsonb)
  );
end $$;

-- 記分員：送出比分（進行中或完賽）。同一場以手機時間較新的為準，重送不會覆蓋較新的比分。
create or replace function public.pickle_sched_submit(
  p_id text, p_court int, p_token text, p_round int,
  p_a int, p_b int, p_final boolean, p_client_ms bigint
) returns boolean
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v public.pickle_sched;
begin
  select * into v from public.pickle_sched where id = p_id;
  if v.id is null
     or p_court < 1 or p_court > jsonb_array_length(v.court_hash)
     or v.court_hash ->> (p_court - 1) <> public.pickle_sha256(p_token) then
    raise exception 'forbidden';
  end if;
  if p_round < 1 or p_round > 60 or p_a < 0 or p_a > 99 or p_b < 0 or p_b > 99 then
    raise exception 'invalid score';
  end if;

  insert into public.pickle_sched_score as s
    (sched_id, round_no, court_no, score_a, score_b, final, client_ms, updated_at)
  values (p_id, p_round, p_court, p_a, p_b, coalesce(p_final, false), p_client_ms, now())
  on conflict (sched_id, round_no, court_no) do update
    set score_a = excluded.score_a, score_b = excluded.score_b, final = excluded.final,
        client_ms = excluded.client_ms, updated_at = now()
    where s.client_ms <= excluded.client_ms;
  return true;
end $$;

-- 主辦人：讀回所有場地的比分
create or replace function public.pickle_sched_scores(p_id text, p_key text)
returns jsonb
language plpgsql security definer stable
set search_path = public, extensions
as $$
begin
  if not exists (select 1 from public.pickle_sched
                  where id = p_id and host_hash = public.pickle_sha256(p_key)) then
    return null;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('round', round_no, 'court', court_no, 'a', score_a, 'b', score_b,
                                        'final', final, 'client_ms', client_ms,
                                        'updated_ms', (extract(epoch from updated_at) * 1000)::bigint))
      from public.pickle_sched_score where sched_id = p_id), '[]'::jsonb);
end $$;

revoke all on function public.pickle_sha256(text) from public, anon, authenticated;
revoke all on function public.pickle_sched_publish(text, text, jsonb, jsonb) from public;
revoke all on function public.pickle_sched_get(text, int, text) from public;
revoke all on function public.pickle_sched_submit(text, int, text, int, int, int, boolean, bigint) from public;
revoke all on function public.pickle_sched_scores(text, text) from public;
grant execute on function public.pickle_sched_publish(text, text, jsonb, jsonb) to anon, authenticated;
grant execute on function public.pickle_sched_get(text, int, text) to anon, authenticated;
grant execute on function public.pickle_sched_submit(text, int, text, int, int, int, boolean, bigint) to anon, authenticated;
grant execute on function public.pickle_sched_scores(text, text) to anon, authenticated;
