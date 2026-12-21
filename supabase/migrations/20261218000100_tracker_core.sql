-- JOUMPA CSS SURVEY DASHBOARD: penyimpanan utama menu Tindak Lanjut (tracker).
--
-- Setiap tab tracker (B2C, B2B, Paket, Unggahan) disimpan baris demi baris dengan nomor baris yang sama dengan
-- Google Sheet, sehingga kode aplikasi dan Sheet cerminan tetap sebaris. Supabase adalah sumber utama; Google
-- Sheet hanya cermin yang diperbarui berkala (lihat migrasi berikutnya).
--
-- Aplikasi tidak pernah membaca tabel ini dari browser: semua akses lewat fungsi tk_* yang hanya boleh dijalankan
-- service_role (kunci server). anon dan authenticated tidak punya hak apa pun; RLS "tolak semua" dipasang sebagai
-- lapisan kedua. Egress dihemat dengan penghitung revisi (`rev`) per tab: pembaca hanya mengunduh baris yang berubah.

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

create table public.sheet_tab (
  tab text primary key check (length(tab) between 1 and 60),
  rev bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table public.sheet_row (
  tab text not null references public.sheet_tab (tab) on delete cascade,
  row_no integer not null check (row_no between 1 and 20000),
  -- sel A, B, C ... (teks, angka, atau boolean; tanggal berupa angka serial seperti di Sheet)
  cells jsonb not null default '[]'::jsonb check (jsonb_typeof(cells) = 'array' and jsonb_array_length(cells) <= 120),
  -- rev tab saat baris ini terakhir berubah
  rev bigint not null,
  -- true = diubah aplikasi dan belum dicerminkan ke Google Sheet
  pending boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (tab, row_no)
);
create index sheet_row_changed on public.sheet_row (tab, rev);
create index sheet_row_pending on public.sheet_row (tab, row_no) where pending;

-- Indeks ekspresi tab B2C dan B2B (ID kolom A, tanggal survei B, bandara C, status H) dan Paket (kode kolom A).
create index sheet_row_b2c_id on public.sheet_row ((cells ->> 0)) where tab = 'B2C';
create index sheet_row_b2c_date on public.sheet_row ((cells ->> 1)) where tab = 'B2C';
create index sheet_row_b2c_station on public.sheet_row ((cells ->> 2)) where tab = 'B2C';
create index sheet_row_b2c_status on public.sheet_row ((cells ->> 7)) where tab = 'B2C';
create index sheet_row_b2b_id on public.sheet_row ((cells ->> 0)) where tab = 'B2B';
create index sheet_row_b2b_date on public.sheet_row ((cells ->> 1)) where tab = 'B2B';
create index sheet_row_b2b_station on public.sheet_row ((cells ->> 2)) where tab = 'B2B';
create index sheet_row_b2b_status on public.sheet_row ((cells ->> 7)) where tab = 'B2B';
create index sheet_row_paket_code on public.sheet_row ((cells ->> 0)) where tab = 'Paket';

-- ── Pembantu ────────────────────────────────────────────────────────────────────────────────────────
-- Buang sel kosong di ujung kanan (perilaku Google Sheets: baris dipangkas).
create function public.tk_trim(p_cells jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare n int := jsonb_array_length(p_cells);
begin
  while n > 0 and (p_cells -> (n - 1)) in ('""'::jsonb, 'null'::jsonb) loop
    n := n - 1;
  end loop;
  if n = jsonb_array_length(p_cells) then return p_cells; end if;
  if n = 0 then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(e order by i), '[]'::jsonb)
          from jsonb_array_elements(p_cells) with ordinality as t(e, i) where i <= n);
end $$;

-- Tempelkan p_vals mulai kolom p_col (1 = A) ke p_cells, mengisi kekosongan dengan "".
create function public.tk_splice(p_cells jsonb, p_col integer, p_vals jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  have int := jsonb_array_length(p_cells);
  put int := jsonb_array_length(p_vals);
  total int := greatest(have, p_col - 1 + put);
begin
  return (
    select coalesce(jsonb_agg(
      case
        when i >= p_col and i < p_col + put then p_vals -> (i - p_col)
        when i <= have then p_cells -> (i - 1)
        else '""'::jsonb
      end order by i), '[]'::jsonb)
    from generate_series(1, total) as i
  );
end $$;

-- ── Baca: hanya unduh yang berubah ──────────────────────────────────────────────────────────────────
-- {"rev": n}                      bila tidak berubah sejak p_since
-- {"rev": n, "delta": [[no, cells]...]}  bila p_since < rev (termasuk baris yang dikosongkan)
-- {"rev": n, "rows": [[no, cells]...]}   salinan penuh (p_since null atau lebih baru dari server)
create function public.tk_read(p_tab text, p_since bigint default null) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_rev bigint;
begin
  select rev into v_rev from public.sheet_tab where tab = p_tab;
  if v_rev is null then return jsonb_build_object('rev', 0, 'rows', '[]'::jsonb); end if;
  if p_since is not null and p_since = v_rev then return jsonb_build_object('rev', v_rev); end if;
  if p_since is not null and p_since < v_rev then
    return jsonb_build_object('rev', v_rev, 'delta', (
      select coalesce(jsonb_agg(jsonb_build_array(row_no, cells) order by row_no), '[]'::jsonb)
      from public.sheet_row where tab = p_tab and rev > p_since));
  end if;
  return jsonb_build_object('rev', v_rev, 'rows', (
    select coalesce(jsonb_agg(jsonb_build_array(row_no, cells) order by row_no), '[]'::jsonb)
    from public.sheet_row where tab = p_tab and cells <> '[]'::jsonb));
end $$;

-- ── Tulis: satu transaksi, satu kenaikan rev per tab, baris ditandai pending ────────────────────────
-- p_ops = [
--   {"op":"set","tab":"..","row":5,"col":1,"rows":[[...],[...]]},
--   {"op":"clear","tab":"..","row_from":5,"row_to":9,"col_from":1,"col_to":6},
--   {"op":"append","tab":"..","rows":[[...]]}
-- ]
-- Mengembalikan {"tab": rev}.
create function public.tk_apply(p_ops jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  op jsonb; v_tab text; v_rev bigint; v_row int; v_cells jsonb; v_vals jsonb; v_last int;
  v_from int; v_to int; r jsonb; i int; revs jsonb := '{}'::jsonb; tabs text[];
begin
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) = 0 then return '{}'::jsonb; end if;
  if jsonb_array_length(p_ops) > 2000 then raise exception 'terlalu banyak operasi' using errcode = '54000'; end if;

  select array_agg(distinct o ->> 'tab' order by o ->> 'tab') into tabs from jsonb_array_elements(p_ops) o;
  if exists (select 1 from unnest(tabs) t where t is null) then raise exception 'operasi tanpa tab' using errcode = '22023'; end if;

  -- Kunci dan naikkan rev tiap tab sesuai urutan nama (tanpa kebuntuan antar transaksi).
  foreach v_tab in array tabs loop
    insert into public.sheet_tab (tab) values (v_tab) on conflict (tab) do nothing;
    update public.sheet_tab set rev = rev + 1, updated_at = now() where tab = v_tab returning rev into v_rev;
    revs := revs || jsonb_build_object(v_tab, v_rev);
  end loop;

  for op in select * from jsonb_array_elements(p_ops) loop
    v_tab := op ->> 'tab';
    v_rev := (revs ->> v_tab)::bigint;

    if op ->> 'op' = 'set' then
      v_row := (op ->> 'row')::int;
      i := 0;
      for r in select * from jsonb_array_elements(op -> 'rows') loop
        v_cells := coalesce((select cells from public.sheet_row where tab = v_tab and row_no = v_row + i), '[]'::jsonb);
        v_cells := public.tk_trim(public.tk_splice(v_cells, (op ->> 'col')::int, r));
        insert into public.sheet_row (tab, row_no, cells, rev, pending) values (v_tab, v_row + i, v_cells, v_rev, true)
          on conflict (tab, row_no) do update set cells = excluded.cells, rev = excluded.rev, pending = true, updated_at = now();
        i := i + 1;
      end loop;

    elsif op ->> 'op' = 'clear' then
      v_from := (op ->> 'col_from')::int;
      for v_row, v_cells in
        select row_no, cells from public.sheet_row
        where tab = v_tab and row_no between (op ->> 'row_from')::int and (op ->> 'row_to')::int and cells <> '[]'::jsonb
      loop
        v_to := least((op ->> 'col_to')::int, jsonb_array_length(v_cells));
        if v_to >= v_from then
          select coalesce(jsonb_agg('""'::jsonb), '[]'::jsonb) into v_vals from generate_series(v_from, v_to);
          v_cells := public.tk_trim(public.tk_splice(v_cells, v_from, v_vals));
          update public.sheet_row set cells = v_cells, rev = v_rev, pending = true, updated_at = now() where tab = v_tab and row_no = v_row;
        end if;
      end loop;

    elsif op ->> 'op' = 'append' then
      select coalesce(max(row_no), 0) into v_last from public.sheet_row where tab = v_tab and cells <> '[]'::jsonb;
      i := 1;
      for r in select * from jsonb_array_elements(op -> 'rows') loop
        insert into public.sheet_row (tab, row_no, cells, rev, pending) values (v_tab, v_last + i, public.tk_trim(r), v_rev, true)
          on conflict (tab, row_no) do update set cells = excluded.cells, rev = excluded.rev, pending = true, updated_at = now();
        i := i + 1;
      end loop;

    else
      raise exception 'operasi tidak dikenal' using errcode = '22023';
    end if;
  end loop;

  return revs;
end $$;

-- Impor awal dari Google Sheet: [{row, cells}], tidak ditandai pending (Sheet sudah sama).
create function public.tk_import(p_tab text, p_rows jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_rev bigint; r jsonb; n int := 0;
begin
  if jsonb_array_length(p_rows) = 0 then return jsonb_build_object('imported', 0); end if;
  if jsonb_array_length(p_rows) > 1000 then raise exception 'terlalu banyak baris' using errcode = '54000'; end if;
  insert into public.sheet_tab (tab) values (p_tab) on conflict (tab) do nothing;
  update public.sheet_tab set rev = rev + 1, updated_at = now() where tab = p_tab returning rev into v_rev;
  for r in select * from jsonb_array_elements(p_rows) loop
    insert into public.sheet_row (tab, row_no, cells, rev, pending)
      values (p_tab, (r ->> 'row')::int, public.tk_trim(r -> 'cells'), v_rev, false)
    on conflict (tab, row_no) do update
      set cells = excluded.cells, rev = excluded.rev, pending = false, updated_at = now();
    n := n + 1;
  end loop;
  return jsonb_build_object('imported', n, 'rev', v_rev);
end $$;

-- Perubahan sejak rev tertentu (cadangan/diagnosis).
create function public.tk_changes(p_tab text, p_since bigint) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'rev', coalesce((select rev from public.sheet_tab where tab = p_tab), 0),
    'rows', coalesce((select jsonb_agg(jsonb_build_array(row_no, cells) order by row_no)
                      from public.sheet_row where tab = p_tab and rev > p_since), '[]'::jsonb));
$$;

-- ── Penguncian ──────────────────────────────────────────────────────────────────────────────────────
alter table public.sheet_tab enable row level security;
alter table public.sheet_row enable row level security;
revoke all on public.sheet_tab, public.sheet_row from public, anon, authenticated;
grant select, insert, update, delete on public.sheet_tab, public.sheet_row to service_role;
create policy "hanya server" on public.sheet_tab as restrictive for all to anon, authenticated using (false) with check (false);
create policy "hanya server" on public.sheet_row as restrictive for all to anon, authenticated using (false) with check (false);

revoke all on function public.tk_trim(jsonb), public.tk_splice(jsonb, integer, jsonb), public.tk_read(text, bigint),
  public.tk_apply(jsonb), public.tk_import(text, jsonb), public.tk_changes(text, bigint) from public, anon, authenticated;
grant execute on function public.tk_trim(jsonb), public.tk_splice(jsonb, integer, jsonb), public.tk_read(text, bigint),
  public.tk_apply(jsonb), public.tk_import(text, jsonb), public.tk_changes(text, bigint) to service_role;
