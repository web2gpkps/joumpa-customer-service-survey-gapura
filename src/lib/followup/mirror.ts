/**
 * Cermin Supabase → Google Sheet tracker.
 *
 * Supabase adalah sumber utama. Setiap tulisan aplikasi menandai baris sebagai `pending`; modul ini mengirim baris
 * pending itu ke Google Sheet secara berkelompok dan menandainya selesai. Dijalankan oleh pg_cron (tiap 2 menit, hanya
 * bila ada baris pending) lewat rute /api/tindak-lanjut/mirror, jadi Sheet tertinggal paling lama beberapa menit.
 *
 * Hemat dan aman terhadap batas:
 * - Idle = nol panggilan ke Google/Vercel. Satu putaran = beberapa permintaan tulis berkelompok (ratusan baris per permintaan),
 *   jauh di bawah kuota Google (60 tulis per menit); kunci (lease), jeda minimum, backoff bila gagal, dan jatah harian
 *   diatur di Supabase (tk_sync_acquire/tk_sync_finish).
 * - Kolom rumus tidak pernah ditimpa dengan nilai: Target Selesai ditulis sebagai rumus selama nilainya masih otomatis
 *   (tanggal survei + 3/14/30 hari); target yang diisi tangan ditulis sebagai angka. Tab Rekap berisi rumus dan tidak disentuh.
 * - Supabase menang: bila Sheet diubah tangan pada baris yang juga berubah di aplikasi, isian Sheet tertimpa.
 */
import { randomUUID } from "node:crypto";
import { previewOn } from "../preview";
import { callGoogle, formatNewRows } from "./tracker";
import { autoTarget, isItemTab, rpc, tabRev } from "./supabase-transport";
import { COL, COLS, targetFormula } from "./types";

type Cell = string | number | boolean;
type Row = Cell[];

const K = COL["Target Selesai"];
const WIDTH = COLS.length;
const ROWS_PER_REQUEST = 300;
const TIME_BUDGET_MS = 40_000;

const colLetter = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const q = (tab: string) => `'${tab.replace(/'/g, "''")}'`;
/** Batas Google Sheets: 50.000 karakter per sel. Sel lebih panjang membuat seluruh permintaan ditolak (400), jadi dipotong di sini. */
const GOOGLE_CELL_MAX = 49_000;
const clipCell = (c: Cell): Cell => (typeof c === "string" && c.length > GOOGLE_CELL_MAX ? c.slice(0, GOOGLE_CELL_MAX) : c);
const pad = (cells: Row, from: number, to: number): Row => Array.from({ length: to - from }, (_, i) => clipCell(cells[from + i] ?? ""));

export interface MirrorReport {
  ran: boolean;
  skipped?: string;
  rows: number;
  tabs: string[];
  error?: string;
  /** Baris yang ditolak Google (400) dan dilewati agar antrean cermin tidak macet; isinya tetap aman di Supabase. */
  skippedRows?: { tab: string; row: number }[];
}

async function googleTabs(): Promise<Map<string, { id: number; rows: number }>> {
  const j = await callGoogle<{ sheets: { properties: { sheetId: number; title: string; gridProperties: { rowCount: number } } }[] }>(
    "?fields=sheets.properties(sheetId,title,gridProperties.rowCount)",
  );
  return new Map(j.sheets.map((s) => [s.properties.title, { id: s.properties.sheetId, rows: s.properties.gridProperties.rowCount }]));
}

/** Baris terakhir yang terisi di kolom A tab Google (untuk membedakan baris baru dan baris lama). */
async function googleLastRow(tab: string): Promise<number> {
  const j = await callGoogle<{ values?: unknown[][] }>(`/values/${encodeURIComponent(`${q(tab)}!A1:A`)}?valueRenderOption=UNFORMATTED_VALUE`);
  const v = j.values ?? [];
  let last = 0;
  v.forEach((r, i) => {
    if (r && r[0] !== "" && r[0] !== undefined) last = i + 1;
  });
  return last;
}

export interface Pending {
  row: number;
  cells: Row;
  rev: number;
}

/** Kirim sekelompok baris pending satu tab ke Google. Mengembalikan pasangan [row, rev] yang berhasil. */
async function pushRows(tab: string, rows: Pending[], known: Map<string, { id: number; rows: number }>): Promise<[number, number][]> {
  if (!known.has(tab)) {
    await callGoogle(":batchUpdate", { method: "POST", body: { requests: [{ addSheet: { properties: { title: tab, gridProperties: { frozenRowCount: 1 } } } }] } });
    known.set(tab, { id: -1, rows: 1000 });
  }

  const isB2c = isItemTab(tab);
  if (isB2c) {
    const last = await googleLastRow(tab);
    const fresh = rows.filter((r) => r.row > last);
    if (fresh.length) await formatNewRows(callGoogle, Math.min(...fresh.map((r) => r.row)), Math.max(...fresh.map((r) => r.row)), tab);
  }

  const raw: { range: string; values: Row[] }[] = [];
  const formulas: { range: string; values: Row[] }[] = [];
  for (const { row, cells } of rows) {
    if (isB2c) {
      raw.push({ range: `${q(tab)}!A${row}:${colLetter(K - 1)}${row}`, values: [pad(cells, 0, K)] });
      const target = cells[K];
      if (target !== "" && target !== undefined && target === autoTarget(cells)) {
        formulas.push({ range: `${q(tab)}!${colLetter(K)}${row}`, values: [[targetFormula(row)]] });
      } else {
        raw.push({ range: `${q(tab)}!${colLetter(K)}${row}`, values: [[target ?? ""]] });
      }
      raw.push({ range: `${q(tab)}!${colLetter(K + 1)}${row}:${colLetter(WIDTH - 1)}${row}`, values: [pad(cells, K + 1, WIDTH)] });
    } else {
      const w = Math.max(cells.length, 1);
      raw.push({ range: `${q(tab)}!A${row}:${colLetter(w - 1)}${row}`, values: [pad(cells, 0, w)] });
    }
  }
  if (raw.length) await callGoogle("/values:batchUpdate", { method: "POST", body: { valueInputOption: "RAW", data: raw } });
  if (formulas.length) await callGoogle("/values:batchUpdate", { method: "POST", body: { valueInputOption: "USER_ENTERED", data: formulas } });
  return rows.map((r) => [r.row, r.rev]);
}

const isBadRequest = (err: unknown) => /\b400\b/.test(err instanceof Error ? err.message : String(err));

/**
 * Seperti pushRows, tetapi satu baris "beracun" (ditolak Google dengan 400) tidak boleh menahan ratusan baris lain.
 * Bila kelompok ditolak 400, dibelah dua berulang sampai baris penyebab ditemukan; baris itu dilewati dan dilaporkan.
 * Bila SEMUA baris ditolak, penyebabnya sistemik (bukan satu baris), jadi galat dilempar ulang agar backoff berlaku.
 * Galat selain 400 (kuota 429, jaringan, 5xx) selalu dilempar ulang.
 */
export async function pushResilient(
  rows: Pending[],
  push: (batch: Pending[]) => Promise<[number, number][]>,
): Promise<{ done: [number, number][]; bad: number[] }> {
  const attempt = async (batch: Pending[]): Promise<{ done: [number, number][]; bad: number[] }> => {
    try {
      return { done: await push(batch), bad: [] };
    } catch (err) {
      if (!isBadRequest(err)) throw err;
      if (batch.length === 1) return { done: [], bad: [batch[0].row] };
      const mid = Math.ceil(batch.length / 2);
      const first = await attempt(batch.slice(0, mid));
      const second = await attempt(batch.slice(mid));
      return { done: [...first.done, ...second.done], bad: [...first.bad, ...second.bad] };
    }
  };
  const out = await attempt(rows);
  if (rows.length > 1 && out.done.length === 0) throw new Error("Google menolak seluruh kelompok (400); kemungkinan masalah tab atau format, bukan satu baris.");
  // Baris yang dilewati ditandai selesai pada revisinya supaya antrean jalan; perubahan berikutnya pada baris itu mengantrekannya lagi.
  for (const row of out.bad) out.done.push([row, rows.find((r) => r.row === row)!.rev]);
  return out;
}

export async function runMirror(kind: "push" | "full" = "push"): Promise<MirrorReport> {
  if (previewOn()) return { ran: false, skipped: "mode pratinjau", rows: 0, tabs: [] };
  const token = randomUUID();
  const lease = await rpc<unknown | null>("tk_sync_acquire", { p_token: token, p_min_gap_seconds: 45, p_daily_cap: 1500 });
  if (!lease) return { ran: false, skipped: "kunci dipegang, backoff, jeda minimum, atau jatah harian habis", rows: 0, tabs: [] };

  const started = Date.now();
  const tabsDone = new Set<string>();
  const skippedRows: { tab: string; row: number }[] = [];
  let total = 0;
  try {
    if (kind === "full") await rpc("tk_mark_all_pending", { p_tab: null });
    const known = await googleTabs();
    const pendingTabs = await rpc<string[]>("tk_pending_tabs");
    for (const tab of pendingTabs) {
      for (let round = 0; round < 12 && Date.now() - started < TIME_BUDGET_MS; round++) {
        const rows = (await rpc<[number, Row, number][]>("tk_pending", { p_tab: tab, p_limit: ROWS_PER_REQUEST })).map(([row, cells, rev]) => ({ row, cells, rev }));
        if (!rows.length) break;
        const { done, bad } = await pushResilient(rows, (batch) => pushRows(tab, batch, known));
        await rpc("tk_mark_synced", { p_tab: tab, p_rows: done });
        for (const row of bad) {
          skippedRows.push({ tab, row });
          console.error(`Cermin: baris ${row} tab "${tab}" ditolak Google (400) dan dilewati.`);
        }
        total += rows.length;
        tabsDone.add(tab);
      }
    }
    await rpc("tk_sync_finish", { p_token: token, p_error: null, p_retry_after_seconds: 0 });
    return { ran: true, rows: total, tabs: [...tabsDone], ...(skippedRows.length ? { skippedRows } : {}) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const retry = /\b429\b/.test(message) ? 90 : 0;
    await rpc("tk_sync_finish", { p_token: token, p_error: message, p_retry_after_seconds: retry }).catch(() => undefined);
    return { ran: true, rows: total, tabs: [...tabsDone], error: message };
  }
}

/* ---------- impor awal (sekali jalan, saat cutover) ---------- */

export interface ImportReport {
  tab: string;
  rows: number;
  skipped?: string;
}

/**
 * Salin isi tab Google ke Supabase (nilai apa adanya, hanya baca dari Google). Menolak bila tab di Supabase sudah berisi,
 * supaya impor ulang tidak menimpa data yang sudah diubah di aplikasi.
 */
export async function importFromGoogle(tabs: string[], opts: { force?: boolean } = {}): Promise<ImportReport[]> {
  const out: ImportReport[] = [];
  for (const tab of tabs) {
    if ((await tabRev(tab)) > 0 && !opts.force) {
      out.push({ tab, rows: 0, skipped: "Supabase sudah berisi tab ini" });
      continue;
    }
    let values: unknown[][] = [];
    try {
      const url = new URLSearchParams();
      url.append("ranges", `${q(tab)}!A1:AZ`);
      url.set("valueRenderOption", "UNFORMATTED_VALUE");
      url.set("dateTimeRenderOption", "SERIAL_NUMBER");
      const j = await callGoogle<{ valueRanges: { values?: unknown[][] }[] }>(`/values:batchGet?${url}`);
      values = j.valueRanges[0]?.values ?? [];
    } catch (err) {
      if (err instanceof Error && /\b400\b/.test(err.message)) {
        out.push({ tab, rows: 0, skipped: "tab tidak ada di Google" });
        continue;
      }
      throw err;
    }
    const rows = values
      .map((cells, i) => ({ row: i + 1, cells: cells.map((c) => (c === null || c === undefined ? "" : c)) }))
      .filter((r) => r.cells.some((c) => c !== ""));
    for (let i = 0; i < rows.length; i += 500) await rpc("tk_import", { p_tab: tab, p_rows: rows.slice(i, i + 500) });
    out.push({ tab, rows: rows.length });
  }
  return out;
}
