"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { FileDown, PackagePlus } from "lucide-react";
import { createPackagesAction } from "@/app/tindak-lanjut/paket-actions";
import { groupOpen, type PackageSummary } from "@/lib/followup/package-core";
import { ALL_CATEGORIES, CLASSES, type FollowupItem } from "@/lib/followup/types";
import { formatDate } from "@/lib/format";
import { MultiSelect } from "../MultiSelect";
import { PackageDrawer } from "./PackageDrawer";
import { ProgressStrip, packageState } from "./PackageParts";
import { isClosed, todayWib } from "./shared";

export function PackagesPanel({
  items,
  packages,
  editable,
  cabang = false,
  onChanged,
  onOpenItem,
  focus,
  onFocusDone,
}: {
  focus?: { code?: string; station?: string; category?: string; klass?: string; date?: string } | null;
  onFocusDone?: () => void;
  items: FollowupItem[];
  packages: PackageSummary[];
  editable: boolean;
  /** Akses cabang: melihat paket dan mengirim remarks + evidence, tanpa membuat/menghapus/membatalkan. */
  cabang?: boolean;
  onChanged: () => Promise<void> | void;
  onOpenItem: (item: FollowupItem) => void;
}) {
  const open = useMemo(() => items.filter((i) => !isClosed(i.status)), [items]);
  const bounds = useMemo(() => {
    const dates = open.map((i) => i.date).filter(Boolean).sort();
    return { min: dates[0] ?? "", max: dates[dates.length - 1] ?? "" };
  }, [open]);
  const stations = useMemo(() => [...new Set(open.map((i) => i.station))].filter(Boolean).sort(), [open]);

  const [selStations, setSelStations] = useState<string[]>([]);
  const [selCategories, setSelCategories] = useState<string[]>([]);
  const [selKlasses, setSelKlasses] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [creating, startCreate] = useTransition();
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [showGroups, setShowGroups] = useState(false);
  /** Filter daftar "Paket yang sudah dibuat" per cabang (kosong = semua cabang). */
  const [listStations, setListStations] = useState<string[]>([]);
  const packageStations = useMemo(() => [...new Set(packages.map((p) => p.station))].filter(Boolean).sort(), [packages]);
  const shownPackages = useMemo(() => (listStations.length ? packages.filter((p) => listStations.includes(p.station)) : packages), [packages, listStations]);

  useEffect(() => {
    if (!focus) return;
    if (focus.code) setOpenCode(focus.code);
    else if (focus.station) {
      setSelStations([focus.station]);
      setSelCategories(focus.category ? [focus.category] : []);
      setSelKlasses([]);
      setFrom("");
      setTo("");
    }
    onFocusDone?.();
  }, [focus, onFocusDone]);

  /* Periode bawaan berakhir hari ini (WIB), walau case terakhir bertanggal sebelumnya. */
  const today = todayWib();
  const lastDate = bounds.max > today ? bounds.max : today;
  const range = { from: from || bounds.min, to: to || lastDate };
  const groups = useMemo(
    () => groupOpen(items, { stations: selStations, categories: selCategories, klasses: selKlasses, from: range.from, to: range.to }),
    [items, selStations, selCategories, selKlasses, range.from, range.to],
  );
  /* Angka "perlu ditindaklanjuti": ikut cabang (kosong = semua), kategori, klasifikasi, dan periode. */
  const need = useMemo(() => {
    const inPackage = new Set(packages.flatMap((p) => p.ids));
    let all = 0;
    let fresh = 0;
    for (const i of open) {
      if (selStations.length && !selStations.includes(i.station)) continue;
      if (selCategories.length && !selCategories.includes(i.category)) continue;
      if (selKlasses.length && !selKlasses.includes(i.klass)) continue;
      if (i.date < range.from || i.date > range.to) continue;
      all += 1;
      if (!inPackage.has(i.id)) fresh += 1;
    }
    return { all, fresh };
  }, [open, packages, selStations, selCategories, selKlasses, range.from, range.to]);
  const total = groups.reduce((n, g) => n + g.count, 0);
  const high = groups.reduce((n, g) => n + g.high, 0);
  const ready = selStations.length > 0 && groups.length > 0;

  const create = () =>
    startCreate(async () => {
      setNote(null);
      const res = await createPackagesAction({ stations: selStations, categories: selCategories, klasses: selKlasses, from: range.from, to: range.to });
      if (!res.ok) {
        setNote({ tone: "err", text: res.error });
        return;
      }
      const parts = [`${res.created.length} paket dibuat`];
      if (res.skipped.length) parts.push(`${res.skipped.length} dilewati karena sudah ada`);
      setNote({ tone: "ok", text: `${parts.join(", ")}. Unduh dokumen dari daftar di bawah, lalu kirim ke cabang.` });
      await onChanged();
    });

  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => setResult(null), 9000);
    return () => clearTimeout(t);
  }, [result]);

  const active = packages.find((p) => p.code === openCode) ?? null;

  return (
    <section aria-label="Paket laporan per cabang" className="mt-4">
      {!cabang && (
      <div className="card p-5 sm:p-6">
        <h2 className="text-base font-extrabold tracking-tight text-ink">Buat paket laporan untuk cabang</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Satu paket berisi semua case yang belum selesai untuk satu cabang dan satu periode survei. Semua kategori menghasilkan satu paket per cabang; bila kategori tertentu dipilih, satu paket per kategori. Case B2C dan B2B digabung dalam satu paket tetapi daftarnya dipisah. Tiap paket menghasilkan PDF, Word, dan Excel yang dikirim ke cabang.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <MultiSelect label="Cabang" values={selStations} onChange={setSelStations} allLabel="Pilih cabang" options={stations.map((s) => ({ value: s, label: s }))} className="flex-1 basis-40 sm:max-w-52" />
          <MultiSelect label="Kategori" values={selCategories} onChange={setSelCategories} allLabel="Semua kategori" options={ALL_CATEGORIES.map((c) => ({ value: c, label: c }))} className="flex-1 basis-52 sm:max-w-72" />
          <MultiSelect label="Klasifikasi" values={selKlasses} onChange={setSelKlasses} allLabel="Semua klasifikasi" options={CLASSES.map((c) => ({ value: c, label: c }))} className="flex-1 basis-52 sm:max-w-64" />
          <label className="block">
            <span className="eyebrow block">Survei dari</span>
            <input type="date" value={range.from} min={bounds.min} max={range.to} onChange={(e) => setFrom(e.target.value)} className="mt-1 min-h-10 rounded-lg border border-line-strong bg-card px-3 text-sm" />
          </label>
          <label className="block">
            <span className="eyebrow block">Sampai</span>
            <input type="date" value={range.to} min={range.from || bounds.min} max={lastDate} onChange={(e) => setTo(e.target.value)} className="mt-1 min-h-10 rounded-lg border border-line-strong bg-card px-3 text-sm" />
          </label>
          <button
            onClick={create}
            disabled={!editable || !ready || creating}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-deep disabled:cursor-not-allowed disabled:opacity-50 sm:ml-auto"
          >
            <PackagePlus aria-hidden className="size-4" />
            {creating ? "Membuat paket…" : ready ? `Buat ${groups.length} paket` : "Buat paket"}
          </button>
        </div>

        <p className="mt-4 rounded-lg bg-sunken px-4 py-3 text-sm text-ink-2" aria-live="polite">
          <span className="num text-2xl font-extrabold tracking-tight text-ink">{need.all}</span> case perlu ditindaklanjuti
          <span className="text-muted"> ({selStations.length === 0 ? "semua cabang" : selStations.length === 1 ? `cabang ${selStations[0]}` : `${selStations.length} cabang`})</span>
          , <span className="num font-bold text-ink">{need.fresh}</span> di antaranya belum masuk paket.
        </p>
        <p className="mt-3 text-sm text-ink-2" aria-live="polite">
          {selStations.length === 0 ? (
            <span className="text-muted">Pilih cabang untuk melihat paket yang akan dibuat. Kategori dan klasifikasi kosong berarti semua, dalam satu paket per cabang.</span>
          ) : groups.length === 0 ? (
            <span className="text-muted">Tidak ada case yang belum selesai pada pilihan ini.</span>
          ) : (
            <>
              <span className="num font-bold text-ink">{groups.length}</span> paket, <span className="num font-bold text-ink">{total}</span> case ({high} prioritas tinggi).{" "}
              <button onClick={() => setShowGroups((v) => !v)} className="font-semibold text-brand underline-offset-2 hover:underline">
                {showGroups ? "Sembunyikan rincian" : "Lihat rincian"}
              </button>
            </>
          )}
        </p>
        {showGroups && groups.length > 0 && (
          <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm text-ink-2 sm:grid-cols-2 lg:grid-cols-3">
            {groups.map((g) => (
              <li key={`${g.station}${g.category}`} className="flex justify-between gap-3 border-b border-line py-1">
                <span className="truncate">
                  <span className="font-semibold text-ink">{g.station}</span> · {g.category}
                </span>
                <span className="num shrink-0">{g.count}</span>
              </li>
            ))}
          </ul>
        )}
        {note && (
          <p role="status" className={`mt-3 rounded-lg px-4 py-2.5 text-sm ${note.tone === "ok" ? "bg-good-wash text-good" : "bg-crit-wash text-crit"}`}>
            {note.text}
          </p>
        )}
      </div>
      )}

      <div className={cabang ? "" : "mt-6"}>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-base font-extrabold tracking-tight text-ink">
            Paket yang sudah dibuat{" "}
            <span className="num text-sm font-semibold text-muted">({listStations.length ? `${shownPackages.length} dari ${packages.length}` : packages.length})</span>
          </h2>
          {packages.length > 0 && (
            <div className="flex items-end gap-2">
              <MultiSelect label="Cabang" values={listStations} onChange={setListStations} allLabel="Semua cabang" options={packageStations.map((s) => ({ value: s, label: s }))} className="w-44" />
              {listStations.length > 0 && (
                <button onClick={() => setListStations([])} className="min-h-10 px-2 text-sm font-semibold text-brand underline-offset-2 hover:underline">
                  Hapus filter
                </button>
              )}
            </div>
          )}
        </div>
        {packages.length === 0 ? (
          <div className="card px-6 py-12 text-center">
            <p className="text-base font-bold text-ink">Belum ada paket</p>
            <p className="mt-1 text-sm text-muted">Pilih cabang, kategori, dan periode di atas, lalu buat paket pertama.</p>
          </div>
        ) : shownPackages.length === 0 ? (
          <div className="card px-6 py-10 text-center">
            <p className="text-base font-bold text-ink">Tidak ada paket untuk cabang ini</p>
            <button onClick={() => setListStations([])} className="mt-2 text-sm font-semibold text-brand underline-offset-2 hover:underline">
              Hapus filter
            </button>
          </div>
        ) : (
          <ul className="card divide-y divide-line overflow-hidden">
            <li className="hidden grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.1fr)_minmax(10rem,1.3fr)_13rem_5.5rem] gap-x-4 bg-sunken px-4 py-2 text-xs font-semibold text-muted lg:grid" aria-hidden>
              <span>Cabang</span>
              <span>Kategori dan periode</span>
              <span>Kemajuan</span>
              <span>Status paket</span>
              <span>Unduh</span>
              <span />
            </li>
            {shownPackages.map((p) => {
              const st = packageState(p);
              return (
                <li key={p.code} className="grid grid-cols-1 gap-x-4 gap-y-2 px-4 py-3.5 lg:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.1fr)_minmax(10rem,1.3fr)_13rem_5.5rem] lg:items-center">
                  <span className="text-lg font-extrabold tracking-tight text-ink">{p.station}</span>
                  <span className="min-w-0 text-sm">
                    <span className="block font-semibold leading-snug text-ink">{p.category}</span>
                    <span className="block text-xs text-muted">
                      Survei {formatDate(p.from)} sampai {formatDate(p.to)} · <span className="font-mono">{p.code}</span>
                    </span>
                  </span>
                  <span className="min-w-0">
                    <ProgressStrip marks={p.marks} />
                    <span className="num mt-1 block text-xs text-muted">
                      <span className="font-semibold text-ink-2">{p.closed}</span> dari {p.total} selesai
                      <span className="block">B2C {p.ids.filter((id) => id.startsWith("B2C-")).length} · B2B {p.ids.filter((id) => id.startsWith("B2B-")).length}</span>
                    </span>
                  </span>
                  <span className="text-sm">
                    <span className={`block font-semibold ${st.cls}`}>{st.label}</span>
                    <span className="block text-xs text-muted">
                      Dibuat {formatDate(p.createdAt.slice(0, 10))}
                      {p.overdue > 0 && <span className="font-semibold text-crit"> · {p.overdue} lewat batas</span>}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <a href={`/api/tindak-lanjut/paket/${p.code}/pdf`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-card px-2.5 text-xs font-semibold text-ink hover:border-ink-2" title="Laporan final (berisi status dan tindakan terakhir)" aria-label={`Unduh laporan PDF paket ${p.station} ${p.category}`}>
                      <FileDown aria-hidden className="size-3.5" /> PDF
                    </a>
                    <a href={`/api/tindak-lanjut/paket/${p.code}/word`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-card px-2.5 text-xs font-semibold text-ink hover:border-ink-2" title="Form balasan untuk cabang" aria-label={`Unduh form Word paket ${p.station} ${p.category}`}>
                      <FileDown aria-hidden className="size-3.5" /> Word
                    </a>
                    <a href={`/api/tindak-lanjut/paket/${p.code}/excel`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-card px-2.5 text-xs font-semibold text-ink hover:border-ink-2" aria-label={`Unduh Excel paket ${p.station} ${p.category}`}>
                      <FileDown aria-hidden className="size-3.5" /> Excel
                    </a>
                  </span>
                  <button onClick={() => setOpenCode(p.code)} className="inline-flex min-h-9 items-center justify-center rounded-lg bg-ink px-3 text-xs font-semibold text-white hover:bg-ink-2">
                    {editable || cabang ? "Kelola" : "Lihat"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {result && (
        <div role="status" className="fixed inset-x-0 top-4 z-[60] mx-auto flex w-[min(92vw,34rem)] items-start gap-3 rounded-xl border border-good/30 bg-good-wash px-4 py-3 text-sm font-semibold text-good shadow-lg">
          <span className="min-w-0 flex-1">{result}</span>
          <button onClick={() => setResult(null)} aria-label="Tutup keterangan" className="shrink-0 rounded-md px-1.5 text-base leading-none hover:bg-white/60">
            ×
          </button>
        </div>
      )}

      {active && (
        <PackageDrawer
          key={active.code}
          pkg={active}
          items={items}
          editable={editable}
          cabang={cabang}
          onClose={() => setOpenCode(null)}
          onChanged={onChanged}
          onResult={setResult}
          onOpenItem={onOpenItem}
        />
      )}
    </section>
  );
}
