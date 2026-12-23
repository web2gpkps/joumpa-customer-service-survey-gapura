/**
 * Penyalinan data survei Google Sheet -> Supabase (satu arah). Tidak pernah menulis ke Google.
 *
 * Meniru pola Timesheet OCS / IAP Monitoring supaya tidak kena batas Google, Supabase, maupun Vercel:
 * - Dijadwalkan pg_cron + pg_net tiap 2 menit (lihat sv_cron). Satu putaran ringan ("tick") hanya membaca JUDUL dan EKOR tab
 *   (±60 baris terakhir sampai baris baru), jadi 1 permintaan baca kecil ke Google. Salinan penuh ("full") tiap ±1 jam
 *   menangkap suntingan baris lama dan baris yang dihapus. Kuota baca Google 60/menit; kita memakai < 2/menit.
 * - Kunci (lease), jeda minimum, backoff (1 sampai 30 menit, hormati Retry-After), dan jatah harian ada di Supabase
 *   (sv_acquire/sv_finish), sehingga banyak pemanggil bersamaan tidak melipatgandakan panggilan ke Google.
 * - Hanya baris yang benar-benar berubah yang ditulis dan menaikkan rev (dibandingkan lewat hash di sv_ingest).
 * - Pengaman: judul kosong atau tab menyusut lebih dari 10% ditolak (tidak menghapus apa pun) kecuali diminta eksplisit.
 *   Bila Sheet gagal dibaca, salinan terakhir tetap dilayani.
 */
import { previewOn } from "./preview";
import { createHash, randomUUID } from "node:crypto";
import { getSheetsAccess } from "./sheets";
import { SEGMENT_IDS, SEGMENT_META } from "./survey-config";
import { reconcileShareBackup } from "./share-store";
import { rpc } from "./followup/supabase-transport";
import { surveyDbEnabled } from "./survey-db";

type Row = string[];

const TAIL_ROWS = 60;
const CHUNK = 500;
const FULL_EVERY_MS = 55 * 60_000;
const SHARE_EVERY_MS = 55 * 60_000;
const SHRINK_LIMIT = 0.9;
const GAP_SECONDS = { tick: 45, hint: 20, full: 300 } as const;

export class SyncGuardError extends Error {}
class GoogleError extends Error {
  constructor(message: string, readonly retryAfter = 0) {
    super(message);
  }
}

/** Dua tab Tally (B2C dan B2B) disalin dalam satu putaran dengan satu kunci. */
export const surveyTabs = () => SEGMENT_IDS.map((id) => SEGMENT_META[id].sheet);

interface State {
  last_full_at: string | null;
  last_share_at: string | null;
}
interface Status {
  exists: boolean;
  rev: number;
  last: number;
  header?: string | null;
}

export interface SurveySyncReport {
  ran: boolean;
  skipped?: string;
  kind?: "tick" | "full";
  changed: number;
  last: number;
  shareBackup?: boolean;
  error?: string;
}

const hashHeader = (header: Row) => createHash("sha1").update(JSON.stringify(header)).digest("hex").slice(0, 20);

async function readRanges(ranges: string[]): Promise<Row[][]> {
  const { base, headers } = await getSheetsAccess();
  const url = new URL(`${base}/values:batchGet`);
  for (const r of ranges) url.searchParams.append("ranges", r);
  url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
  const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(40_000) });
  if (!res.ok) {
    const retryAfter = Number(res.headers.get("retry-after")) || 0;
    throw new GoogleError(`Google ${res.status}`, retryAfter);
  }
  const json = (await res.json()) as { valueRanges: { values?: Row[] }[] };
  return json.valueRanges.map((v) => v.values ?? []);
}

const q = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

async function ingest(tab: string, first: number, rows: Row[], last: number, headerHash: string, trim: boolean): Promise<number> {
  let changed = 0;
  const chunks = Math.max(1, Math.ceil(rows.length / CHUNK));
  for (let c = 0; c < chunks; c++) {
    const slice = rows.slice(c * CHUNK, (c + 1) * CHUNK);
    const out = await rpc<{ changed: number }>("sv_ingest", {
      p_tab: tab,
      p_rows: slice.map((cells, j) => ({ row: first + c * CHUNK + j, cells })),
      // Batas terakhir dan judul baru diumumkan hanya pada potongan terakhir: pembaca tidak pernah melihat baris baru yang setengah tersalin.
      p_last: c === chunks - 1 ? last : null,
      p_header_hash: c === chunks - 1 ? headerHash : null,
      // Baris di bawah batas terakhir dibuang hanya pada potongan terakhir, supaya baris yang masih ada tidak terhapus di tengah jalan.
      p_trim: trim && c === chunks - 1,
    });
    changed += out?.changed ?? 0;
  }
  return changed;
}

async function syncFull(tab: string, status: Status, force: boolean): Promise<{ changed: number; last: number }> {
  const [all] = await readRanges([q(tab)]);
  if (all.length < 2 || !all[0]?.some((c) => String(c).trim())) throw new SyncGuardError("Tab survei kosong atau tanpa judul di Google Sheet; salinan tidak diubah.");
  if (!force && status.exists && status.last > 100 && all.length < status.last * SHRINK_LIMIT) {
    throw new SyncGuardError(`Tab survei menyusut dari ${status.last} ke ${all.length} baris; salinan tidak diubah (jalankan ulang dengan force bila memang disengaja).`);
  }
  const changed = await ingest(tab, 1, all, all.length, hashHeader(all[0]), true);
  return { changed, last: all.length };
}

/** Putaran ringan: judul + ekor. Mengembalikan null bila perlu salinan penuh (judul berubah atau tab menyusut). */
async function syncTick(tab: string, status: Status): Promise<{ changed: number; last: number } | null> {
  const from = Math.max(2, status.last - TAIL_ROWS + 1);
  const [head, tail] = await readRanges([`${q(tab)}!1:1`, `${q(tab)}!${from}:50000`]);
  const header = head[0] ?? [];
  if (!header.length || hashHeader(header) !== status.header) return null;
  const newLast = tail.length ? from - 1 + tail.length : from - 1;
  if (newLast < status.last) return null; // baris dihapus: nomor baris bergeser, butuh salinan penuh
  const changed = await ingest(tab, from, tail, newLast, hashHeader(header), false);
  return { changed, last: newLast };
}

/**
 * Satu putaran sinkron. kind: "auto" (cron: tick, atau full bila sudah sejam), "hint" (tombol Muat ulang: tick dengan jeda
 * pendek), "full" (paksa salinan penuh). Tidak pernah melempar: kegagalan dicatat di Supabase (backoff) dan dilaporkan.
 */
export async function runSurveySync(opts: { kind?: "auto" | "hint" | "full"; force?: boolean } = {}): Promise<SurveySyncReport> {
  if (!surveyDbEnabled()) return { ran: false, skipped: "Supabase belum dikonfigurasi", changed: 0, last: 0 };
  if (previewOn()) return { ran: false, skipped: "mode pratinjau", changed: 0, last: 0 };
  const kind = opts.kind ?? "auto";
  const tabs = surveyTabs();
  const token = randomUUID();
  const gap = kind === "full" ? GAP_SECONDS.full : kind === "hint" ? GAP_SECONDS.hint : GAP_SECONDS.tick;

  let state: State | null;
  try {
    state = await rpc<State | null>("sv_acquire", { p_token: token, p_min_gap_seconds: gap, p_daily_cap: 1500 });
  } catch (err) {
    return { ran: false, error: err instanceof Error ? err.message : String(err), changed: 0, last: 0 };
  }
  if (!state) return { ran: false, skipped: "kunci dipegang, jeda minimum, backoff, atau jatah harian habis", changed: 0, last: 0 };

  const now = Date.now();
  const stale = (iso: string | null, ms: number) => !iso || now - Date.parse(iso) > ms;
  let didFull = false;
  let didShare = false;
  try {
    const result = { changed: 0, last: 0 };
    for (const tab of tabs) {
      const status = await rpc<Status>("sv_status", { p_tab: tab });
      let one: { changed: number; last: number } | null = null;
      const wantFull = kind === "full" || !status.exists || status.last < 2 || (kind === "auto" && stale(state.last_full_at, FULL_EVERY_MS));
      if (!wantFull) one = await syncTick(tab, status);
      if (!one) {
        one = await syncFull(tab, status, Boolean(opts.force));
        didFull = true;
      }
      result.changed += one.changed;
      result.last += one.last;
    }
    // Cadangan link bagikan ke Supabase: rekonsiliasi sekitar tiap jam (hemat perintah Upstash).
    if (kind !== "hint" && stale(state.last_share_at, SHARE_EVERY_MS)) {
      try {
        didShare = (await reconcileShareBackup()) !== null;
      } catch (err) {
        console.error("Rekonsiliasi cadangan link gagal:", err);
      }
    }
    await rpc("sv_finish", { p_token: token, p_error: null, p_retry_after_seconds: 0, p_full: didFull, p_share: didShare });
    return { ran: true, kind: didFull ? "full" : "tick", changed: result.changed, last: result.last, shareBackup: didShare || undefined };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const retryAfter = err instanceof GoogleError ? Math.min(err.retryAfter, 900) : 0;
    await rpc("sv_finish", { p_token: token, p_error: message, p_retry_after_seconds: retryAfter, p_full: false, p_share: false }).catch(() => {});
    console.error("Sinkron data survei gagal:", message);
    return { ran: false, error: message, changed: 0, last: 0 };
  }
}
