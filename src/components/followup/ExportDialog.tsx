"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, LoaderCircle, RotateCcw, X } from "lucide-react";
import { PRIORITIES, STATUSES, type FollowupItem } from "@/lib/followup/types";
import { MultiSelect, type MultiOption } from "../MultiSelect";
import { byNewest, byUrgency, daysUntil, isClosed, isOverdue } from "./shared";

export type ExportQuick = "" | "terlambat" | "belum" | "dekat";

export interface ExportFilters {
  status: string[];
  priority: string[];
  klass: string[];
  category: string[];
  station: string[];
  /** Filter tambahan khusus proyek (Airline: maskapai, Joumpa: segmen). */
  extra: string[];
  /** Rentang tanggal survei, YYYY-MM-DD; kosong = tanpa batas. */
  from: string;
  to: string;
  quick: ExportQuick;
  q: string;
}

export const EMPTY_EXPORT: ExportFilters = { status: [], priority: [], klass: [], category: [], station: [], extra: [], from: "", to: "", quick: "", q: "" };

export interface ExtraFilter {
  label: string;
  allLabel: string;
  options: MultiOption[];
  get: (i: FollowupItem) => string;
}

const QUICK_LABEL: Record<ExportQuick, string> = {
  "": "Semua kondisi",
  terlambat: "Terlambat (lewat target, belum selesai)",
  belum: "Belum ada tindakan",
  dekat: "Jatuh tempo 3 hari lagi",
};

/**
 * Dialog pilihan data sebelum mengunduh Excel. Pilihan awal = filter yang sedang aktif di layar; pengguna bebas
 * mengubahnya. Pilihan kosong berarti "semua". Penyaringan dilakukan di browser, server hanya menerima daftar ID.
 */
export function ExportDialog({
  items,
  today,
  sort,
  initial,
  screen,
  classes,
  categories,
  extra,
  searchText,
  busy,
  error,
  onExport,
  onClose,
}: {
  items: FollowupItem[];
  today: string;
  sort: "urgensi" | "terbaru";
  /** Pilihan awal dialog. */
  initial: ExportFilters;
  /** Filter yang aktif di layar (untuk tombol "Samakan dengan layar"). */
  screen: ExportFilters;
  classes: readonly string[];
  categories: readonly string[];
  extra?: ExtraFilter;
  searchText: (i: FollowupItem) => string;
  busy: boolean;
  error: string | null;
  onExport: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [f, setF] = useState<ExportFilters>(initial);
  const set = <K extends keyof ExportFilters>(k: K, v: ExportFilters[K]) => setF((p) => ({ ...p, [k]: v }));
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const stations = useMemo(() => [...new Set(items.map((i) => i.station))].filter(Boolean).sort(), [items]);

  const chosen = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    const list = items.filter((i) => {
      if (f.status.length && !f.status.includes(i.status)) return false;
      if (f.priority.length && !f.priority.includes(i.priority)) return false;
      if (f.klass.length && !f.klass.includes(i.klass)) return false;
      if (f.category.length && !f.category.includes(i.category)) return false;
      if (f.station.length && !f.station.includes(i.station)) return false;
      if (extra && f.extra.length && !f.extra.includes(extra.get(i))) return false;
      if (f.from && i.date < f.from) return false;
      if (f.to && i.date > f.to) return false;
      if (f.quick === "terlambat" && !isOverdue(i, today)) return false;
      if (f.quick === "belum" && (isClosed(i.status) || i.action.trim())) return false;
      if (f.quick === "dekat" && (isClosed(i.status) || !i.target || daysUntil(i.target, today) < 0 || daysUntil(i.target, today) > 3)) return false;
      if (q && !searchText(i).toLowerCase().includes(q)) return false;
      return true;
    });
    return list.sort(sort === "urgensi" ? (a, b) => byUrgency(a, b, today) : byNewest);
  }, [items, f, extra, today, sort, searchText]);

  const badRange = f.from !== "" && f.to !== "" && f.from > f.to;
  const empty = JSON.stringify(f) === JSON.stringify(EMPTY_EXPORT);
  const same = JSON.stringify(f) === JSON.stringify(screen);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4" role="dialog" aria-modal="true" aria-label="Export Excel">
      <button aria-label="Tutup" onClick={() => !busy && onClose()} className="absolute inset-0 bg-ink/40" tabIndex={-1} />
      <div className="card relative max-h-[92dvh] w-full max-w-2xl overflow-y-auto p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Export data</p>
            <h2 className="mt-1 text-lg font-extrabold tracking-tight text-ink">Pilih data untuk Excel</h2>
            <p className="mt-1 text-sm text-muted">Pilihan awal mengikuti filter di layar. Pilihan yang dikosongkan berarti semua.</p>
          </div>
          <button ref={closeRef} onClick={onClose} disabled={busy} aria-label="Tutup" className="grid size-10 shrink-0 place-items-center rounded-lg border border-line-strong bg-card text-ink-2 hover:border-ink-2 disabled:opacity-50">
            <X aria-hidden className="size-4" />
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <MultiSelect label="Status" values={f.status} onChange={(v) => set("status", v)} allLabel="Semua status" options={STATUSES.map((s) => ({ value: s, label: s }))} />
          <MultiSelect label="Prioritas" values={f.priority} onChange={(v) => set("priority", v)} allLabel="Semua prioritas" options={PRIORITIES.map((s) => ({ value: s, label: s }))} />
          <MultiSelect label="Klasifikasi" values={f.klass} onChange={(v) => set("klass", v)} allLabel="Semua klasifikasi" options={classes.map((s) => ({ value: s, label: s }))} />
          <MultiSelect label="Kategori" values={f.category} onChange={(v) => set("category", v)} allLabel="Semua kategori" options={categories.map((s) => ({ value: s, label: s }))} />
          <MultiSelect label="Bandara" values={f.station} onChange={(v) => set("station", v)} allLabel="Semua bandara" options={stations.map((s) => ({ value: s, label: s }))} />
          {extra && <MultiSelect label={extra.label} values={f.extra} onChange={(v) => set("extra", v)} allLabel={extra.allLabel} options={extra.options} />}

          <label className="block">
            <span className="eyebrow block">Tanggal survei dari</span>
            <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set("from", e.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-line-strong bg-card px-3 text-sm" />
          </label>
          <label className="block">
            <span className="eyebrow block">Tanggal survei sampai</span>
            <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set("to", e.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-line-strong bg-card px-3 text-sm" />
          </label>

          <label className="block">
            <span className="eyebrow block">Kondisi</span>
            <select value={f.quick} onChange={(e) => set("quick", e.target.value as ExportQuick)} className="select mt-1 w-full">
              {(Object.keys(QUICK_LABEL) as ExportQuick[]).map((k) => (
                <option key={k || "semua"} value={k}>
                  {QUICK_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="eyebrow block">Cari kata</span>
            <input type="search" value={f.q} onChange={(e) => set("q", e.target.value)} placeholder="ID, PIC, isi feedback" className="mt-1 min-h-10 w-full rounded-lg border border-line-strong bg-card px-3 text-sm" />
          </label>
        </div>

        {badRange && (
          <p role="alert" className="mt-3 text-sm font-semibold text-crit">
            Tanggal &quot;dari&quot; tidak boleh lebih besar dari &quot;sampai&quot;.
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button onClick={() => setF(screen)} disabled={same} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-brand hover:bg-brand-wash disabled:opacity-40">
            <RotateCcw aria-hidden className="size-3.5" /> Samakan dengan layar
          </button>
          <button onClick={() => setF(EMPTY_EXPORT)} disabled={empty} className="inline-flex min-h-9 items-center rounded-lg px-2.5 text-sm font-semibold text-ink-2 hover:bg-sunken disabled:opacity-40">
            Pilih semua data
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-sm text-muted" aria-live="polite">
            <span className="num text-xl font-extrabold text-ink">{chosen.length}</span> dari <span className="num">{items.length}</span> case akan diekspor
          </p>
          <div className="flex items-center gap-2">
            {error && (
              <span role="alert" className="text-sm font-semibold text-crit">
                {error}
              </span>
            )}
            <button onClick={onClose} disabled={busy} className="inline-flex min-h-10 items-center rounded-lg border border-line-strong bg-card px-4 text-sm font-semibold text-ink hover:border-ink-2 disabled:opacity-50">
              Batal
            </button>
            <button
              onClick={() => onExport(chosen.map((i) => i.id))}
              disabled={busy || chosen.length === 0 || badRange}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-deep disabled:opacity-50"
            >
              {busy ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : <FileSpreadsheet aria-hidden className="size-4" />}
              {busy ? "Menyiapkan…" : "Unduh Excel"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
