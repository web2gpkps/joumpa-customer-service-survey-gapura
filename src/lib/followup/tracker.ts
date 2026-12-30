/**
 * Akses ke sheet "Tracking Follow Up Index CSS JOUMPA" (terpisah dari sheet survei, yang tetap hanya-baca).
 * Sheet ini satu-satunya penyimpanan data tindak lanjut, jadi tampilan web dan Google Sheet selalu sama.
 *
 * Aturan keamanan penulisan:
 * - Semua nilai ditulis dengan mode RAW (tidak ditafsirkan Sheets): teks responden yang diawali = + - @ tidak pernah menjadi
 *   rumus, dan teks seperti "1/2" atau "10 November" tidak berubah menjadi tanggal. Hanya rumus Target Selesai milik sistem
 *   yang ditulis sebagai rumus.
 * - Sebelum mengubah satu baris, ID di baris itu dibaca ulang dan dicocokkan, supaya baris yang bergeser tidak tertimpa.
 */
import { JWT } from "google-auth-library";
import { getServiceAccount, getTrackerSheetId } from "../credentials";
import { PREVIEW_MESSAGE, previewOn } from "../preview";
import { scrubPersonal } from "../privacy";
import { hasText } from "./cabang";
import { callSupabase, supabaseConfigured } from "./supabase-transport";
import {
  ALL_CATEGORIES,
  EVIDENCE_SEP,
  categoriesFor,
  type EvidenceEntry,
  ALL_CLASSES,
  targetFormula,
  COL,
  COLS,
  LAST_COL_LETTER,
  PRIORITIES,
  QUOTE_MARK,
  SEGMENT_PREFIX,
  REMOVED_MARK,
  STATUSES,
  type FollowupItem,
  type RemovedCase,
  type Priority,
  type Segment,
  type Status,
} from "./types";

/** Nama tab di sheet tracker. Bisa diganti lewat env (dipakai untuk uji pada tab salinan). */
const SHEET_TAB: Record<Segment, string> = {
  b2c: process.env.TRACKER_TAB_B2C?.trim() || "B2C",
  b2b: process.env.TRACKER_TAB_B2B?.trim() || "B2B",
};
const REKAP_TAB = process.env.TRACKER_TAB_REKAP?.trim() || "Rekap";

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const MAX_ROWS = 5000;

/* ---------- jaringan ---------- */

let jwt: JWT | null = null;

type Transport = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
let transport: Transport | null = null;
/** Hanya untuk uji: ganti jaringan dengan Google Sheets palsu di memori. Produksi tidak pernah memanggil ini. */
export function __setSheetsTransport(t: Transport | null): void {
  transport = t;
}

/**
 * Panggilan penyimpanan tracker (dipakai juga oleh penyimpanan paket laporan). Bila SUPABASE_URL dan SUPABASE_SECRET_KEY
 * terisi, data tracker hidup di Supabase (sumber utama) dan alamat bergaya Sheets API diterjemahkan oleh supabase-transport;
 * Google Sheet hanya menjadi cermin (mirror.ts). Tanpa env itu, atau dengan TRACKER_BACKEND=google, langsung ke Google Sheets.
 */
export async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  if (transport) return transport<T>(path, init);
  return supabaseConfigured() ? callSupabase<T>(path, init) : callGoogle<T>(path, init);
}

/** true bila data tracker hidup di Supabase (bukan langsung di Google Sheet). */
export const usesSupabase = (): boolean => !transport && supabaseConfigured();

/** Panggilan langsung ke Google Sheets API (dipakai cermin dan impor awal; tidak pernah lewat Supabase). */
export async function callGoogle<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  if (previewOn() && init?.method && init.method !== "GET") throw new Error(PREVIEW_MESSAGE);
  const account = getServiceAccount();
  jwt ??= new JWT({ email: account.client_email, key: account.private_key, scopes: [SCOPE] });
  const { token } = await jwt.getAccessToken();
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${API}/${getTrackerSheetId()}${path}`, {
      method: init?.method ?? "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return (await res.json()) as T;
    lastStatus = res.status;
    // 429 dan 5xx dicoba ulang dengan jeda bertambah; selain itu langsung gagal.
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
  }
  if (lastStatus === 403) throw new Error("Akses tulis ke Database tracker belum diberikan.");
  if (lastStatus === 404) throw new Error("Database tracker tidak ditemukan.");
  throw new Error(`Realtime Database tidak merespons (${lastStatus})`);
}

/* ---------- konversi nilai ---------- */

const SERIAL_EPOCH = 25569; // 1970-01-01 dalam serial Google Sheets
export const isoToSerial = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + SERIAL_EPOCH;
export const serialToIso = (n: number): string => new Date((Math.round(n) - SERIAL_EPOCH) * 86_400_000).toISOString().slice(0, 10);

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, aug: 8, ags: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };

/** Sel tanggal bisa berupa serial (angka), teks "10 Nov 2026", atau "2026-11-10". */
export function toIsoDate(v: unknown): string {
  if (typeof v === "number" && v > 30_000 && v < 80_000) return serialToIso(v);
  const t = String(v ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return "";
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const bool = (v: unknown) => v === true || /^true$/i.test(str(v));
const numOrNull = (v: unknown): number | null => {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const todayWib = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
const stampWib = (d = new Date()) =>
  new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    .format(d)
    .replace(",", "")
    .replace(/\./g, ":");

/* ---------- baca ---------- */

export function parseRow(segment: Segment, rowNumber: number, c: unknown[]): FollowupItem {
  const g = (name: (typeof COLS)[number]) => c[COL[name]];
  const raw = str(g("Ringkasan Feedback"));
  const cut = raw.indexOf(QUOTE_MARK);
  const status = str(g("Status")) as Status;
  return {
    segment,
    id: str(g("ID")).trim(),
    row: rowNumber,
    responseId: str(g("ID Respons")).trim(),
    date: toIsoDate(g("Tanggal Survei")),
    station: str(g("Bandara")).trim().toUpperCase(),
    klass: str(g("Klasifikasi")),
    priority: str(g("Prioritas")),
    category: str(g("Kategori Isu")),
    // Nomor telepon/email yang diketik responden di kalimat bebas disamarkan saat dibaca (baris lama di sheet/database tetap utuh).
    summary: scrubPersonal((cut >= 0 ? raw.slice(0, cut) : raw).trim()),
    quote: scrubPersonal(cut >= 0 ? raw.slice(cut + QUOTE_MARK.length).trim() : ""),
    status: (STATUSES as readonly string[]).includes(status) ? status : "Dalam pemantauan",
    pic: str(g("PIC")),
    action: str(g("Tindakan Follow Up")),
    target: toIsoDate(g("Target Selesai")),
    done: toIsoDate(g("Tanggal Selesai")),
    contacted: bool(g("Pelanggan Dihubungi")),
    nps: numOrNull(g("Skor Rekomendasi (0–10)")),
    lowItems: str(g("Butir Skor ≤ 3")),
    services: str(g("Layanan")),
    channel: str(g("Kanal Reservasi")),
    context: str(g("Penerbangan / Instansi")),
    systemClass: str(g("Klasifikasi Sistem")),
    updatedBy: str(g("Diubah Oleh")),
    updatedAt: str(g("Terakhir Diubah")),
    history: str(g("Riwayat Perubahan")),
    note: str(g("Catatan Sinkron")),
    evidence: str(g("Link Evidence")),
  };
}

export interface TrackerSnapshot {
  items: FollowupItem[];
  /** Case yang sudah dipindah ke Apresiasi; bukan item, hanya memegang baris dan ID-nya. */
  removed: RemovedCase[];
  /** Sel mentah per baris, dipakai untuk pemetaan baris lama. */
  raw: Record<Segment, { row: number; cells: unknown[] }[]>;
  schemaReady: boolean;
  nextRow: Record<Segment, number>;
  fetchedAt: number;
}

let snapshot: TrackerSnapshot | null = null;
const SNAPSHOT_TTL_MS = 10_000;
export const clearTrackerCache = () => {
  snapshot = null;
};

/** Isi tab tracker di Google Sheet (cermin), hanya baca, per nomor baris. Dipakai migrasi untuk melihat ketikan langsung di Sheet. */
export async function readMirrorSheet(): Promise<Record<Segment, Map<number, unknown[]>>> {
  const url = new URLSearchParams();
  for (const seg of ["b2c", "b2b"] as const) url.append("ranges", `'${SHEET_TAB[seg]}'!A1:AZ`);
  url.set("valueRenderOption", "UNFORMATTED_VALUE");
  url.set("dateTimeRenderOption", "SERIAL_NUMBER");
  const json = await callGoogle<{ valueRanges: { values?: unknown[][] }[] }>(`/values:batchGet?${url}`);
  const rows = (k: number) => new Map((json.valueRanges[k]?.values ?? []).map((cells, i) => [i + 1, cells]));
  return { b2c: rows(0), b2b: rows(1) };
}

export async function readTracker(opts: { fresh?: boolean } = {}): Promise<TrackerSnapshot> {
  if (!opts.fresh && snapshot && Date.now() - snapshot.fetchedAt < SNAPSHOT_TTL_MS) return snapshot;
  const url = new URLSearchParams();
  for (const seg of ["b2c", "b2b"] as const) url.append("ranges", `'${SHEET_TAB[seg]}'!A2:${LAST_COL_LETTER}`);
  url.set("valueRenderOption", "UNFORMATTED_VALUE");
  url.set("dateTimeRenderOption", "SERIAL_NUMBER");
  const json = await call<{ valueRanges: { values?: unknown[][] }[] }>(`/values:batchGet?${url}`);

  const items: FollowupItem[] = [];
  const removed: RemovedCase[] = [];
  const raw: TrackerSnapshot["raw"] = { b2c: [], b2b: [] };
  const nextRow = { b2c: 3, b2b: 3 };
  let schemaReady = true;
  (["b2c", "b2b"] as const).forEach((seg, k) => {
    const [header = [], ...body] = json.valueRanges[k]?.values ?? [];
    if (str(header[COL["ID Respons"]]) !== "ID Respons" || str(header[COL["Link Evidence"]]) !== "Link Evidence") schemaReady = false;
    body.forEach((cells, i) => {
      const rowNumber = i + 3;
      if (!str(cells[COL.ID]).trim()) {
        const [mark, id, responseId = ""] = str(cells[COL["Catatan Sinkron"]]).split("|");
        if (mark !== REMOVED_MARK || !id) return;
        removed.push({ segment: seg, row: rowNumber, id, responseId });
        nextRow[seg] = rowNumber + 1;
        return;
      }
      raw[seg].push({ row: rowNumber, cells });
      items.push(parseRow(seg, rowNumber, cells));
      nextRow[seg] = rowNumber + 1;
    });
  });
  const read: TrackerSnapshot = { items, removed, raw, schemaReady, nextRow, fetchedAt: Date.now() };
  return (snapshot = previewOn() ? await (await import("./preview-view")).applyPreview(read) : read);
}

/* ---------- tulis ---------- */

export interface NewRow {
  segment: Segment;
  id: string;
  date: string;
  station: string;
  klass: string;
  priority: Priority;
  category: string;
  summary: string;
  quote: string;
  pic: string;
  nps: number | null;
  lowItems: string;
  services: string;
  channel: string;
  context: string;
  responseId: string;
  systemClass: string;
  note?: string;
  /** Target Selesai tetap (YYYY-MM-DD); kosong = rumus dari tanggal survei. */
  target?: string;
}

function rowValues(r: NewRow): (string | number | boolean)[] {
  const v: (string | number | boolean)[] = new Array(COLS.length).fill("");
  v[COL.ID] = r.id;
  v[COL["Tanggal Survei"]] = isoToSerial(r.date);
  v[COL.Bandara] = r.station;
  v[COL.Klasifikasi] = r.klass;
  v[COL.Prioritas] = r.priority;
  v[COL["Kategori Isu"]] = r.category;
  v[COL["Ringkasan Feedback"]] = r.quote ? `${r.summary}${QUOTE_MARK} ${r.quote}` : r.summary;
  v[COL.Status] = "Dalam pemantauan";
  v[COL.PIC] = r.pic;
  v[COL["Pelanggan Dihubungi"]] = false;
  v[COL["Skor Rekomendasi (0–10)"]] = r.nps ?? "";
  v[COL["Butir Skor ≤ 3"]] = r.lowItems;
  v[COL.Layanan] = r.services;
  v[COL["Kanal Reservasi"]] = r.channel;
  v[COL["Penerbangan / Instansi"]] = r.context;
  v[COL["ID Respons"]] = r.responseId;
  v[COL["Klasifikasi Sistem"]] = r.systemClass;
  v[COL["Diubah Oleh"]] = "Sistem";
  v[COL["Terakhir Diubah"]] = new Date().toISOString();
  v[COL["Catatan Sinkron"]] = r.note ?? "";
  return v;
}

/** Item seperti yang akan terbaca setelah baris ditulis, tanpa menulis apa pun (mode pratinjau). */
export function itemFromNewRow(r: NewRow & { target: string }, row: number): { item: FollowupItem; cells: unknown[] } {
  const cells = rowValues(r);
  cells[COL["Target Selesai"]] = isoToSerial(r.target);
  return { item: parseRow(r.segment, row, cells), cells };
}

type CallFn = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
type GridRange = { sheetId: number; startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number };

async function sheetInfo(callFn: CallFn, tab: string): Promise<{ id: number; rows: number }> {
  const j = await callFn<{ sheets: { properties: { sheetId: number; title: string; gridProperties: { rowCount: number } } }[] }>(
    "?fields=sheets.properties(sheetId,title,gridProperties.rowCount)",
  );
  const sh = j.sheets.find((x) => x.properties.title === tab);
  if (!sh) throw new Error(`Tab "${tab}" tidak ada di Database tracker.`);
  return { id: sh.properties.sheetId, rows: sh.properties.gridProperties.rowCount };
}

/**
 * Siapkan baris start..end satu tab item (B2C atau B2B) di Google Sheet: perluas jumlah baris (beserta filter dan warna
 * selang-seling) bila perlu, lalu salin format dan dropdown dari baris contoh (baris 3). Dipakai appendRows (mode Google)
 * dan cermin Supabase.
 */
export async function formatNewRows(callFn: CallFn, start: number, end: number, tab: string): Promise<void> {
  const info = await sheetInfo(callFn, tab);
  const sheetId = info.id;
  const requests: unknown[] = [];
  if (end > info.rows) {
    const newRows = end + 50;
    requests.push({ appendDimension: { sheetId, dimension: "ROWS", length: newRows - info.rows } });
    // Filter dan warna selang-seling berhenti di baris terakhir lama; perluas ke baris yang baru ditambahkan.
    const grid = await callFn<{ sheets: { properties: { sheetId: number }; basicFilter?: { range: GridRange; [k: string]: unknown }; bandedRanges?: { bandedRangeId: number; range: GridRange }[] }[] }>(
      "?fields=sheets(properties(sheetId),basicFilter,bandedRanges(bandedRangeId,range))",
    );
    const mine = grid.sheets.find((x) => x.properties.sheetId === sheetId);
    if (mine?.basicFilter) requests.push({ setBasicFilter: { filter: { ...mine.basicFilter, range: { ...mine.basicFilter.range, endRowIndex: newRows } } } });
    for (const band of mine?.bandedRanges ?? []) {
      requests.push({ updateBanding: { bandedRange: { bandedRangeId: band.bandedRangeId, range: { ...band.range, endRowIndex: newRows } }, fields: "range" } });
    }
  }
  // Salin format dan dropdown dari baris contoh (baris 3) ke baris baru.
  const dest = { sheetId, startRowIndex: start - 1, endRowIndex: end, startColumnIndex: 0, endColumnIndex: COLS.length };
  const src = { sheetId, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: COLS.length };
  requests.push({ copyPaste: { source: src, destination: dest, pasteType: "PASTE_FORMAT" } });
  requests.push({ copyPaste: { source: src, destination: dest, pasteType: "PASTE_DATA_VALIDATION" } });
  await callFn(":batchUpdate", { method: "POST", body: { requests } });
}

/** Tambah baris baru di akhir tabel. Mengembalikan baris pertama yang terisi. */
export async function appendRows(segment: Segment, rows: NewRow[]): Promise<number> {
  if (!rows.length) return 0;
  const snap = await readTracker({ fresh: true });
  const start = snap.nextRow[segment];
  const end = start + rows.length - 1;
  if (end > MAX_ROWS) throw new Error(`Tab ${SHEET_TAB[segment]} penuh (batas ${MAX_ROWS} baris).`);

  // Di mode Supabase format Sheet diurus cermin (mirror.ts), bukan di sini.
  if (!usesSupabase()) await formatNewRows(call, start, end, SHEET_TAB[segment]);

  const values = rows.map((r) => rowValues(r));
  await call(`/values/${encodeURIComponent(`'${SHEET_TAB[segment]}'!A${start}:${LAST_COL_LETTER}${end}`)}?valueInputOption=RAW`, {
    method: "PUT",
    body: { range: `'${SHEET_TAB[segment]}'!A${start}:${LAST_COL_LETTER}${end}`, majorDimension: "ROWS", values },
  });
  // Rumus Target Selesai milik sistem, sama dengan baris lama: tanggal survei + 3 (Tinggi), 14 (Sedang), atau 30 hari (Rendah).
  const kRange = `'${SHEET_TAB[segment]}'!K${start}:K${end}`;
  await call(`/values/${encodeURIComponent(kRange)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: { range: kRange, majorDimension: "ROWS", values: rows.map((r, i) => [r.target ? isoToSerial(r.target) : targetFormula(start + i)]) },
  });
  clearTrackerCache();
  return start;
}

export interface CellWrite {
  segment: Segment;
  row: number;
  col: (typeof COLS)[number];
  value: string | number | boolean;
  /** true = nilai adalah rumus milik sistem (USER_ENTERED); selain itu selalu RAW. */
  formula?: boolean;
}

/** Tulis banyak sel sekaligus. Nilai biasa memakai RAW; rumus sistem dikirim terpisah. */
export async function writeCells(writes: CellWrite[]): Promise<void> {
  if (!writes.length) return;
  const colLetter = (i: number) => String.fromCharCode(65 + i);
  const toData = (list: CellWrite[]) =>
    list.map((w) => ({ range: `'${SHEET_TAB[w.segment]}'!${colLetter(COL[w.col])}${w.row}`, values: [[w.value]] }));
  const plain = writes.filter((w) => !w.formula);
  const formulas = writes.filter((w) => w.formula);
  if (plain.length) await call("/values:batchUpdate", { method: "POST", body: { valueInputOption: "RAW", data: toData(plain) } });
  if (formulas.length) await call("/values:batchUpdate", { method: "POST", body: { valueInputOption: "USER_ENTERED", data: toData(formulas) } });
  clearTrackerCache();
}

/* ---------- ubah satu item (dipakai UI) ---------- */

export interface ItemPatch {
  status?: string;
  pic?: string;
  action?: string;
  target?: string;
  done?: string;
  contacted?: boolean;
  klass?: string;
  priority?: string;
  category?: string;
}

export class ConflictError extends Error {}
export class ValidationError extends Error {}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && s >= "2020-01-01" && s <= "2100-12-31";
/** Buang karakter kontrol (selain baris baru dan tab), rapikan baris baru, dan batasi panjang. */
const clean = (s: unknown, max: number) =>
  [...String(s ?? "").replace(/\r\n?/g, "\n")]
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      return c >= 32 || c === 10 || c === 9;
    })
    .join("")
    .trim()
    .slice(0, max);

/** Validasi input dari klien; hanya nilai yang dikenal yang lolos. */
export function validatePatch(input: unknown): ItemPatch {
  if (typeof input !== "object" || input === null) throw new ValidationError("Data tidak valid.");
  const p = input as Record<string, unknown>;
  const out: ItemPatch = {};
  const pick = (key: keyof ItemPatch, list: readonly string[], label: string) => {
    if (p[key] === undefined) return;
    if (typeof p[key] !== "string" || !list.includes(p[key] as string)) throw new ValidationError(`${label} tidak dikenal.`);
    (out as Record<string, unknown>)[key] = p[key];
  };
  pick("status", STATUSES, "Status");
  pick("priority", PRIORITIES, "Prioritas");
  pick("category", ALL_CATEGORIES, "Kategori");
  pick("klass", ALL_CLASSES, "Klasifikasi");
  if (p.pic !== undefined) out.pic = clean(p.pic, 80);
  if (p.action !== undefined) out.action = clean(p.action, 2000);
  for (const key of ["target", "done"] as const) {
    if (p[key] === undefined) continue;
    const v = String(p[key]);
    if (v !== "" && !validDate(v)) throw new ValidationError("Tanggal tidak valid.");
    out[key] = v;
  }
  if (p.contacted !== undefined) {
    if (typeof p.contacted !== "boolean") throw new ValidationError("Nilai dihubungi tidak valid.");
    out.contacted = p.contacted;
  }
  return out;
}

const FIELD_LABEL: Record<keyof ItemPatch, string> = {
  status: "Status",
  pic: "PIC",
  action: "Tindakan",
  target: "Target",
  done: "Selesai",
  contacted: "Dihubungi",
  klass: "Klasifikasi",
  priority: "Prioritas",
  category: "Kategori",
};

const shortVal = (v: unknown) => {
  const s = typeof v === "boolean" ? (v ? "ya" : "tidak") : String(v ?? "");
  return s ? (s.length > 60 ? `${s.slice(0, 59)}…` : s).replace(/\n/g, " ") : "(kosong)";
};

/**
 * Ubah satu baris. `expectedVersion` = nilai "Terakhir Diubah" yang dilihat pengguna; bila sudah berubah di sheet
 * (orang lain mengubahnya lebih dulu) permintaan ditolak dengan ConflictError.
 *
 * Aturan Tindakan: bawaan WAJIB terisi saat status atau tindakan berubah (berlaku untuk akses cabang). Hanya akun utama yang
 * boleh melewatinya lewat `actionOptional`, dan nilainya ditentukan pemanggil dari sesi di server, bukan dari kiriman browser.
 * Tindakan yang sudah tersimpan tidak pernah dihapus oleh kolom kosong.
 */
export async function updateItem(
  segment: Segment,
  id: string,
  patch: ItemPatch,
  who: string,
  expectedVersion: string,
  opts: { actionOptional?: boolean } = {},
): Promise<FollowupItem> {
  const snap = await readTracker({ fresh: true });
  const known = snap.items.find((i) => i.segment === segment && i.id === id);
  if (!known) throw new ValidationError("Item tidak ditemukan.");

  // Baca ulang baris yang akan diubah dan pastikan masih item yang sama.
  const range = `'${SHEET_TAB[segment]}'!A${known.row}:${LAST_COL_LETTER}${known.row}`;
  const fresh = await call<{ values?: unknown[][] }>(
    `/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`,
  );
  const cells = fresh.values?.[0] ?? [];
  const current = parseRow(segment, known.row, cells);
  if (current.id !== id) throw new ConflictError("Baris di database sudah bergeser. Muat ulang halaman.");
  if (current.updatedAt !== expectedVersion) throw new ConflictError("Item ini baru saja diubah orang lain. Data terbaru sudah dimuat.");

  const next = { ...current } as unknown as Record<string, unknown>;
  const before = current as unknown as Record<string, unknown>;
  const changed: (keyof ItemPatch)[] = [];
  for (const key of Object.keys(patch) as (keyof ItemPatch)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    // Kolom Tindakan yang dikosongkan akun utama = tidak diubah, bukan perintah menghapus catatan lama.
    if (key === "action" && opts.actionOptional && !hasText(value)) continue;
    if (before[key] !== value) {
      next[key] = value;
      changed.push(key);
    }
  }
  if (!changed.length) return current;
  if (changed.includes("category") && !categoriesFor(segment).includes(String(next.category))) {
    throw new ValidationError("Kategori tidak sesuai dengan segmen ini.");
  }

  // Form tindak lanjut: status akhir harus On Progress (Dalam proses) atau Closed (Selesai), dan Tindakan harus terisi
  // kecuali untuk akun utama. Dijaga di server, bukan hanya di tombol.
  if (changed.includes("status") || changed.includes("action")) {
    if (!opts.actionOptional && !hasText(next.action)) throw new ValidationError("Isi Tindakan dulu sebelum menyimpan.");
    if (changed.includes("status") && next.status !== "Dalam proses" && next.status !== "Selesai") {
      throw new ValidationError("Pilih status On Progress atau Closed.");
    }
  }

  // Aturan turunan: selesai otomatis memberi tanggal selesai; kembali ke status terbuka mengosongkannya.
  const closed = next.status === "Selesai" || next.status === "Tidak perlu tindak lanjut";
  if (changed.includes("status") && !changed.includes("done")) {
    if (closed && !next.done) {
      next.done = todayWib();
      changed.push("done");
    } else if (!closed && next.done) {
      next.done = "";
      changed.push("done");
    }
  }

  const stamp = stampWib();
  const lines = changed.map((k) => `${stamp} · ${who} · ${FIELD_LABEL[k]}: ${shortVal(before[k])} → ${shortVal(next[k])}`);
  let history = [current.history, ...lines].filter(Boolean).join("\n");
  const kept = history.split("\n");
  if (kept.length > 30) history = kept.slice(-30).join("\n");
  if (history.length > 8000) history = history.slice(-8000);

  const version = new Date().toISOString();
  const writes: CellWrite[] = [];
  const w = (col: (typeof COLS)[number], value: string | number | boolean, formula = false) =>
    writes.push({ segment, row: known.row, col, value, formula });
  for (const k of changed) {
    switch (k) {
      case "status": w("Status", String(next.status)); break;
      case "pic": w("PIC", String(next.pic)); break;
      case "action": w("Tindakan Follow Up", String(next.action)); break;
      // Target kosong = kembali ke rumus bawaan (tanggal survei + 3, 14, atau 30 hari menurut prioritas).
      case "target":
        if (next.target) w("Target Selesai", isoToSerial(String(next.target)));
        else w("Target Selesai", targetFormula(known.row), true);
        break;
      case "done": w("Tanggal Selesai", next.done ? isoToSerial(String(next.done)) : ""); break;
      case "contacted": w("Pelanggan Dihubungi", Boolean(next.contacted)); break;
      case "klass": w("Klasifikasi", String(next.klass)); break;
      case "priority": w("Prioritas", String(next.priority)); break;
      case "category": w("Kategori Isu", String(next.category)); break;
    }
  }
  w("Diubah Oleh", who);
  w("Terakhir Diubah", version);
  w("Riwayat Perubahan", history);
  await writeCells(writes);

  // Baca ulang baris agar tampilan memakai nilai akhir sheet (termasuk hasil rumus Target Selesai).
  const after = await call<{ values?: unknown[][] }>(
    `/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`,
  );
  return parseRow(segment, known.row, after.values?.[0] ?? []);
}

/* ---------- ubah banyak item sekaligus (paket laporan cabang) ---------- */

export interface BulkChange {
  id: string;
  status?: Status;
  pic?: string;
  action?: string;
  /** "" = kosongkan tanggal selesai. */
  done?: string;
  /** Baris evidence ("Judul | tautan") yang ditambahkan; tidak pernah menimpa evidence lama. */
  evidenceLines?: string[];
}

/** Nilai sebelum diubah; cukup untuk mengembalikan item bila unggahan dibatalkan. */
export interface BulkBefore {
  status: string;
  pic: string;
  action: string;
  done: string;
}

export interface BulkApplied {
  id: string;
  row: number;
  before: BulkBefore;
}

export interface BulkResult {
  /** Nilai "Terakhir Diubah" yang ditulis ke semua baris yang berubah. */
  version: string;
  applied: BulkApplied[];
  skipped: { id: string; reason: string }[];
}

const WRITE_CHUNK = 1200; // sel per permintaan tulis

async function writeInChunks(writes: CellWrite[]): Promise<void> {
  for (let i = 0; i < writes.length; i += WRITE_CHUNK) await writeCells(writes.slice(i, i + WRITE_CHUNK));
}

const isClosedStatus = (s: string) => s === "Selesai" || s === "Tidak perlu tindak lanjut";

function appendHistory(current: string, lines: string[]): string {
  let history = [current, ...lines].filter(Boolean).join("\n");
  const kept = history.split("\n");
  if (kept.length > 30) history = kept.slice(-30).join("\n");
  if (history.length > 8000) history = history.slice(-8000);
  return history;
}

/**
 * Ubah banyak baris (B2C dan B2B sekaligus) dengan satu pembacaan dan sedikit penulisan berkelompok (kuota Google
 * 60 tulis per menit, jadi tidak boleh satu panggilan per item). Hanya kolom yang benar-benar berbeda yang ditulis;
 * baris yang tidak berubah dilewati. Setiap baris mencatat riwayat berawalan [tag] supaya asal perubahan bisa ditelusuri.
 */
export async function bulkUpdate(changes: BulkChange[], who: string, tag: string): Promise<BulkResult> {
  const snap = await readTracker({ fresh: true });
  const byId = new Map(snap.items.map((i) => [i.id, i]));
  const version = new Date().toISOString();
  const stamp = stampWib();
  const writes: CellWrite[] = [];
  const applied: BulkApplied[] = [];
  const skipped: { id: string; reason: string }[] = [];

  for (const ch of changes) {
    const cur = byId.get(ch.id);
    if (!cur) {
      skipped.push({ id: ch.id, reason: "Item tidak ditemukan di tracker." });
      continue;
    }
    const lines: string[] = [];
    const w = (col: (typeof COLS)[number], value: string | number | boolean) => writes.push({ segment: cur.segment, row: cur.row, col, value });
    const next = { status: cur.status as string, pic: cur.pic, action: cur.action, done: cur.done };
    if (ch.status !== undefined && ch.status !== cur.status) next.status = ch.status;
    if (ch.pic !== undefined && ch.pic !== cur.pic) next.pic = ch.pic;
    if (ch.action !== undefined && ch.action !== cur.action) next.action = ch.action;
    if (ch.done !== undefined && ch.done !== cur.done) next.done = ch.done;
    // Aturan turunan sama dengan updateItem: selesai memberi tanggal selesai, kembali terbuka mengosongkannya.
    if (next.status !== cur.status && ch.done === undefined) {
      if (isClosedStatus(next.status) && !next.done) next.done = todayWib();
      else if (!isClosedStatus(next.status) && next.done) next.done = "";
    }

    if (next.status !== cur.status) {
      w("Status", next.status);
      lines.push(`Status: ${shortVal(cur.status)} → ${shortVal(next.status)}`);
    }
    if (next.pic !== cur.pic) {
      w("PIC", next.pic);
      lines.push(`PIC: ${shortVal(cur.pic)} → ${shortVal(next.pic)}`);
    }
    if (next.action !== cur.action) {
      w("Tindakan Follow Up", next.action);
      lines.push(`Tindakan: ${shortVal(cur.action)} → ${shortVal(next.action)}`);
    }
    if (next.done !== cur.done) {
      w("Tanggal Selesai", next.done ? isoToSerial(next.done) : "");
      lines.push(`Selesai: ${shortVal(cur.done)} → ${shortVal(next.done)}`);
    }
    const newEvidence = (ch.evidenceLines ?? []).filter((l) => l && !cur.evidence.includes(l));
    if (newEvidence.length) {
      const merged = mergeEvidence(cur.evidence, newEvidence);
      if (merged) {
        w("Link Evidence", merged);
        lines.push(`Evidence ditambahkan: ${newEvidence.length} berkas`);
      } else {
        lines.push("Evidence tidak ditambahkan: batas evidence case ini sudah tercapai");
      }
    }
    if (!lines.length) continue;

    w("Diubah Oleh", who);
    w("Terakhir Diubah", version);
    w("Riwayat Perubahan", appendHistory(cur.history, lines.map((l) => `${stamp} · ${who} · [${tag}] ${l}`)));
    applied.push({ id: cur.id, row: cur.row, before: { status: cur.status, pic: cur.pic, action: cur.action, done: cur.done } });
  }

  await writeInChunks(writes);
  return { version, applied, skipped };
}

export interface RestoreEntry {
  id: string;
  before: BulkBefore;
  /** "Terakhir Diubah" yang ditulis unggahan; bila baris sudah diubah lagi sesudahnya, baris itu tidak disentuh. */
  version: string;
}

/** Kembalikan item ke nilai sebelum unggahan. Item yang sudah diubah orang lain sesudahnya dilewati, bukan ditimpa. */
export async function bulkRestore(entries: RestoreEntry[], who: string, tag: string): Promise<{ restored: number; skipped: { id: string; reason: string }[] }> {
  const snap = await readTracker({ fresh: true });
  const byId = new Map(snap.items.map((i) => [i.id, i]));
  const version = new Date().toISOString();
  const stamp = stampWib();
  const writes: CellWrite[] = [];
  const skipped: { id: string; reason: string }[] = [];
  let restored = 0;

  for (const e of entries) {
    const cur = byId.get(e.id);
    if (!cur) {
      skipped.push({ id: e.id, reason: "Item tidak ditemukan." });
      continue;
    }
    if (cur.updatedAt !== e.version) {
      skipped.push({ id: e.id, reason: "Sudah diubah lagi setelah unggahan." });
      continue;
    }
    const w = (col: (typeof COLS)[number], value: string | number | boolean) => writes.push({ segment: cur.segment, row: cur.row, col, value });
    w("Status", e.before.status);
    w("PIC", e.before.pic);
    w("Tindakan Follow Up", e.before.action);
    w("Tanggal Selesai", e.before.done ? isoToSerial(e.before.done) : "");
    w("Diubah Oleh", who);
    w("Terakhir Diubah", version);
    w("Riwayat Perubahan", appendHistory(cur.history, [`${stamp} · ${who} · [${tag}] Unggahan dibatalkan: status kembali ke ${shortVal(e.before.status)}`]));
    restored++;
  }
  await writeInChunks(writes);
  return { restored, skipped };
}

/* ---------- penataan sheet (sekali jalan, idempotent) ---------- */

export interface MigrateReport {
  headers: boolean;
  rekapFormulas: number;
  conditionalRules: number;
  filters: number;
}

export async function ensureSchema(): Promise<MigrateReport> {
  const report: MigrateReport = { headers: false, rekapFormulas: 0, conditionalRules: 0, filters: 0 };
  const meta = await call<{
    sheets: {
      properties: { sheetId: number; title: string };
      conditionalFormats?: { ranges: { sheetId: number; startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number }[] }[];
      basicFilter?: { range: Record<string, number>; [k: string]: unknown };
    }[];
  }>("?fields=sheets(properties(sheetId,title),conditionalFormats,basicFilter)");

  const requests: unknown[] = [];
  const headerWrites: { range: string; values: string[][] }[] = [];

  for (const seg of ["b2c", "b2b"] as const) {
    const sheet = meta.sheets.find((s) => s.properties.title === SHEET_TAB[seg]);
    if (!sheet) throw new Error(`Tab "${SHEET_TAB[seg]}" tidak ada di sheet tracker.`);
    const sheetId = sheet.properties.sheetId;

    const head = await call<{ values?: string[][] }>(`/values/${encodeURIComponent(`'${SHEET_TAB[seg]}'!S2:${LAST_COL_LETTER}2`)}`);
    if ((head.values?.[0]?.[0] ?? "") !== "ID Respons" || (head.values?.[0]?.[COL["Link Evidence"] - COL["ID Respons"]] ?? "") !== "Link Evidence") {
      report.headers = true;
      headerWrites.push({ range: `'${SHEET_TAB[seg]}'!S2:${LAST_COL_LETTER}2`, values: [COLS.slice(COL["ID Respons"]) as unknown as string[]] });
      requests.push({
        copyPaste: {
          source: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 17, endColumnIndex: 18 },
          destination: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 18, endColumnIndex: COLS.length },
          pasteType: "PASTE_FORMAT",
        },
      });
      // Sel isi di kolom baru memakai format baris contoh (teks, rata atas) untuk seluruh area tabel.
      requests.push({
        copyPaste: {
          source: { sheetId, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 17, endColumnIndex: 18 },
          destination: { sheetId, startRowIndex: 2, endRowIndex: MAX_ROWS, startColumnIndex: 18, endColumnIndex: COLS.length },
          pasteType: "PASTE_FORMAT",
        },
      });
      const widths: [number, number][] = [[18, 130], [19, 150], [20, 110], [21, 170], [22, 320], [23, 220], [24, 340]];
      for (const [i, px] of widths) {
        requests.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } });
      }
    }

    // Aturan format bersyarat yang berhenti di baris 200 diperpanjang agar baris baru ikut diwarnai.
    (sheet.conditionalFormats ?? []).forEach((rule, index) => {
      if (!rule.ranges.some((r) => r.endRowIndex === 200)) return;
      report.conditionalRules++;
      requests.push({
        updateConditionalFormatRule: {
          sheetId,
          index,
          rule: { ...rule, ranges: rule.ranges.map((r) => (r.endRowIndex === 200 ? { ...r, endRowIndex: MAX_ROWS } : r)) },
        },
      });
    });

    // Filter otomatis diperluas ke seluruh tabel dan kolom baru.
    if (sheet.basicFilter) {
      const r = sheet.basicFilter.range;
      if (r.endRowIndex !== undefined || (r.endColumnIndex ?? 0) < COLS.length) {
        report.filters++;
        const { endRowIndex: _drop, ...rest } = r;
        void _drop;
        requests.push({ setBasicFilter: { filter: { ...sheet.basicFilter, range: { ...rest, endColumnIndex: COLS.length } } } });
      }
    }
  }

  // Rumus tab Rekap menghitung sampai baris 200; perpanjang agar semua item terhitung.
  const rekap = await call<{ values?: string[][] }>(`/values/${encodeURIComponent(`'${REKAP_TAB}'!A1:H80`)}?valueRenderOption=FORMULA`);
  const rekapWrites: { range: string; values: string[][] }[] = [];
  (rekap.values ?? []).forEach((row, ri) => {
    row.forEach((cell, ci) => {
      if (typeof cell !== "string" || !cell.startsWith("=") || !/\$?[A-Z]+\$?3:\$?[A-Z]+\$?200\b/.test(cell)) return;
      report.rekapFormulas++;
      rekapWrites.push({
        range: `'${REKAP_TAB}'!${String.fromCharCode(65 + ci)}${ri + 1}`,
        values: [[cell.replace(/(\$?[A-Z]+\$?3:\$?[A-Z]+\$?)200\b/g, `$1${MAX_ROWS}`)]],
      });
    });
  });

  if (requests.length) await call(":batchUpdate", { method: "POST", body: { requests } });
  const data = [...headerWrites, ...rekapWrites];
  if (data.length) await call("/values:batchUpdate", { method: "POST", body: { valueInputOption: "USER_ENTERED", data } });

  // Blok "Kategori isu" di Rekap memakai daftar lama (Petugas & Penjemputan, dst.). Ganti dengan bagian kuesioner.
  const rekapSheet = meta.sheets.find((s) => s.properties.title === REKAP_TAB);
  if (rekapSheet) {
    const probe = await call<{ values?: string[][] }>(`/values/${encodeURIComponent(`'${REKAP_TAB}'!A14`)}`);
    if ((probe.values?.[0]?.[0] ?? "") === "Petugas & Penjemputan") {
      const sheetId = rekapSheet.properties.sheetId;
      const labels = ALL_CATEGORIES;
      const oldRows = 9; // baris 14 sampai 22 pada blok lama
      const extra = labels.length - oldRows;
      if (extra > 0) {
        // Sisipkan baris sebelum baris kosong di bawah blok; blok "Per bandara" bergeser turun bersama rumusnya.
        await call(":batchUpdate", {
          method: "POST",
          body: { requests: [{ insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: 22, endIndex: 22 + extra }, inheritFromBefore: true } }] },
        });
      }
      const values = labels.map((label, i) => {
        const r = 14 + i;
        return [label, `=COUNTIF(B2C!F3:F${MAX_ROWS},A${r})`, `=COUNTIF(B2B!F3:F${MAX_ROWS},A${r})`, `=B${r}+C${r}`];
      });
      await call(`/values/${encodeURIComponent(`'${REKAP_TAB}'!A14:D${13 + labels.length}`)}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: { range: `'${REKAP_TAB}'!A14:D${13 + labels.length}`, majorDimension: "ROWS", values },
      });
      report.rekapFormulas += labels.length;
    }
  }
  clearTrackerCache();
  return report;
}

/** Batas isi sel "Link Evidence" per case: menjaga Supabase tetap ringan dan sel di bawah batas Google (50.000 karakter). */
export const EVIDENCE_CELL_MAX_LINES = 20;
export const EVIDENCE_CELL_MAX_CHARS = 20_000;

/** Gabungkan baris evidence baru ke sel yang ada; null bila hasilnya melewati batas per case. */
export function mergeEvidence(current: string, add: string[]): string | null {
  const all = [current, ...add].filter(Boolean).join("\n");
  const count = all ? all.split("\n").filter(Boolean).length : 0;
  return count > EVIDENCE_CELL_MAX_LINES || all.length > EVIDENCE_CELL_MAX_CHARS ? null : all;
}

/** Tambahkan tautan evidence ke baris item (menambah, tidak pernah menimpa evidence yang sudah ada). */
export async function addEvidence(segment: Segment, id: string, entries: EvidenceEntry[], who: string): Promise<FollowupItem> {
  if (!entries.length) throw new ValidationError("Tidak ada evidence untuk disimpan.");
  const snap = await readTracker({ fresh: true });
  const known = snap.items.find((i) => i.segment === segment && i.id === id);
  if (!known) throw new ValidationError("Item tidak ditemukan.");
  const range = `'${SHEET_TAB[segment]}'!A${known.row}:${LAST_COL_LETTER}${known.row}`;
  const read = () =>
    call<{ values?: unknown[][] }>(`/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  const current = parseRow(segment, known.row, (await read()).values?.[0] ?? []);
  if (current.id !== id) throw new ConflictError("Baris di database sudah bergeser. Muat ulang halaman.");

  const oneLine = (s: string) => s.replace(/[\r\n|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
  const lines = entries.map((e) => `${oneLine(e.title)}${EVIDENCE_SEP}${e.url}`);
  const stamp = stampWib();
  const historyLines = entries.map((e) => `${stamp} · ${who} · Evidence ditambahkan: ${oneLine(e.title)}`);
  let history = [current.history, ...historyLines].filter(Boolean).join("\n");
  const kept = history.split("\n");
  if (kept.length > 30) history = kept.slice(-30).join("\n");
  if (history.length > 8000) history = history.slice(-8000);

  const merged = mergeEvidence(current.evidence, lines);
  if (!merged) {
    throw new ValidationError(`Evidence case ini sudah mencapai batas (maksimal ${EVIDENCE_CELL_MAX_LINES} berkas per case). Hubungi admin bila perlu menambah.`);
  }
  await writeCells([
    { segment, row: known.row, col: "Link Evidence", value: merged },
    { segment, row: known.row, col: "Riwayat Perubahan", value: history },
    { segment, row: known.row, col: "Diubah Oleh", value: who },
    { segment, row: known.row, col: "Terakhir Diubah", value: new Date().toISOString() },
  ]);
  return parseRow(segment, known.row, (await read()).values?.[0] ?? []);
}

export const nextId = (segment: Segment, items: { segment: Segment; id: string }[]): (() => string) => {
  let max = 0;
  for (const i of items) {
    if (i.segment !== segment) continue;
    const m = i.id.match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return () => `${SEGMENT_PREFIX[segment]}-${String(++max).padStart(3, "0")}`;
};
