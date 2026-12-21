-- JOUMPA CSS SURVEY DASHBOARD: salinan data survei (tab Tally B2C dan B2B) di Supabase + cadangan link bagikan.
--
-- Arah SATU: Google Sheet -> Supabase. Form survei tetap menulis ke Sheet; server menyalin baris baru ke sini dan dashboard
-- membaca dari sini (cepat, tidak kena kuota baca Google). Aplikasi tidak pernah menulis balik ke tab Tally.
-- Tabel terpisah dari sheet_row (tracker) supaya cermin tracker tidak pernah menyentuh data survei.
--
-- Hemat kuota/egress (pola Timesheet OCS dan IAP): penghitung revisi per tab, baca delta, kunci (lease), jeda minimum,
-- backoff bila gagal, jatah harian. Idle = hanya probe kecil (ekor tab) tiap 2 menit; salinan penuh tiap jam.
-- Semua tabel dan fungsi hanya untuk service_role (RLS tolak-semua + hak anon/authenticated dicabut).

create table public.sv_tab (
  tab text primary key check (length(tab) between 1 and 60),
  rev bigint not null default 0,
  -- nomor baris Sheet terakhir yang berisi data (baris di bawahnya sudah dibuang)
  last_row integer not null default 0,
  header_hash text,
  updated_at timestamptz not null default now()
);

create table public.sv_row (
  tab text not null references public.sv_tab (tab) on delete cascade,
  row_no integer not null check (row_no between 1 and 50000),
  cells jsonb not null default '[]'::jsonb check (jsonb_typeof(cells) = 'array' and jsonb_array_length(cells) <= 120),
  row_hash text not null,
  rev bigint not null,
  updated_at timestamptz not null default now(),
  primary key (tab, row_no)
);
create index sv_row_changed on public.sv_row (tab, rev);

create table public.sv_state (
  id boolean primary key default true check (id),
  lease_token uuid,
  lease_until timestamptz,
  next_run_at timestamptz not null default now(),
  failures integer not null default 0,
  last_error text,
  last_ok_at timestamptz,
  last_full_at timestamptz,
  last_share_at timestamptz,
  day date not null default current_date,
  runs_today integer not null default 0
);
insert into public.sv_state (id) values (true);

-- Cadangan link bagikan (Upstash tetap sumber utama). Link yang dihapus di aplikasi dihapus juga di sini; link yang
-- diputus ditandai revoked_at. Dibaca hanya bila Upstash tidak bisa dihubungi.
create table public.share_link (
  code text primary key check (code ~ '^[A-Za-z0-9_-]{10,16}$'),
  kind text not null default 'cabang' check (kind in ('laporan', 'cabang')),
  scope text not null default '' check (length(scope) <= 4000),
  created_at timestamptz not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.sv_tab enable row level security;
alter table public.sv_row enable row level security;
alter table public.sv_state enable row level security;
alter table public.share_link enable row level security;
revoke all on public.sv_tab, public.sv_row, public.sv_state, public.share_link from public, anon, authenticated;
grant select, insert, update, delete on public.sv_tab, public.sv_row, public.sv_state, public.share_link to service_role;
create policy "hanya server" on public.sv_tab as restrictive for all to anon, authenticated using (false) with check (false);
create policy "hanya server" on public.sv_row as restrictive for all to anon, authenticated using (false) with check (false);
create policy "hanya server" on public.sv_state as restrictive for all to anon, authenticated using (false) with check (false);
create policy "hanya server" on public.share_link as restrictive for all to anon, authenticated using (false) with check (false);

-- ── Baca: hanya unduh yang berubah ──────────────────────────────────────────────────────────────────
-- {"rev":n,"last":m,"synced":ms}                          tidak berubah sejak p_since
-- {"rev":n,"last":m,"synced":ms,"delta":[[no,cells]...]}   baris yang berubah sejak p_since
-- {"rev":n,"last":m,"synced":ms,"rows":[[no,cells]...]}    salinan penuh (p_since null atau lebih baru dari server)
create function public.sv_read(p_tab text, p_since bigint default null) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_rev bigint; v_last int; v_sync bigint;
begin
  select rev, last_row into v_rev, v_last from public.sv_tab where tab = p_tab;
  if v_rev is null then return jsonb_build_object('rev', 0, 'last', 0, 'rows', '[]'::jsonb); end if;
  select coalesce(floor(extract(epoch from last_ok_at) * 1000)::bigint, 0) into v_sync from public.sv_state where id;
  if p_since is not null and p_since = v_rev then
    return jsonb_build_object('rev', v_rev, 'last', v_last, 'synced', v_sync);
  end if;
  if p_since is not null and p_since < v_rev then
    return jsonb_build_object('rev', v_rev, 'last', v_last, 'synced', v_sync, 'delta', (
      select coalesce(jsonb_agg(jsonb_build_array(row_no, cells) order by row_no), '[]'::jsonb)
      from public.sv_row where tab = p_tab and rev > p_since));
  end if;
  return jsonb_build_object('rev', v_rev, 'last', v_last, 'synced', v_sync, 'rows', (
    select coalesce(jsonb_agg(jsonb_build_array(row_no, cells) order by row_no), '[]'::jsonb)
    from public.sv_row where tab = p_tab));
end $$;

-- Status ringan untuk penyinkron: {"rev","last","header","exists"}.
create function public.sv_status(p_tab text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select jsonb_build_object('exists', true, 'rev', rev, 'last', last_row, 'header', header_hash)
                   from public.sv_tab where tab = p_tab), jsonb_build_object('exists', false, 'rev', 0, 'last', 0));
$$;

-- ── Tulis dari Sheet: hanya baris yang benar-benar berubah yang menaikkan rev ───────────────────────
-- p_rows = [{"row":5,"cells":[...]}] (maks 1000 per panggilan). p_last = nomor baris terakhir yang berisi data;
-- p_trim true membuang baris di bawah p_last (dipakai penyalinan penuh).
create function public.sv_ingest(p_tab text, p_rows jsonb, p_last integer default null, p_header_hash text default null, p_trim boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare v_rev bigint; v_new bigint; v_changed int := 0; v_n int; r jsonb; v_cells jsonb; v_meta boolean := false;
begin
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'p_rows harus array' using errcode = '22023'; end if;
  if jsonb_array_length(p_rows) > 1000 then raise exception 'terlalu banyak baris' using errcode = '54000'; end if;
  insert into public.sv_tab (tab) values (p_tab) on conflict (tab) do nothing;
  select rev into v_rev from public.sv_tab where tab = p_tab for update;
  v_new := v_rev + 1;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_cells := public.tk_trim(r -> 'cells');
    insert into public.sv_row (tab, row_no, cells, row_hash, rev)
      values (p_tab, (r ->> 'row')::int, v_cells, md5(v_cells::text), v_new)
    on conflict (tab, row_no) do update
      set cells = excluded.cells, row_hash = excluded.row_hash, rev = excluded.rev, updated_at = now()
      where public.sv_row.row_hash is distinct from excluded.row_hash;
    get diagnostics v_n = row_count;
    v_changed := v_changed + v_n;
  end loop;
  if p_trim and p_last is not null then
    delete from public.sv_row where tab = p_tab and row_no > p_last;
    get diagnostics v_n = row_count;
    v_changed := v_changed + v_n;
  end if;
  select (p_last is not null and p_last is distinct from last_row) or (p_header_hash is not null and p_header_hash is distinct from header_hash)
    into v_meta from public.sv_tab where tab = p_tab;
  if v_changed > 0 or v_meta then
    update public.sv_tab set rev = v_new, last_row = coalesce(p_last, last_row), header_hash = coalesce(p_header_hash, header_hash), updated_at = now()
      where tab = p_tab;
    return jsonb_build_object('changed', v_changed, 'rev', v_new);
  end if;
  return jsonb_build_object('changed', 0, 'rev', v_rev);
end $$;

-- ── Kunci sinkron, jeda minimum, backoff, jatah harian ──────────────────────────────────────────────
create function public.sv_acquire(p_token uuid, p_min_gap_seconds integer default 45, p_daily_cap integer default 1500)
returns jsonb language plpgsql set search_path = '' as $$
declare s public.sv_state;
begin
  update public.sv_state set day = current_date, runs_today = 0 where id and day <> current_date;
  update public.sv_state set lease_token = p_token, lease_until = now() + interval '4 minutes', runs_today = runs_today + 1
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
-- p_full true = salinan penuh sukses; p_share true = rekonsiliasi cadangan link sukses.
create function public.sv_finish(p_token uuid, p_error text default null, p_retry_after_seconds integer default 0, p_full boolean default false, p_share boolean default false)
returns void language plpgsql set search_path = '' as $$
begin
  if p_error is null then
    update public.sv_state set lease_token = null, lease_until = null, failures = 0, last_error = null,
      last_ok_at = now(), next_run_at = now(),
      last_full_at = case when p_full then now() else last_full_at end,
      last_share_at = case when p_share then now() else last_share_at end
    where id and lease_token = p_token;
  else
    update public.sv_state set lease_token = null, lease_until = null, failures = failures + 1, last_error = left(p_error, 500),
      next_run_at = now() + make_interval(secs => greatest(p_retry_after_seconds, least(60 * power(2, least(failures, 5))::int, 1800)))
    where id and lease_token = p_token;
  end if;
end $$;

create function public.sv_due() returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select (lease_until is null or lease_until < now()) and (failures = 0 or next_run_at <= now())
                          and (last_ok_at is null or last_ok_at <= now() - interval '45 seconds')
                     from public.sv_state where id), false);
$$;

-- ── Cadangan link bagikan ───────────────────────────────────────────────────────────────────────────
create function public.sl_upsert(p_link jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.share_link (code, kind, scope, created_at, expires_at, revoked_at)
  values (p_link ->> 'code', coalesce(nullif(p_link ->> 'kind', ''), 'cabang'), coalesce(p_link ->> 'scope', ''),
          (p_link ->> 'createdAt')::timestamptz, nullif(p_link ->> 'expiresAt', '')::timestamptz, nullif(p_link ->> 'revokedAt', '')::timestamptz)
  on conflict (code) do update
    set kind = excluded.kind, scope = excluded.scope, expires_at = excluded.expires_at,
        -- sekali diputus, tidak pernah dibuka lagi lewat cadangan
        revoked_at = coalesce(public.share_link.revoked_at, excluded.revoked_at), updated_at = now();
end $$;

create function public.sl_delete(p_code text) returns boolean
language plpgsql set search_path = '' as $$
declare n int;
begin
  delete from public.share_link where code = p_code;
  get diagnostics n = row_count;
  return n > 0;
end $$;

create function public.sl_get(p_code text) returns jsonb
language sql stable set search_path = '' as $$
  select (select jsonb_strip_nulls(jsonb_build_object('code', code, 'kind', kind, 'scope', scope,
            'createdAt', created_at, 'expiresAt', expires_at, 'revokedAt', revoked_at))
          from public.share_link where code = p_code);
$$;

create function public.sl_codes() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(code order by code), '[]'::jsonb) from public.share_link;
$$;

-- Buang cadangan yang tidak ada lagi di Upstash (p_keep = daftar kode yang masih ada).
create function public.sl_prune(p_keep jsonb) returns integer
language plpgsql set search_path = '' as $$
declare n int;
begin
  if jsonb_typeof(p_keep) <> 'array' then raise exception 'p_keep harus array' using errcode = '22023'; end if;
  delete from public.share_link where code not in (select jsonb_array_elements_text(p_keep));
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Penjadwal pg_cron + pg_net (URL baru di Vault; rahasia yang sama dengan cermin tracker) ──────────
create function public.sv_cron() returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  if not public.sv_due() then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'sv_sync_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'tk_sync_secret';
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    body := jsonb_build_object('kind', 'auto'),
    timeout_milliseconds := 55000);
end $$;

create function public.sv_sync_enable(p_url text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_url !~ '^https://' then raise exception 'url https wajib'; end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'tk_sync_secret') then
    raise exception 'jalankan tk_sync_enable lebih dulu (rahasia sinkron belum ada)';
  end if;
  delete from vault.secrets where name = 'sv_sync_url';
  perform vault.create_secret(p_url, 'sv_sync_url');
  perform cron.unschedule(jobname) from cron.job where jobname = 'sv-sync-tick';
  perform cron.schedule('sv-sync-tick', '*/2 * * * *', 'select public.sv_cron()');
end $$;

create function public.sv_sync_disable() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform cron.unschedule(jobname) from cron.job where jobname = 'sv-sync-tick';
  delete from vault.secrets where name = 'sv_sync_url';
end $$;

revoke all on function public.sv_read(text, bigint), public.sv_status(text), public.sv_ingest(text, jsonb, integer, text, boolean),
  public.sv_acquire(uuid, integer, integer), public.sv_finish(uuid, text, integer, boolean, boolean), public.sv_due(),
  public.sl_upsert(jsonb), public.sl_delete(text), public.sl_get(text), public.sl_codes(), public.sl_prune(jsonb),
  public.sv_cron(), public.sv_sync_enable(text), public.sv_sync_disable() from public, anon, authenticated;
grant execute on function public.sv_read(text, bigint), public.sv_status(text), public.sv_ingest(text, jsonb, integer, text, boolean),
  public.sv_acquire(uuid, integer, integer), public.sv_finish(uuid, text, integer, boolean, boolean), public.sv_due(),
  public.sl_upsert(jsonb), public.sl_delete(text), public.sl_get(text), public.sl_codes(), public.sl_prune(jsonb),
  public.sv_cron(), public.sv_sync_enable(text), public.sv_sync_disable() to service_role;
