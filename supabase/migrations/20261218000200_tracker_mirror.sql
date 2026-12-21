-- Cermin Supabase -> Google Sheet: keadaan sinkron, kunci (lease), backoff, jatah harian, dan penjadwal pg_cron.
--
-- Hemat kuota: cron berdetak tiap 2 menit tetapi hanya memanggil aplikasi bila ADA baris pending. Idle = tidak ada
-- panggilan ke Vercel maupun Google. Satu detak penuh harian (jaring pengaman) menandai semua baris pending lagi
-- sehingga Sheet yang diubah tangan kembali selaras, sekaligus menjaga project Free tidak di-pause karena sepi.

create table public.sync_state (
  id boolean primary key default true check (id),
  lease_token uuid,
  lease_until timestamptz,
  next_run_at timestamptz not null default now(),
  failures integer not null default 0,
  last_error text,
  last_ok_at timestamptz,
  day date not null default current_date,
  runs_today integer not null default 0
);
insert into public.sync_state (id) values (true);

alter table public.sync_state enable row level security;
revoke all on public.sync_state from public, anon, authenticated;
grant select, insert, update, delete on public.sync_state to service_role;
create policy "hanya server" on public.sync_state as restrictive for all to anon, authenticated using (false) with check (false);

-- Ambil kunci sinkron. Menolak (null) bila: kunci masih dipegang, sedang backoff karena gagal, jatah harian habis,
-- atau terlalu rapat dengan sinkron sukses sebelumnya.
create function public.tk_sync_acquire(p_token uuid, p_min_gap_seconds integer default 45, p_daily_cap integer default 1500)
returns jsonb language plpgsql set search_path = '' as $$
declare s public.sync_state;
begin
  update public.sync_state set day = current_date, runs_today = 0 where id and day <> current_date;
  update public.sync_state set lease_token = p_token, lease_until = now() + interval '4 minutes', runs_today = runs_today + 1
  where id
    and (lease_until is null or lease_until < now())
    and (failures = 0 or next_run_at <= now())
    and runs_today < p_daily_cap
    and (last_ok_at is null or last_ok_at <= now() - make_interval(secs => p_min_gap_seconds))
  returning * into s;
  if not found then return null; end if;
  return to_jsonb(s);
end $$;

-- Selesai: sukses mereset kegagalan; gagal menaikkan backoff (1, 2, 4, ... maksimal 30 menit) dan menghormati Retry-After.
create function public.tk_sync_finish(p_token uuid, p_error text default null, p_retry_after_seconds integer default 0)
returns void language plpgsql set search_path = '' as $$
begin
  if p_error is null then
    update public.sync_state set lease_token = null, lease_until = null, failures = 0, last_error = null,
      last_ok_at = now(), next_run_at = now()
    where id and lease_token = p_token;
  else
    update public.sync_state set lease_token = null, lease_until = null, failures = failures + 1, last_error = left(p_error, 500),
      next_run_at = now() + make_interval(secs => greatest(p_retry_after_seconds, least(60 * power(2, least(failures, 5))::int, 1800)))
    where id and lease_token = p_token;
  end if;
end $$;

-- Ada pekerjaan? 'push' bila ada baris pending dan sinkron boleh jalan, selain itu null.
create function public.tk_sync_due() returns text
language sql stable set search_path = '' as $$
  select case
    when not coalesce((select (lease_until is null or lease_until < now()) and (failures = 0 or next_run_at <= now()) from public.sync_state where id), false) then null
    when exists (select 1 from public.sheet_row where pending) then 'push'
    else null
  end;
$$;

-- Tab yang punya baris pending, dan baris pending-nya: [[row, cells, rev], ...].
create function public.tk_pending_tabs() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(distinct tab), '[]'::jsonb) from public.sheet_row where pending;
$$;

create function public.tk_pending(p_tab text, p_limit integer default 300) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_array(row_no, cells, rev) order by row_no), '[]'::jsonb)
  from (select * from public.sheet_row where tab = p_tab and pending order by row_no limit least(greatest(p_limit, 1), 500)) x;
$$;

-- Tandai baris sudah tercermin: [[row, rev], ...]; hanya bila baris belum berubah lagi sejak dibaca.
create function public.tk_mark_synced(p_tab text, p_rows jsonb) returns integer
language plpgsql set search_path = '' as $$
declare r jsonb; n int := 0;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    update public.sheet_row set pending = false
    where tab = p_tab and row_no = (r ->> 0)::int and rev = (r ->> 1)::bigint;
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Rekonsiliasi penuh (jaring pengaman harian / setelah Sheet diubah tangan): tandai semua baris pending lagi.
create function public.tk_mark_all_pending(p_tab text default null) returns integer
language plpgsql set search_path = '' as $$
declare n int;
begin
  update public.sheet_row set pending = true where cells <> '[]'::jsonb and (p_tab is null or tab = p_tab) and not pending;
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Penjadwal pg_cron + pg_net ──────────────────────────────────────────────────────────────────────
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create function public.tk_sync_cron(p_full boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if p_full then perform public.tk_mark_all_pending(); end if;
  if public.tk_sync_due() is null then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'tk_sync_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'tk_sync_secret';
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    body := jsonb_build_object('kind', case when p_full then 'full' else 'push' end),
    timeout_milliseconds := 55000);
end $$;

-- Aktifkan jadwal: simpan URL dan rahasia di Vault (tidak pernah di tabel biasa), jadwalkan dua pekerjaan.
create function public.tk_sync_enable(p_url text, p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_url !~ '^https://' or length(p_secret) < 24 then raise exception 'url https dan rahasia >= 24 karakter wajib'; end if;
  delete from vault.secrets where name in ('tk_sync_url', 'tk_sync_secret');
  perform vault.create_secret(p_url, 'tk_sync_url');
  perform vault.create_secret(p_secret, 'tk_sync_secret');
  perform cron.unschedule(jobname) from cron.job where jobname in ('tk-sync-tick', 'tk-sync-daily');
  perform cron.schedule('tk-sync-tick', '*/2 * * * *', 'select public.tk_sync_cron()');
  -- 20:00 UTC = 03:00 WIB
  perform cron.schedule('tk-sync-daily', '0 20 * * *', $job$select public.tk_sync_cron(true)$job$);
end $$;

create function public.tk_sync_disable() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('tk-sync-tick', 'tk-sync-daily');
  delete from vault.secrets where name in ('tk_sync_url', 'tk_sync_secret');
end $$;

-- ── Penjaga lockdown dan ping kesehatan ─────────────────────────────────────────────────────────────
create function public.tk_lockdown_report() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(v order by v), '[]'::jsonb) from (
    select 'tanpa RLS: ' || c.relname as v
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
    union all
    select 'hak akses tabel untuk ' || g.grantee || ': ' || g.table_name
      from information_schema.role_table_grants g
     where g.table_schema = 'public' and g.grantee in ('anon', 'authenticated', 'PUBLIC')
    union all
    select 'tanpa kebijakan penolak: ' || c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                       and p.permissive = 'RESTRICTIVE')
    union all
    select 'fungsi bisa dijalankan ' || r.rolname || ': ' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      join pg_roles r on r.rolname in ('anon', 'authenticated')
     where n.nspname = 'public' and p.prokind = 'f' and has_function_privilege(r.oid, p.oid, 'EXECUTE')
    union all
    select 'fungsi bisa dijalankan PUBLIC: ' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
  ) t;
$$;

create function public.tk_ping() returns boolean
language sql stable set search_path = '' as $$ select true; $$;

revoke all on function public.tk_sync_acquire(uuid, integer, integer), public.tk_sync_finish(uuid, text, integer),
  public.tk_sync_due(), public.tk_pending_tabs(), public.tk_pending(text, integer), public.tk_mark_synced(text, jsonb),
  public.tk_mark_all_pending(text), public.tk_sync_cron(boolean), public.tk_sync_enable(text, text), public.tk_sync_disable(),
  public.tk_lockdown_report(), public.tk_ping() from public, anon, authenticated;
grant execute on function public.tk_sync_acquire(uuid, integer, integer), public.tk_sync_finish(uuid, text, integer),
  public.tk_sync_due(), public.tk_pending_tabs(), public.tk_pending(text, integer), public.tk_mark_synced(text, jsonb),
  public.tk_mark_all_pending(text), public.tk_sync_cron(boolean), public.tk_sync_enable(text, text), public.tk_sync_disable(),
  public.tk_lockdown_report(), public.tk_ping() to service_role;
