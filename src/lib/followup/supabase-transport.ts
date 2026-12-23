/**
 * Penyimpanan tracker di Supabase yang "berbahasa" Google Sheets API.
 *
 * Kode tracker/paket memanggil `call(path, init)` dengan alamat gaya Sheets API (`/values:batchGet`, `/values/<range>`,
 * `:append`, `/values:batchUpdate`, `:batchUpdate`, `?fields=...`). Modul ini menerjemahkannya ke fungsi tk_* di Supabase
 * (lihat supabase/migrations). Dengan begitu logika tracker dan paket tidak berubah, dan Supabase menjadi sumber utama
 * sementara Google Sheet menjadi cermin yang diperbarui `mirror.ts`.
 *
 * Cepat: tiap instance menyimpan salinan tab di memori. Setiap pembacaan hanya bertanya "ada revisi baru sejak rev N?"
 * (jawaban beberapa byte bila tidak ada) dan menerima hanya baris yang berubah (delta). Tulisan sendiri langsung
 * ditempelkan ke salinan bila rev naik tepat satu.
 *
 * Aman: hanya server yang memegang kunci Supabase (sb_secret_...); semua fungsi dan tabel tertutup untuk anon/authenticated.
 */
import { PREVIEW_MESSAGE, PREVIEW_READ_RPC, previewOn } from "../preview";
import { COL, TARGET_DAYS } from "./types";

type Cell = string | number | boolean;
type Row = Cell[];

const SERIAL_AUTO_COL = COL["Target Selesai"];
const COL_DATE = COL["Tanggal Survei"];
const COL_PRIORITY = COL.Prioritas;

/* ---------- konfigurasi ---------- */

export function supabaseConfigured(): boolean {
  if (process.env.TRACKER_BACKEND?.trim().toLowerCase() === "google") return false;
  return Boolean(process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SECRET_KEY?.trim());
}

const baseUrl = () => process.env.SUPABASE_URL!.trim().replace(/\/+$/, "");
const apiKey = () => process.env.SUPABASE_SECRET_KEY!.trim();

/** Nama tab item tracker B2C dan B2B serta Rekap (bisa diganti lewat env untuk uji pada tab salinan; sama dengan tracker.ts). */
export const itemTabs = (): string[] => [process.env.TRACKER_TAB_B2C?.trim() || "B2C", process.env.TRACKER_TAB_B2B?.trim() || "B2B"];
export const isItemTab = (tab: string): boolean => itemTabs().includes(tab);
const rekapTab = () => process.env.TRACKER_TAB_REKAP?.trim() || "Rekap";

/* ---------- jaringan ---------- */

type TestRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;
let testRpc: TestRpc | null = null;
/** Hanya untuk uji: ganti pemanggilan Supabase dengan fungsi palsu di memori. */
export function __setSupabaseRpc(fn: TestRpc | null): void {
  testRpc = fn;
  cache.clear();
}

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (previewOn() && !PREVIEW_READ_RPC.has(name)) throw new Error(PREVIEW_MESSAGE);
  if (testRpc) return (await testRpc(name, args)) as T;
  let lastStatus = 0;
  let lastText = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${baseUrl()}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: { apikey: apiKey(), "Content-Type": "application/json" },
        body: JSON.stringify(args),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      lastStatus = 0;
      lastText = err instanceof Error ? err.message : "jaringan";
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      continue;
    }
    if (res.ok) {
      const text = await res.text();
      return (text ? JSON.parse(text) : null) as T;
    }
    lastStatus = res.status;
    lastText = (await res.text().catch(() => "")).slice(0, 200);
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
  throw new Error(`Database ${lastStatus || "tidak terjangkau"}${lastText && lastStatus >= 400 && lastStatus < 500 ? `: ${lastText}` : ""}`);
}

async function listTabs(): Promise<string[]> {
  if (testRpc) return ((await testRpc("__tabs", {})) as string[]) ?? [];
  const res = await fetch(`${baseUrl()}/rest/v1/sheet_tab?select=tab`, {
    headers: { apikey: apiKey() },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Database ${res.status}`);
  return ((await res.json()) as { tab: string }[]).map((t) => t.tab);
}

/** Revisi tab saat ini (0 = belum ada). Satu permintaan kecil, tanpa mengunduh baris. */
export async function tabRev(tab: string): Promise<number> {
  if (testRpc) return ((await testRpc("__rev", { tab })) as number) ?? 0;
  const res = await fetch(`${baseUrl()}/rest/v1/sheet_tab?tab=eq.${encodeURIComponent(tab)}&select=rev`, {
    headers: { apikey: apiKey() },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Database ${res.status}`);
  return ((await res.json()) as { rev: number }[])[0]?.rev ?? 0;
}

/* ---------- salinan tab di memori ---------- */

interface TabCopy {
  rev: number;
  rows: Map<number, Row>;
}
const cache = new Map<string, TabCopy>();

type ReadResult = { rev: number; rows?: [number, Row][]; delta?: [number, Row][] };

async function loadTab(tab: string): Promise<TabCopy> {
  const have = cache.get(tab);
  const res = await rpc<ReadResult>("tk_read", { p_tab: tab, p_since: have ? have.rev : null });
  if (have && res.rev === have.rev) return have;
  if (have && res.delta) {
    for (const [no, cells] of res.delta) {
      if (cells.length) have.rows.set(no, cells);
      else have.rows.delete(no);
    }
    have.rev = res.rev;
    return have;
  }
  const fresh: TabCopy = { rev: res.rev, rows: new Map((res.rows ?? []).map(([no, cells]) => [no, cells])) };
  cache.set(tab, fresh);
  return fresh;
}

export const __clearSupabaseCache = () => cache.clear();

/* ---------- pembantu alamat ---------- */

const colIdx = (s: string) => s.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

interface Range {
  tab: string;
  c1: number;
  r1: number;
  c2: number | null;
  r2: number | null;
}

function parseRange(raw: string): Range {
  const decoded = decodeURIComponent(raw);
  const m = decoded.match(/^'((?:[^']|'')+)'!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/);
  if (!m) throw new Error(`Alamat sel tidak dikenal: ${decoded}`);
  return { tab: m[1].replace(/''/g, "'"), c1: colIdx(m[2]), r1: m[3] ? Number(m[3]) : 1, c2: m[4] ? colIdx(m[4]) : null, r2: m[5] ? Number(m[5]) : null };
}

const isBlank = (v: unknown) => v === "" || v === null || v === undefined;

function trimRow(cells: Row): Row {
  let n = cells.length;
  while (n > 0 && isBlank(cells[n - 1])) n--;
  return n === cells.length ? cells : cells.slice(0, n);
}

/** Target Selesai bawaan: tanggal survei + hari menurut prioritas. Sama dengan rumus di Google Sheet. */
export const autoTarget = (cells: Row): number | "" => {
  const d = cells[COL_DATE];
  if (typeof d !== "number") return "";
  const priority = cells[COL_PRIORITY];
  return d + (priority === "Tinggi" ? TARGET_DAYS.Tinggi : priority === "Rendah" ? TARGET_DAYS.Rendah : TARGET_DAYS.Sedang);
};

/** Target otomatis, termasuk baris Rendah lama yang dibuat saat batasnya masih 14 hari. */
export const isAutoTarget = (cells: Row): boolean => {
  const k = cells[SERIAL_AUTO_COL];
  const d = cells[COL_DATE];
  return k === autoTarget(cells) || (cells[COL_PRIORITY] === "Rendah" && typeof d === "number" && k === d + 14);
};

/* ---------- operasi ---------- */

type Op =
  | { op: "set"; tab: string; row: number; col: number; rows: Row[] }
  | { op: "append"; tab: string; rows: Row[] };

/** Tempel nilai ke salinan lokal dengan aturan yang sama seperti tk_splice + tk_trim di server. */
function spliceLocal(copy: TabCopy, row: number, col: number, vals: Row): void {
  const cells = [...(copy.rows.get(row) ?? [])];
  while (cells.length < col) cells.push("");
  vals.forEach((v, i) => {
    cells[col + i] = v;
  });
  const t = trimRow(cells);
  if (t.length) copy.rows.set(row, t);
  else copy.rows.delete(row);
}

const maxRow = (copy: TabCopy) => {
  let m = 0;
  for (const no of copy.rows.keys()) if (no > m) m = no;
  return m;
};

async function commit(ops: Op[], tabs: Set<string>, copies: Map<string, TabCopy>): Promise<void> {
  if (!ops.length) return;
  const revs = await rpc<Record<string, number>>("tk_apply", { p_ops: ops });
  for (const tab of tabs) {
    const copy = copies.get(tab);
    if (!copy) continue;
    // Salinan lokal sudah memuat tulisan ini. Bila rev naik lebih dari satu, ada penulis lain: muat ulang saat dibaca berikutnya.
    if (revs[tab] === copy.rev + 1) copy.rev = revs[tab];
    else cache.delete(tab);
  }
}

/**
 * Terapkan tulisan gaya `values:batchUpdate`. Untuk tab B2C dan B2B, perubahan Prioritas atau Tanggal Survei menggeser
 * Target Selesai bila nilainya masih otomatis (di Google Sheet itu rumus), sedangkan target yang diisi tangan dipertahankan.
 */
async function writeRanges(data: { range: string; values: Row[] }[], userEntered: boolean): Promise<void> {
  const copies = new Map<string, TabCopy>();
  const tabs = new Set<string>();
  const ops: Op[] = [];
  const touched = new Map<string, Map<number, { before: Row; explicitK: boolean }>>();

  const parsed = data.map((d) => ({ r: parseRange(d.range), values: d.values }));
  for (const { r } of parsed) tabs.add(r.tab);
  for (const tab of tabs) copies.set(tab, await loadTab(tab));

  for (const { r, values } of parsed) {
    const copy = copies.get(r.tab)!;
    const isB2c = isItemTab(r.tab);
    const rows: Row[] = values.map((v) => v.map((cell) => (cell === null || cell === undefined ? "" : cell)) as Row);
    rows.forEach((vals, i) => {
      const rowNo = r.r1 + i;
      if (isB2c) {
        const memo = touched.get(r.tab) ?? new Map();
        touched.set(r.tab, memo);
        if (!memo.has(rowNo)) memo.set(rowNo, { before: [...(copy.rows.get(rowNo) ?? [])], explicitK: false });
        if (r.c1 <= SERIAL_AUTO_COL && r.c1 + vals.length > SERIAL_AUTO_COL) memo.get(rowNo)!.explicitK = true;
      }
      // Rumus Target Selesai milik sistem: hitung nilainya di sini (Google Sheet akan menghitungnya sendiri).
      if (userEntered && isB2c) {
        vals.forEach((v, k) => {
          if (typeof v === "string" && /^=B\d+\+IF\(E\d+="Tinggi",3,(14|IF\(E\d+="Rendah",30,14\))\)$/.test(v)) {
            const staged = [...(copy.rows.get(rowNo) ?? [])];
            vals[k] = autoTarget(staged);
          }
        });
      }
      spliceLocal(copy, rowNo, r.c1, vals);
      ops.push({ op: "set", tab: r.tab, row: rowNo, col: r.c1 + 1, rows: [vals] });
    });
  }

  // Target Selesai otomatis ikut bergeser saat Prioritas / Tanggal Survei berubah.
  for (const [tab, memo] of touched) {
    const copy = copies.get(tab)!;
    for (const [rowNo, info] of memo) {
      if (info.explicitK) continue;
      const now = copy.rows.get(rowNo) ?? [];
      if (info.before[COL_DATE] === now[COL_DATE] && info.before[COL_PRIORITY] === now[COL_PRIORITY]) continue;
      if (!isAutoTarget(info.before)) continue; // target diisi tangan: biarkan
      const next = autoTarget(now);
      spliceLocal(copy, rowNo, SERIAL_AUTO_COL, [next]);
      ops.push({ op: "set", tab, row: rowNo, col: SERIAL_AUTO_COL + 1, rows: [[next]] });
    }
  }
  await commit(ops, tabs, copies);
}

async function appendRows(tab: string, values: Row[]): Promise<void> {
  const copy = await loadTab(tab);
  let next = maxRow(copy) + 1;
  for (const v of values) {
    spliceLocal(copy, next, 0, v);
    next++;
  }
  await commit([{ op: "append", tab, rows: values }], new Set([tab]), new Map([[tab, copy]]));
}

/* ---------- pintu masuk bergaya Sheets API ---------- */

type Init = { method?: string; body?: unknown };

export async function callSupabase<T>(path: string, init?: Init): Promise<T> {
  const method = init?.method ?? "GET";
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);

  // Metadata dan perintah struktur (lebar kolom, filter, salin format): tidak berlaku di Supabase.
  if (pathname === "" || pathname === "/") {
    if (method === "GET") {
      const titles = new Set([...itemTabs(), rekapTab(), ...(await listTabs())]);
      return {
        sheets: [...titles].map((title, i) => ({ properties: { sheetId: i + 1, title, gridProperties: { rowCount: 100_000 } } })),
      } as T;
    }
  }
  if (pathname === ":batchUpdate") return {} as T;

  if (pathname === "/values:batchGet") {
    const ranges = params.getAll("ranges");
    const out = [];
    for (const raw of ranges) out.push({ values: await readValues(parseRange(raw)) });
    return { valueRanges: out } as T;
  }

  if (pathname === "/values:batchUpdate") {
    const body = init?.body as { valueInputOption?: string; data: { range: string; values: Row[] }[] };
    await writeRanges(body.data, body.valueInputOption === "USER_ENTERED");
    return {} as T;
  }

  const valuesMatch = pathname.match(/^\/values\/(.+)$/);
  if (valuesMatch) {
    const target = valuesMatch[1];
    if (target.endsWith(":append") || decodeURIComponent(target).endsWith(":append")) {
      const range = parseRange(decodeURIComponent(target).replace(/:append$/, ""));
      const body = init?.body as { values: Row[] };
      await appendRows(range.tab, body.values);
      return {} as T;
    }
    const range = parseRange(target);
    if (method === "PUT") {
      const body = init?.body as { values: Row[] };
      await writeRanges([{ range: decodeURIComponent(target), values: body.values }], params.get("valueInputOption") === "USER_ENTERED");
      return {} as T;
    }
    return { values: await readValues(range) } as T;
  }
  throw new Error(`Alamat Database tidak dikenal: ${pathname}`);
}

/** Baca blok sel. Baris kosong di tengah tetap ada ([]), baris kosong di ujung bawah dibuang (perilaku Sheets). */
async function readValues(r: Range): Promise<Row[] | undefined> {
  const copy = await loadTab(r.tab);
  if (!copy.rows.size) return undefined;
  const last = r.r2 ?? maxRow(copy);
  const out: Row[] = [];
  for (let n = r.r1; n <= last; n++) {
    const cells = copy.rows.get(n);
    out.push(cells ? (r.c2 === null ? cells.slice(r.c1) : cells.slice(r.c1, r.c2 + 1)) : []);
  }
  while (out.length && out[out.length - 1].every(isBlank)) out.pop();
  return out.length ? out : undefined;
}
