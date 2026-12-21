-- Evidence Tindak Lanjut disimpan di Supabase Storage (bucket privat) dengan penjaga kuota, supaya tidak melewati batas
-- gratis (1 GB penyimpanan, 5 GB egress per bulan). Berkas sudah dikecilkan di browser sebelum dikirim.
--
-- Prinsip yang sama dengan migrasi sebelumnya: semua tabel/fungsi HANYA bisa dipakai service_role (kunci server).
-- RLS aktif tanpa kebijakan = anon/authenticated tidak bisa membaca atau menulis apa pun.

-- ── Bucket privat: batas ukuran dan jenis berkas ditegakkan juga oleh Storage ─────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'evidence', 'evidence', false, 3145728,
  -- Hanya format modern (sama dengan daftar di aplikasi): tanpa .doc/.xls/.ppt lama, rtf, txt, csv, odt.
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic'
  ]
)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ── Daftar berkas ────────────────────────────────────────────────────────────────────────────────────────
create table public.evidence_file (
  id            uuid primary key default gen_random_uuid(),
  path          text not null unique,
  name          text not null,
  ext           text not null,
  mime          text not null,
  size_bytes    bigint not null check (size_bytes > 0),
  sha256        text not null,
  uploader      text not null default '',
  station       text not null default '',
  item_ref      text not null default '',
  status        text not null default 'uploading' check (status in ('uploading', 'ready')),
  created_at    timestamptz not null default now(),
  -- salinan ke Google Drive (opsional, aktif hanya bila Apps Script dipasang)
  drive_status  text not null default 'off' check (drive_status in ('off', 'pending', 'done', 'failed')),
  drive_url     text,
  drive_tries   integer not null default 0,
  drive_error   text,
  drive_at      timestamptz
);
-- Berkas yang sama persis (isi) di stasiun yang sama hanya disimpan sekali.
create unique index evidence_file_dedupe on public.evidence_file (sha256, station) where status = 'ready';
create index evidence_file_created on public.evidence_file (created_at);
create index evidence_file_drive on public.evidence_file (drive_status) where drive_status in ('pending', 'failed');

-- Hitungan tampilan per hari (WIB): penjaga egress.
create table public.evidence_day (
  day          date primary key,
  serve_bytes  bigint not null default 0,
  serve_count  bigint not null default 0
);

alter table public.evidence_file enable row level security;
alter table public.evidence_day enable row level security;
revoke all on public.evidence_file, public.evidence_day from public, anon, authenticated;

-- ── Fungsi ──────────────────────────────────────────────────────────────────────────────────────────────
-- Pesan tempat sebelum berkas dikirim ke Storage. Satu transaksi: cek duplikat, kuota total, kuota harian, lalu catat.
create function public.ev_reserve(
  p_sha text, p_name text, p_ext text, p_mime text, p_size bigint, p_uploader text, p_station text, p_item text,
  p_max_total bigint, p_max_day_bytes bigint, p_max_day_files integer
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_dup public.evidence_file;
  v_total bigint; v_day_bytes bigint; v_day_files integer; v_id uuid := gen_random_uuid(); v_path text;
  v_day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta';
begin
  if p_size <= 0 then raise exception 'ukuran tidak valid' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('evidence_reserve'));

  select * into v_dup from public.evidence_file where sha256 = p_sha and station = p_station and status = 'ready';
  if found then return jsonb_build_object('dup', true, 'id', v_dup.id, 'path', v_dup.path); end if;

  -- Unggahan setengah jalan yang lewat 15 menit dianggap gagal dan tidak dihitung.
  select coalesce(sum(size_bytes), 0) into v_total from public.evidence_file
   where status = 'ready' or (status = 'uploading' and created_at > now() - interval '15 minutes');
  if v_total + p_size > p_max_total then return jsonb_build_object('error', 'total'); end if;

  select coalesce(sum(size_bytes), 0), count(*) into v_day_bytes, v_day_files from public.evidence_file
   where created_at >= v_day_start and (status = 'ready' or (status = 'uploading' and created_at > now() - interval '15 minutes'));
  if v_day_bytes + p_size > p_max_day_bytes or v_day_files + 1 > p_max_day_files then return jsonb_build_object('error', 'day'); end if;

  v_path := to_char(now() at time zone 'Asia/Jakarta', 'YYYYMM') || '/' || v_id::text || '.' || p_ext;
  insert into public.evidence_file (id, path, name, ext, mime, size_bytes, sha256, uploader, station, item_ref)
  values (v_id, v_path, p_name, p_ext, p_mime, p_size, p_sha, p_uploader, p_station, p_item);
  return jsonb_build_object('dup', false, 'id', v_id, 'path', v_path);
end $$;

-- Berkas sudah ada di Storage. Bila di saat bersamaan berkas identik sudah lebih dulu siap, catatan ini dibuang dan id yang lama dipakai.
create function public.ev_commit(p_id uuid, p_drive text) returns jsonb
language plpgsql set search_path = '' as $$
declare v public.evidence_file; v_other public.evidence_file;
begin
  if p_drive not in ('off', 'pending') then raise exception 'drive status tidak valid' using errcode = '22023'; end if;
  select * into v from public.evidence_file where id = p_id;
  if not found then return jsonb_build_object('ok', false); end if;
  begin
    update public.evidence_file set status = 'ready', drive_status = p_drive where id = p_id and status = 'uploading';
  exception when unique_violation then
    select * into v_other from public.evidence_file where sha256 = v.sha256 and station = v.station and status = 'ready';
    delete from public.evidence_file where id = p_id;
    return jsonb_build_object('ok', true, 'dup', true, 'id', v_other.id, 'path', v_other.path, 'orphan_path', v.path);
  end;
  return jsonb_build_object('ok', true, 'dup', false, 'id', p_id);
end $$;

-- Unggahan gagal: buang catatannya (hanya yang masih "uploading").
create function public.ev_abort(p_id uuid) returns void
language sql set search_path = '' as $$
  delete from public.evidence_file where id = p_id and status = 'uploading';
$$;

-- Unggahan setengah jalan yang tertinggal (untuk dibersihkan bersama objeknya di Storage).
create function public.ev_stale(p_minutes integer) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'path', path)), '[]'::jsonb)
    from public.evidence_file where status = 'uploading' and created_at < now() - make_interval(mins => greatest(p_minutes, 5));
$$;

-- Satu berkas siap tampil. Menaikkan hitungan egress harian; bila melewati batas, berhenti (kembalikan limit=true).
create function public.ev_serve(p_id uuid, p_day_cap bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v public.evidence_file; v_day date := (now() at time zone 'Asia/Jakarta')::date; v_cur bigint;
begin
  select * into v from public.evidence_file where id = p_id and status = 'ready';
  if not found then return jsonb_build_object('found', false); end if;
  insert into public.evidence_day (day) values (v_day) on conflict (day) do nothing;
  select serve_bytes into v_cur from public.evidence_day where day = v_day for update;
  if v_cur + v.size_bytes > p_day_cap then
    return jsonb_build_object('found', true, 'limit', true, 'path', v.path, 'station', v.station, 'name', v.name, 'ext', v.ext,
                              'mime', v.mime, 'drive_url', v.drive_url);
  end if;
  update public.evidence_day set serve_bytes = serve_bytes + v.size_bytes, serve_count = serve_count + 1 where day = v_day;
  return jsonb_build_object('found', true, 'limit', false, 'path', v.path, 'station', v.station, 'name', v.name, 'ext', v.ext,
                            'mime', v.mime, 'drive_url', v.drive_url);
end $$;

create function public.ev_usage() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'files', count(*), 'bytes', coalesce(sum(size_bytes), 0),
    'drive_pending', count(*) filter (where drive_status = 'pending'),
    'drive_done', count(*) filter (where drive_status = 'done'),
    'drive_failed', count(*) filter (where drive_status = 'failed'))
  from public.evidence_file where status = 'ready';
$$;

-- Antrean salinan ke Drive. p_enable = true: berkas yang belum pernah diantre (off) ikut diantre (dipakai saat Drive baru dipasang).
create function public.ev_drive_pending(p_limit integer, p_enable boolean) returns jsonb
language plpgsql set search_path = '' as $$
begin
  if p_enable then
    update public.evidence_file set drive_status = 'pending' where status = 'ready' and drive_status = 'off';
  end if;
  return (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('id', id, 'path', path, 'name', name, 'ext', ext) as x
      from public.evidence_file
     where status = 'ready' and drive_status = 'pending' and drive_tries < 5
     order by created_at limit greatest(p_limit, 1)) q);
end $$;

create function public.ev_drive_done(p_id uuid, p_url text) returns void
language sql set search_path = '' as $$
  update public.evidence_file set drive_status = 'done', drive_url = p_url, drive_at = now(), drive_error = null where id = p_id;
$$;

create function public.ev_drive_fail(p_id uuid, p_error text) returns void
language sql set search_path = '' as $$
  update public.evidence_file
     set drive_tries = drive_tries + 1, drive_error = left(coalesce(p_error, ''), 200),
         drive_status = case when drive_tries + 1 >= 5 then 'failed' else 'pending' end
   where id = p_id;
$$;

revoke all on function public.ev_reserve(text, text, text, text, bigint, text, text, text, bigint, bigint, integer),
  public.ev_commit(uuid, text), public.ev_abort(uuid), public.ev_stale(integer), public.ev_serve(uuid, bigint), public.ev_usage(),
  public.ev_drive_pending(integer, boolean), public.ev_drive_done(uuid, text), public.ev_drive_fail(uuid, text)
  from public, anon, authenticated;
grant execute on function public.ev_reserve(text, text, text, text, bigint, text, text, text, bigint, bigint, integer),
  public.ev_commit(uuid, text), public.ev_abort(uuid), public.ev_stale(integer), public.ev_serve(uuid, bigint), public.ev_usage(),
  public.ev_drive_pending(integer, boolean), public.ev_drive_done(uuid, text), public.ev_drive_fail(uuid, text)
  to service_role;
