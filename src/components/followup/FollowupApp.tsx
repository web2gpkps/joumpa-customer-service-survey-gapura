"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ArrowLeft, ChevronDown, FileDown, FileSpreadsheet, LogOut, RefreshCw, RotateCcw, Search } from "lucide-react";
import { logoutFollowup, syncNow } from "@/app/tindak-lanjut/actions";
import { createCollectiveAction } from "@/app/tindak-lanjut/paket-actions";
import {
  ALL_CATEGORIES,
  categoriesFor,
  classOptions,
  PRIORITIES,
  ROLE_LABEL,
  STATUSES,
  TARGET_DAYS,
  canEdit,
  type FollowupItem,
  type Role,
  type Segment,
  type Status,
} from "@/lib/followup/types";
import type { FollowupView } from "@/lib/followup/view";
import { formatDate, formatDateTime } from "@/lib/format";
import { SEGMENT_IDS, SEGMENT_META } from "@/lib/survey-config";
import { ExportDialog, type ExportFilters } from "./ExportDialog";
import { FollowupDrawer, type Selection } from "./FollowupDrawer";
import { MultiSelect } from "../MultiSelect";
import { PackagesPanel } from "./PackagesPanel";
import { Segmented } from "../ui";
import {
  PRIORITY_TONE,
  STATUS_TONE,
  byNewest,
  byUrgency,
  daysUntil,
  formatIdx,
  isClosed,
  isOverdue,
  todayWib,
} from "./shared";

const POLL_MS = 60_000;
const PAGE = 50;

type Mode = "perlu" | "apresiasi" | "cabang";
type Quick = "terlambat" | "belum" | "dekat";

interface Filters {
  status: string[];
  priority: string[];
  klass: string[];
  category: string[];
  station: string[];
  q: string;
  quick: Quick | null;
}
const EMPTY: Filters = { status: [], priority: [], klass: [], category: [], station: [], q: "", quick: null };
const hasFilters = (f: Filters) => f.q.trim() !== "" || f.quick !== null || [f.status, f.priority, f.klass, f.category, f.station].some((a) => a.length);

export function FollowupApp({ initial, role, station, backHref = "/" }: { initial: FollowupView; role: Role; station?: string; backHref?: string }) {
  const editable = canEdit(role);
  /** Akses cabang: satu cabang saja, tanpa tab Apresiasi, tanpa data responden, tanpa unduhan dokumen per case. */
  const isCabang = role === "cabang";
  const [view, setView] = useState(initial);
  const etag = useRef(`"${initial.version}"`);
  const [segment, setSegment] = useState<Segment>("b2c");
  const [mode, setMode] = useState<Mode>("perlu");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<"urgensi" | "terbaru">("urgensi");
  const [limit, setLimit] = useState(PAGE);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [pkgFocus, setPkgFocus] = useState<{ code?: string; station?: string; category?: string } | null>(null);
  /* Tindak lanjut feedback kolektif: case yang dicentang di daftar (hanya Management/Admin), boleh lintas segmen, wajib satu cabang. */
  const [picked, setPicked] = useState<string[]>([]);
  const [pickWarn, setPickWarn] = useState<{ text: string; n: number } | null>(null);
  const [collecting, startCollect] = useTransition();
  const [savedNote, setSavedNote] = useState<string | null>(null);
  useEffect(() => {
    if (!savedNote) return;
    const t = setTimeout(() => setSavedNote(null), 9000);
    return () => clearTimeout(t);
  }, [savedNote]);
  const [syncing, startSync] = useTransition();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");
  const [today, setToday] = useState(todayWib());

  /* ── polling ringan: 304 bila tidak berubah, berhenti saat tab disembunyikan ── */
  useEffect(() => {
    let timer: number | undefined;
    let delay = POLL_MS;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch("/api/tindak-lanjut/state", { headers: { "If-None-Match": etag.current }, cache: "no-store" });
          if (res.status === 200) {
            const next = (await res.json()) as FollowupView;
            etag.current = res.headers.get("ETag") ?? etag.current;
            setView(next);
          } else if (res.status === 401) {
            window.location.href = "/tindak-lanjut/masuk";
            return;
          }
          delay = POLL_MS;
        } catch {
          delay = Math.min(delay * 2, 5 * 60_000); // gangguan jaringan: jarang-jarangkan
        }
        setToday(todayWib());
      }
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        window.clearTimeout(timer);
        timer = window.setTimeout(tick, 1_500);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const items = useMemo(() => view.items.filter((i) => i.segment === segment), [view.items, segment]);
  const appreciation = useMemo(() => view.appreciation.filter((a) => a.segment === segment), [view.appreciation, segment]);

  const countBy = useMemo(() => {
    const c: Record<Segment, number> = { b2c: 0, b2b: 0 };
    for (const i of view.items) if (!isClosed(i.status)) c[i.segment]++;
    return c;
  }, [view.items]);

  const options = useMemo(
    () => ({
      stations: [...new Set(items.map((i) => i.station))].filter(Boolean).sort(),
    }),
    [items],
  );

  const searchText = useCallback((i: FollowupItem) => `${i.id} ${i.station} ${i.summary} ${i.quote} ${i.pic} ${i.action} ${i.context} ${i.category}`, []);
  /** Filter layar (termasuk segmen yang sedang dibuka) → pilihan awal dialog Export Excel. */
  const screenExport = useMemo<ExportFilters>(
    () => ({ status: filters.status, priority: filters.priority, klass: filters.klass, category: filters.category, station: filters.station, extra: [segment], from: "", to: "", quick: filters.quick ?? "", q: filters.q }),
    [filters, segment],
  );

  const matches = useCallback(
    (i: FollowupItem, skip?: "status") => {
      const f = filters;
      if (skip !== "status" && f.status.length && !f.status.includes(i.status)) return false;
      if (f.priority.length && !f.priority.includes(i.priority)) return false;
      if (f.klass.length && !f.klass.includes(i.klass)) return false;
      if (f.category.length && !f.category.includes(i.category)) return false;
      if (f.station.length && !f.station.includes(i.station)) return false;
      if (f.quick === "terlambat" && !isOverdue(i, today)) return false;
      if (f.quick === "belum" && (isClosed(i.status) || i.action.trim())) return false;
      if (f.quick === "dekat" && (isClosed(i.status) || !i.target || daysUntil(i.target, today) < 0 || daysUntil(i.target, today) > 3)) return false;
      const q = f.q.trim().toLowerCase();
      if (q && !`${i.id} ${i.station} ${i.summary} ${i.quote} ${i.pic} ${i.action} ${i.context} ${i.category}`.toLowerCase().includes(q)) return false;
      return true;
    },
    [filters, today],
  );

  const scoped = useMemo(() => items.filter((i) => matches(i, "status")), [items, matches]);
  const shown = useMemo(() => {
    const list = items.filter((i) => matches(i));
    return list.sort(sort === "urgensi" ? (a, b) => byUrgency(a, b, today) : byNewest);
  }, [items, matches, sort, today]);

  const statusCounts = useMemo(() => {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
    for (const i of scoped) c[i.status]++;
    return c;
  }, [scoped]);
  const quickCounts = useMemo(
    () => ({
      terlambat: items.filter((i) => isOverdue(i, today)).length,
      belum: items.filter((i) => !isClosed(i.status) && !i.action.trim()).length,
      dekat: items.filter((i) => !isClosed(i.status) && i.target && daysUntil(i.target, today) >= 0 && daysUntil(i.target, today) <= 3).length,
    }),
    [items, today],
  );

  /** Export Excel: mengirim ID case yang dipilih di dialog (bawaan: sesuai filter layar); isinya disusun server. */
  const exportExcel = async (ids: string[]) => {
    if (exporting || ids.length === 0) return;
    setExporting(true);
    setExportError(null);
    try {
      const res = await fetch("/api/tindak-lanjut/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) throw new Error(res.status === 401 ? "Sesi berakhir, masuk lagi." : "Gagal membuat berkas Excel.");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Tindak-Lanjut.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setExportOpen(false);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Gagal membuat berkas Excel.");
    } finally {
      setExporting(false);
    }
  };

  const pickSet = useMemo(() => new Set(picked), [picked]);
  /** Case terpilih yang masih ada dan belum selesai (daftar bisa berubah saat polling). */
  const chosen = useMemo(() => view.items.filter((i) => pickSet.has(i.id) && !isClosed(i.status)), [view.items, pickSet]);
  const chosenStation = chosen[0]?.station ?? "";

  useEffect(() => {
    if (!pickWarn) return;
    const t = window.setTimeout(() => setPickWarn(null), 6000);
    return () => window.clearTimeout(t);
  }, [pickWarn]);

  const warn = (text: string) => setPickWarn((w) => ({ text, n: (w?.n ?? 0) + 1 }));
  const togglePick = (i: FollowupItem) => {
    if (pickSet.has(i.id)) {
      setPicked((p) => p.filter((x) => x !== i.id));
      return;
    }
    if (chosen.length > 0 && i.station !== chosenStation) {
      warn(`Pilih cabang yang sama. Paket kolektif hanya untuk satu cabang (yang sedang dipilih: ${chosenStation}).`);
      return;
    }
    setPickWarn(null);
    setPicked((p) => [...p.filter((id) => chosen.some((c) => c.id === id)), i.id]);
  };
  const clearPicked = () => {
    setPicked([]);
    setPickWarn(null);
  };
  const collective = () =>
    startCollect(async () => {
      const res = await createCollectiveAction(chosen.map((i) => i.id));
      if (!res.ok) return warn(res.error);
      await refreshNow();
      clearPicked();
      setMode("cabang");
      setPkgFocus({ code: res.code });
    });

  const setF = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    setFilters((p) => ({ ...p, [k]: v }));
    setLimit(PAGE);
  };

  const applySaved = (saved: FollowupItem) => {
    setView((v) => ({ ...v, items: v.items.map((i) => (i.segment === saved.segment && i.id === saved.id ? { ...saved, history: "" } : i)) }));
    setSelection((s) => (s?.kind === "item" && s.item.id === saved.id && s.item.segment === saved.segment ? { kind: "item", item: saved } : s));
  };

  const refreshNow = async () => {
    const res = await fetch("/api/tindak-lanjut/state", { cache: "no-store" });
    if (res.ok) {
      setView((await res.json()) as FollowupView);
      etag.current = res.headers.get("ETag") ?? etag.current;
    }
  };

  const total = items.length;
  const open = items.filter((i) => !isClosed(i.status)).length;

  return (
    <div className="min-h-dvh">
      <header className="runway border-b border-line md:sticky md:top-0 md:z-30">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-4 pt-5 pb-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-4 sm:gap-5">
            <Image src="/logo-joumpa-header.webp" alt="JOUMPA Airport VIP Service" width={879} height={226} priority className="h-9 w-auto shrink-0 sm:h-11" />
            <div className="h-10 w-px shrink-0 bg-line-strong" aria-hidden />
            <div className="min-w-0">
              <p className="eyebrow">Index CSS JOUMPA · {isCabang && station ? `Cabang ${station}` : ROLE_LABEL[role]}</p>
              <h1 className="text-lg leading-tight font-extrabold tracking-tight text-ink sm:text-2xl">Tindak lanjut feedback</h1>
            </div>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <p className="mr-1 text-right text-xs leading-snug text-muted" aria-live="polite">
              Data Realtime
              <br />
              <span className="font-medium text-ink-2">per {formatDateTime(new Date(view.generatedAt).toISOString())}</span>
              {view.syncError && (
                <>
                  <br />
                  <span className="font-semibold text-crit">Sinkron ke database bermasalah</span>
                </>
              )}
            </p>
            {editable && (
              <button
                onClick={() =>
                  startSync(async () => {
                    const res = await syncNow();
                    setSyncMsg(res.error ? "Gagal menyinkronkan." : res.ran ? (res.added ? `${res.added} item baru ditambahkan.` : "Sudah paling baru.") : "Baru saja disinkronkan.");
                    await refreshNow();
                    window.setTimeout(() => setSyncMsg(""), 4000);
                  })
                }
                disabled={syncing}
                aria-label="Sinkronkan sekarang"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink transition-colors hover:border-ink-2 disabled:opacity-60"
              >
                <RefreshCw aria-hidden className={`size-4 ${syncing ? "animate-spin" : ""}`} />
                <span className="hidden lg:inline">{syncing ? "Menyinkronkan…" : "Sinkronkan"}</span>
              </button>
            )}
            <Link
              href={backHref}
              aria-label={isCabang ? "Kembali ke halaman cabang" : "Kembali ke CSS JOUMPA"}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink transition-colors hover:border-ink-2"
            >
              <ArrowLeft aria-hidden className="size-4" />
              <span className="hidden sm:inline">{isCabang ? "Kembali ke halaman cabang" : "Kembali ke CSS JOUMPA"}</span>
            </Link>
            <form action={logoutFollowup}>
              <button aria-label="Keluar" className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink transition-colors hover:border-ink-2">
                <LogOut aria-hidden className="size-4" />
                <span className="hidden lg:inline">Keluar</span>
              </button>
            </form>
          </div>
        </div>

        <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-8">
          <div role="tablist" aria-label="Segmen survei" className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
            {(["b2c", "b2b"] as Segment[]).map((id) => {
              const active = id === segment;
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSegment(id);
                    setFilters(EMPTY);
                    setLimit(PAGE);
                  }}
                  className={`relative flex min-h-16 items-center gap-3 rounded-t-xl border border-b-0 px-3 py-3 text-left transition-colors sm:min-w-64 sm:px-5 ${
                    active ? "border-line bg-page" : "border-transparent hover:bg-sunken"
                  }`}
                >
                  <span className={`grid h-9 min-w-12 place-items-center rounded-lg px-2 font-mono text-sm font-semibold ${active ? "bg-ink text-white" : "bg-sunken text-ink-2 ring-1 ring-line"}`}>
                    {SEGMENT_META[id].label}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm font-bold ${active ? "text-ink" : "text-ink-2"}`}>{SEGMENT_META[id].audience}</span>
                    <span className="block text-xs text-muted">
                      <span className="num font-semibold text-ink-2">{countBy[id]}</span> belum selesai
                    </span>
                  </span>
                  {active && <span className="absolute inset-x-0 -top-px h-[3px] rounded-t-xl bg-brand" aria-hidden />}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1320px] px-4 pt-6 pb-16 sm:px-6 lg:px-8">
        {/* Status: batang proporsi + penyaring */}
        <section aria-label="Ringkasan status" className="card p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="eyebrow">{SEGMENT_META[segment].audience}</p>
              <p className="mt-0.5 text-sm text-muted">
                <span className="num text-2xl font-extrabold tracking-tight text-ink">{open}</span> dari <span className="num">{total}</span> item belum selesai
              </p>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Penyaring cepat">
              {(
                [
                  ["terlambat", "Terlambat", quickCounts.terlambat],
                  ["belum", "Belum ada tindakan", quickCounts.belum],
                  ["dekat", "Jatuh tempo 3 hari", quickCounts.dekat],
                ] as const
              ).map(([key, label, n]) => (
                <button
                  key={key}
                  aria-pressed={filters.quick === key}
                  onClick={() => setF("quick", filters.quick === key ? null : key)}
                  className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                    filters.quick === key ? "border-brand bg-brand-wash text-ink" : "border-line-strong bg-card text-ink-2 hover:border-ink-2"
                  }`}
                >
                  {label}
                  <span className={`num rounded-md px-1.5 text-xs ${key === "terlambat" && n > 0 ? "bg-crit-wash text-crit" : "bg-sunken text-ink-2"}`}>{n}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex h-2.5 overflow-hidden rounded-full bg-sunken ring-1 ring-line" aria-hidden>
            {STATUSES.map((s) => {
              const n = statusCounts[s];
              const sum = scoped.length || 1;
              return n ? <span key={s} className={`${STATUS_TONE[s].dot} grow-x`} style={{ width: `${(n / sum) * 100}%` }} /> : null;
            })}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
            {STATUSES.map((s) => {
              const on = filters.status.includes(s);
              return (
                <button
                  key={s}
                  aria-pressed={on}
                  onClick={() => setF("status", on ? filters.status.filter((x) => x !== s) : [...filters.status, s])}
                  className={`flex min-h-14 flex-col-reverse items-start justify-end gap-1 rounded-lg border px-3 py-2 text-left transition-colors sm:flex-row sm:items-center sm:justify-start sm:gap-3 ${
                    on ? "border-brand bg-brand-wash" : "border-line bg-card hover:border-line-strong"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5 sm:flex-1">
                    <span className={`size-2.5 shrink-0 rounded-full ${STATUS_TONE[s].dot}`} aria-hidden />
                    <span className="min-w-0 text-sm font-semibold text-ink-2">{s}</span>
                  </span>
                  <span className="num text-xl font-extrabold tracking-tight text-ink">{statusCounts[s]}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Aturan */}
        <details className="card mt-4 px-5 py-3 sm:px-6">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-1 text-sm font-semibold text-ink">
            Aturan klasifikasi dan prioritas otomatis
            <ChevronDown aria-hidden className="size-4 text-muted" />
          </summary>
          <div className="mt-3 grid gap-5 pb-2 text-sm text-ink-2 lg:grid-cols-2">
            <div>
              <p className="font-semibold text-ink">Kategori (dari atas, yang pertama cocok dipakai)</p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-5">
                <li><b>Keluhan &amp; Kendala</b>: ada keluhan di teks (nilai berapa pun), atau menjawab pernah mengalami kendala</li>
                <li><b>Skor Rendah ≤3</b>: ada butir bernilai 3 atau kurang, atau rekomendasi 0 sampai 6, tanpa keluhan</li>
                <li><b>Saran Perbaikan</b>: ada saran, semua butir di atas 3, rekomendasi di atas 6 atau kosong, tanpa keluhan</li>
              </ol>
              <p className="mt-2 text-muted">Selain itu dibaca apresiasi dan masuk tab Apresiasi. Bila salah baca, buka jawabannya lalu jadikan tindak lanjut.</p>
            </div>
            <div>
              <p className="font-semibold text-ink">Skala prioritas dan batas waktu</p>
              <dl className="mt-1.5 space-y-2">
                {(
                  [
                    ["Tinggi", `${TARGET_DAYS.Tinggi} hari`, "Keluhan & Kendala."],
                    ["Sedang", `${TARGET_DAYS.Sedang} hari`, "Skor Rendah ≤3."],
                    ["Rendah", `${TARGET_DAYS.Rendah} hari`, "Saran Perbaikan."],
                  ] as const
                ).map(([p, d, text]) => (
                  <div key={p} className="flex gap-3">
                    <dt className="flex w-24 shrink-0 items-start gap-2 font-semibold text-ink">
                      <span className={`mt-1.5 size-2.5 rounded-full ${PRIORITY_TONE[p].mark}`} aria-hidden />
                      {p}
                    </dt>
                    <dd>
                      <span className="font-semibold text-ink">{d}.</span> {text}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </details>

        {/* Penyaring */}
        <div className="mt-6 flex flex-wrap items-end gap-3">
          <Segmented
            label="Tampilan"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setLimit(PAGE);
            }}
            options={[
              { value: "perlu", label: `Perlu ditindaklanjuti (${total})` },
              ...(isCabang ? [] : [{ value: "apresiasi" as const, label: `Apresiasi (${appreciation.length})` }]),
              { value: "cabang" as const, label: "Tindak Lanjut Per Cabang", tone: "crit" as const },
            ]}
          />
          {mode === "perlu" && (
            <>
              <div className="relative min-w-52 flex-1 basis-56 sm:max-w-80">
                <span className="eyebrow block">Cari</span>
                <Search aria-hidden className="pointer-events-none absolute bottom-3 left-3 size-4 text-muted" />
                <input
                  type="search"
                  value={filters.q}
                  onChange={(e) => setF("q", e.target.value)}
                  placeholder="ID, bandara, PIC, isi feedback"
                  aria-label="Cari item tindak lanjut"
                  className="mt-1 min-h-10 w-full rounded-lg border border-line-strong bg-card pr-3 pl-9 text-sm"
                />
              </div>
              <MultiSelect label="Prioritas" values={filters.priority} onChange={(v) => setF("priority", v)} allLabel="Semua prioritas" options={PRIORITIES.map((p) => ({ value: p, label: p }))} className="flex-1 basis-36 sm:max-w-44" />
              <MultiSelect label="Klasifikasi" values={filters.klass} onChange={(v) => setF("klass", v)} allLabel="Semua klasifikasi" options={classOptions(items).map((p) => ({ value: p, label: p }))} className="flex-1 basis-40 sm:max-w-56" />
              <MultiSelect label="Kategori" values={filters.category} onChange={(v) => setF("category", v)} allLabel="Semua kategori" options={categoriesFor(segment).map((p) => ({ value: p, label: p }))} className="flex-1 basis-40 sm:max-w-60" />
              {!isCabang && <MultiSelect label="Bandara" values={filters.station} onChange={(v) => setF("station", v)} allLabel="Semua bandara" options={options.stations.map((s) => ({ value: s, label: s }))} className="flex-1 basis-36 sm:max-w-44" />}
              <div className="flex min-h-10 items-center gap-3 sm:ml-auto">
                <label className="flex items-center gap-2 text-sm text-muted">
                  Urutkan
                  <select value={sort} onChange={(e) => setSort(e.target.value as "urgensi" | "terbaru")} className="select !min-h-10 !w-auto !py-1.5">
                    <option value="urgensi">Paling mendesak</option>
                    <option value="terbaru">Terbaru</option>
                  </select>
                </label>
                {hasFilters(filters) && (
                  <button onClick={() => { setFilters(EMPTY); setLimit(PAGE); }} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-brand hover:bg-brand-wash">
                    <RotateCcw aria-hidden className="size-3.5" /> Hapus filter
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {view.preview && (
          <p role="status" className="mt-3 rounded-lg border border-crit px-3 py-2 text-sm font-semibold text-crit">
            Mode pratinjau aturan baru. Kategori dan perpindahan dari Apresiasi hanya ditampilkan, tidak ada yang disimpan.
          </p>
        )}
        {view.pending > 0 && (
          <p className="mt-4 rounded-lg bg-warn-wash px-4 py-2.5 text-sm text-warn" role="status">
            {view.pending} jawaban baru sedang diproses ke tracker dan akan muncul dalam beberapa saat.
          </p>
        )}

        {mode === "cabang" ? (
          <PackagesPanel
            items={view.items}
            packages={view.packages}
            editable={editable}
            cabang={isCabang}
            onChanged={refreshNow}
            onOpenItem={(item) => setSelection({ kind: "item", item })}
            focus={pkgFocus}
            onFocusDone={() => setPkgFocus(null)}
          />
        ) : mode === "perlu" ? (
          <section aria-label="Daftar tindak lanjut" className="mt-4">
            {editable && chosen.length > 0 && (
              <div role="status" aria-live="polite" className="kedip-pudar mb-3 rounded-lg border px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-ink">
                    <span className="font-extrabold tracking-tight text-crit">Tindak lanjut feedback kolektif</span>
                    <span className="text-ink-2">
                      {" "}
                      · <span className="num font-bold">{chosen.length}</span> case dipilih · Cabang <span className="font-semibold">{chosenStation}</span>
                    </span>
                  </p>
                  <div className="flex items-center gap-2">
                    <button onClick={clearPicked} disabled={collecting} className="inline-flex min-h-10 items-center rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2 disabled:opacity-50">
                      Batal pilihan
                    </button>
                    <button onClick={collective} disabled={collecting} className="inline-flex min-h-10 items-center rounded-lg bg-crit px-4 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
                      {collecting ? "Membuat paket…" : "Tindak lanjut"}
                    </button>
                  </div>
                </div>
                {pickWarn && (
                  <p key={pickWarn.n} role="alert" className="kedip-peringatan mt-2 rounded-md border px-3 py-2 text-sm font-semibold text-crit">
                    {pickWarn.text}
                  </p>
                )}
              </div>
            )}
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted" aria-live="polite">
                <span className="num font-bold text-ink">{shown.length}</span> dari <span className="num">{total}</span> item
              </p>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => {
                    setExportError(null);
                    setExportOpen(true);
                  }}
                  disabled={view.items.length === 0}
                  title="Pilih data lalu unduh sebagai Excel"
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink transition-colors hover:border-ink-2 disabled:opacity-50"
                >
                  <FileSpreadsheet aria-hidden className="size-4" />
                  Export Excel
                </button>
              </div>
            </div>
            {exportOpen && (
              <ExportDialog
                items={view.items}
                today={today}
                sort={sort}
                initial={screenExport}
                screen={screenExport}
                classes={classOptions(view.items)}
                categories={ALL_CATEGORIES}
                extra={{
                  label: "Segmen",
                  allLabel: "Semua segmen",
                  options: SEGMENT_IDS.map((s) => ({ value: s, label: `${SEGMENT_META[s].label} (${SEGMENT_META[s].audience})` })),
                  get: (i) => i.segment,
                }}
                searchText={searchText}
                busy={exporting}
                error={exportError}
                onExport={exportExcel}
                onClose={() => setExportOpen(false)}
              />
            )}
            {shown.length === 0 ? (
              <div className="card px-6 py-12 text-center">
                <p className="text-base font-bold text-ink">{total === 0 ? "Belum ada item tindak lanjut" : "Tidak ada item yang cocok"}</p>
                <p className="mt-1 text-sm text-muted">
                  {total === 0 ? "Item muncul otomatis setelah ada jawaban survei yang perlu ditindaklanjuti." : "Ubah atau hapus filter untuk melihat item lain."}
                </p>
              </div>
            ) : (
              <ul className="card divide-y divide-line overflow-hidden">
                <li className={`hidden grid-cols-[2rem_1rem_6.5rem_4rem_minmax(0,1fr)_10.5rem_7rem_8.5rem_5.5rem] gap-x-4 bg-sunken py-2 pr-4 text-xs font-semibold text-muted lg:grid ${editable ? "pl-11" : "pl-4"}`} aria-hidden>
                  <span>No.</span>
                  <span />
                  <span>ID</span>
                  <span>Bandara</span>
                  <span>Ringkasan feedback</span>
                  <span>Status</span>
                  <span>PIC</span>
                  <span>Target</span>
                  <span>Unduh</span>
                </li>
                {shown.slice(0, limit).map((i, n) => {
                  const late = isOverdue(i, today);
                  const days = i.target ? daysUntil(i.target, today) : null;
                  return (
                    <li key={`${i.segment}-${i.id}`} className="relative">
                      <button
                        onClick={() => setSelection({ kind: "item", item: i })}
                        className={`grid w-full grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 py-3.5 pr-4 text-left transition-colors hover:bg-sunken lg:grid-cols-[2rem_1rem_6.5rem_4rem_minmax(0,1fr)_10.5rem_7rem_8.5rem_5.5rem] lg:items-start lg:gap-x-4 ${editable ? "pl-11" : "pl-4"}`}
                      >
                        <span className="num hidden text-[13px] font-semibold text-muted lg:block" aria-label={`Nomor ${n + 1}`}>
                          {n + 1}
                        </span>
                        <span className="row-span-6 mt-1 flex flex-col items-center lg:row-span-1" title={`Prioritas ${i.priority}`}>
                          <span className={`h-5 w-1.5 rounded-full ${PRIORITY_TONE[i.priority]?.mark ?? "bg-line-strong"}`} aria-hidden />
                          <span className="sr-only">Prioritas {i.priority}</span>
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-ink">
                          <span className="font-normal text-muted lg:hidden">{n + 1}. </span>
                          {i.id}
                          <span className="block text-xs font-normal text-muted lg:mt-0.5">{formatDate(i.date)}</span>
                        </span>
                        <span className="hidden text-sm font-semibold text-ink lg:block">{i.station}</span>
                        <span className="min-w-0">
                          <span className="line-clamp-2 text-sm leading-snug text-ink">{i.summary || i.quote || "Tanpa ringkasan"}</span>
                          <span className="mt-1 block text-xs text-muted">
                            <span className={`font-semibold ${PRIORITY_TONE[i.priority]?.text ?? ""}`}>{i.priority}</span> · {i.klass} · {i.category}
                            <span className="lg:hidden"> · {i.station}</span>
                          </span>
                        </span>
                        <span className={`flex items-center gap-2 text-sm font-semibold ${STATUS_TONE[i.status].text}`}>
                          <span className={`size-2 shrink-0 rounded-full ${STATUS_TONE[i.status].dot}`} aria-hidden />
                          {i.status}
                        </span>
                        <span className="truncate text-sm text-ink-2" title={i.pic}>
                          <span className="text-muted lg:hidden">PIC </span>
                          {i.pic || "-"}
                        </span>
                        <span className={`text-sm ${late ? "font-semibold text-crit" : "text-ink-2"}`}>
                          <span className="font-normal text-muted lg:hidden">Target </span>
                          {i.target ? formatDate(i.target) : "-"}
                          {!isClosed(i.status) && days !== null && (
                            <span className="block text-xs">{late ? `Terlambat ${-days} hari` : days <= 3 ? (days === 0 ? "Hari ini" : `${days} hari lagi`) : ""}</span>
                          )}
                        </span>
                      </button>
                      {editable && (
                        <label
                          className={`absolute top-2.5 left-2 z-10 grid size-9 place-items-center rounded-md ${isClosed(i.status) ? "cursor-not-allowed" : "cursor-pointer hover:bg-crit-wash"}`}
                          title={isClosed(i.status) ? "Case sudah selesai, tidak bisa masuk paket" : "Centang untuk tindak lanjut feedback kolektif"}
                        >
                          <input
                            type="checkbox"
                            checked={pickSet.has(i.id)}
                            disabled={isClosed(i.status)}
                            onChange={() => togglePick(i)}
                            aria-label={`Pilih ${i.id} untuk tindak lanjut kolektif`}
                            className="size-4 accent-[var(--color-crit-mark)] disabled:opacity-40"
                          />
                        </label>
                      )}
                      {!isCabang && <span className="mt-2 flex gap-2 px-4 pb-3 lg:absolute lg:right-4 lg:top-3 lg:mt-0 lg:p-0">
                        {(["pdf", "word"] as const).map((k) => (
                          <a
                            key={k}
                            href={`/api/tindak-lanjut/case/${i.id}/${k}`}
                            title={k === "pdf" ? "Unduh laporan PDF case ini" : "Unduh form tindak lanjut Word case ini"}
                            aria-label={`Unduh ${k === "pdf" ? "PDF" : "Word"} ${i.id}`}
                            className="inline-flex min-h-8 items-center gap-1 rounded-md border border-line-strong bg-card px-2 text-[11px] font-semibold text-ink hover:border-ink-2"
                          >
                            <FileDown aria-hidden className="size-3" /> {k === "pdf" ? "PDF" : "Word"}
                          </a>
                        ))}
                      </span>}
                    </li>
                  );
                })}
              </ul>
            )}
            {shown.length > limit && (
              <div className="mt-4 text-center">
                <button onClick={() => setLimit((l) => l + PAGE)} className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-card px-5 text-sm font-semibold text-ink hover:border-ink-2">
                  Tampilkan {Math.min(PAGE, shown.length - limit)} lagi
                </button>
              </div>
            )}
          </section>
        ) : (
          <section aria-label="Daftar apresiasi" className="mt-4">
            <p className="mb-2 max-w-3xl text-sm text-muted">
              Jawaban tanpa keluhan, tanpa butir bernilai 3 atau kurang, tanpa rekomendasi 0 sampai 6, dan tanpa saran. Jawaban lama bertanda usulan kategori akan dipindah ke tracker saat migrasi data lama dijalankan. Bila ada yang perlu ditindaklanjuti, klik jawabannya lalu jadikan tindak lanjut.
            </p>
            {appreciation.length === 0 ? (
              <div className="card px-6 py-12 text-center">
                <p className="text-base font-bold text-ink">Tidak ada apresiasi yang menunggu</p>
              </div>
            ) : (
              <ul className="card divide-y divide-line overflow-hidden">
                {appreciation.slice(0, limit).map((a) => (
                  <li key={`${a.segment}-${a.responseId}`}>
                    <button onClick={() => setSelection({ kind: "apresiasi", item: a })} className="grid w-full grid-cols-[5.5rem_3.5rem_minmax(0,1fr)_6rem] items-center gap-x-4 px-4 py-3 text-left hover:bg-sunken">
                      <span className="text-xs text-muted">{formatDate(a.date)}</span>
                      <span className="text-sm font-semibold text-ink">{a.station}</span>
                      <span className="truncate text-sm text-ink-2">
                        {a.suggested && <b className="font-semibold text-ink">Usulan {a.suggested}: </b>}
                        {a.summary || "Tanpa komentar tertulis"}
                      </span>
                      <span className="num text-right text-xs text-muted">
                        {formatIdx(a.index)} · {a.nps ?? "-"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {appreciation.length > limit && (
              <div className="mt-4 text-center">
                <button onClick={() => setLimit((l) => l + PAGE)} className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-card px-5 text-sm font-semibold text-ink hover:border-ink-2">
                  Tampilkan {Math.min(PAGE, appreciation.length - limit)} lagi
                </button>
              </div>
            )}
          </section>
        )}

        {syncMsg && (
          <p role="status" className="fixed bottom-5 left-1/2 z-40 -translate-x-1/2 rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-white shadow-lg">
            {syncMsg}
          </p>
        )}
      </main>

      <footer className="border-t border-line bg-card">
        <div className="mx-auto flex max-w-[1320px] flex-wrap justify-between gap-2 px-4 py-5 text-xs text-muted sm:px-6 lg:px-8">
          <span>PT Gapura Angkasa · Tindak lanjut feedback JOUMPA</span>
          <span>Tersimpan di Realtime Database Tracking Follow Up Index CSS JOUMPA</span>
        </div>
      </footer>

      {savedNote && (
        <div role="status" className="fixed inset-x-0 top-4 z-[60] mx-auto flex w-[min(92vw,34rem)] items-start gap-3 rounded-xl border border-good/30 bg-good-wash px-4 py-3 text-sm font-semibold text-good shadow-lg">
          <span className="min-w-0 flex-1">{savedNote}</span>
          <button onClick={() => setSavedNote(null)} aria-label="Tutup keterangan" className="shrink-0 rounded-md px-1.5 text-base leading-none hover:bg-white/60">
            ×
          </button>
        </div>
      )}

      {selection && (
        <FollowupDrawer
          key={selection.kind === "item" ? `${selection.item.segment}-${selection.item.id}` : `a-${selection.item.responseId}`}
          selection={selection}
          role={role}
          onClose={() => setSelection(null)}
          onSaved={applySaved}
          onResult={setSavedNote}
          packages={view.packages}
          onGoPackage={(focus) => {
            setSelection(null);
            setMode("cabang");
            setPkgFocus(focus);
          }}
          onPromoted={() => {
            setSelection(null);
            setMode("perlu");
            void refreshNow();
          }}
        />
      )}
    </div>
  );
}
