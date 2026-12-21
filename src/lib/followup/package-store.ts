/**
 * Penyimpanan paket laporan cabang di sheet tracker (dua tab baru: "Paket" dan "Unggahan").
 * Tab B2C dan Rekap tidak diubah strukturnya. Tab baru hanya dibuat saat paket pertama dibuat (ensureTabs);
 * membaca saat tab belum ada mengembalikan daftar kosong dan tidak menulis apa pun.
 * Semua nilai ditulis RAW. Isi panjang (daftar ID, data pembatalan) dipecah ke beberapa kolom karena batas 50.000 karakter per sel.
 */
import { call } from "./tracker";
import type { PackageRecord, UploadRecord } from "./package-core";

const PAKET_TAB = process.env.TRACKER_TAB_PAKET?.trim() || "Paket";
const UNGGAHAN_TAB = process.env.TRACKER_TAB_UNGGAHAN?.trim() || "Unggahan";
const CHUNK = 40_000;
const MAX_CHUNKS = 20;

const PAKET_HEAD = ["Kode Paket", "Cabang", "Kategori", "Survei Dari", "Survei Sampai", "Dibuat", "Dibuat Oleh", "Jumlah Case", "Dihapus", "Daftar ID (dipecah ke kolom berikutnya bila panjang)"];
const UNGGAHAN_HEAD = ["ID Unggahan", "Kode Paket", "Waktu", "Oleh", "Cara", "Ringkasan", "Jumlah Diubah", "Dibatalkan", "Versi", "Data pembatalan (JSON, dipecah ke kolom berikutnya)"];

const FIRST_CHUNK_COL = 9; // kolom J

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const colLetter = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function chunks(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += CHUNK) out.push(text.slice(i, i + CHUNK));
  if (out.length > MAX_CHUNKS) throw new Error("Data paket terlalu besar untuk disimpan. Pecah menjadi paket yang lebih kecil.");
  return out;
}

export interface StoredPackage extends PackageRecord {
  row: number;
}
export interface StoredUpload extends UploadRecord {
  row: number;
}

const g = globalThis as unknown as { __followupPkgCache?: { at: number; packages: StoredPackage[]; uploads: StoredUpload[] } };
const TTL_MS = 10_000;
export const clearPackageCache = () => {
  g.__followupPkgCache = undefined;
};

async function readTab(tab: string): Promise<unknown[][] | null> {
  try {
    const res = await call<{ values?: unknown[][] }>(`/values/${encodeURIComponent(`'${tab}'!A2:AZ`)}?valueRenderOption=UNFORMATTED_VALUE`);
    return res.values ?? [];
  } catch (err) {
    // Tab belum dibuat: Sheets membalas 400. Bukan galat bagi pengguna.
    if (err instanceof Error && /\b400\b/.test(err.message)) return null;
    throw err;
  }
}

export async function readPackages(opts: { fresh?: boolean } = {}): Promise<{ packages: StoredPackage[]; uploads: StoredUpload[] }> {
  const cached = g.__followupPkgCache;
  if (!opts.fresh && cached && Date.now() - cached.at < TTL_MS) return cached;

  const [pRows, uRows] = await Promise.all([readTab(PAKET_TAB), readTab(UNGGAHAN_TAB)]);
  const packages: StoredPackage[] = [];
  (pRows ?? []).forEach((c, i) => {
    const code = str(c[0]).trim();
    if (!code) return;
    const ids = c
      .slice(FIRST_CHUNK_COL)
      .map(str)
      .join("")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    packages.push({
      row: i + 2,
      code,
      station: str(c[1]),
      category: str(c[2]),
      from: str(c[3]),
      to: str(c[4]),
      createdAt: str(c[5]),
      createdBy: str(c[6]),
      deletedAt: str(c[8]),
      ids,
    });
  });
  const uploads: StoredUpload[] = [];
  (uRows ?? []).forEach((c, i) => {
    const id = str(c[0]).trim();
    if (!id) return;
    let undo: UploadRecord["undo"] = [];
    try {
      const raw = c.slice(FIRST_CHUNK_COL).map(str).join("");
      if (raw) undo = (JSON.parse(raw) as [string, string, string, string, string][]).map(([uid, status, pic, action, done]) => ({ id: uid, before: { status, pic, action, done } }));
    } catch {
      undo = []; // data pembatalan rusak: unggahan tetap tercatat, tidak bisa dibatalkan
    }
    uploads.push({
      row: i + 2,
      id,
      code: str(c[1]),
      at: str(c[2]),
      by: str(c[3]),
      mode: str(c[4]),
      summary: str(c[5]),
      changed: Number(c[6]) || 0,
      undoneAt: str(c[7]),
      version: str(c[8]),
      undo,
    });
  });
  const out = { at: Date.now(), packages, uploads };
  g.__followupPkgCache = out;
  return out;
}

/** Buat tab Paket dan Unggahan bila belum ada (idempotent). Dipanggil hanya saat pengguna membuat paket. */
export async function ensureTabs(): Promise<{ created: string[] }> {
  const meta = await call<{ sheets: { properties: { title: string } }[] }>("?fields=sheets.properties.title");
  const have = new Set(meta.sheets.map((s) => s.properties.title));
  const want: [string, string[]][] = [
    [PAKET_TAB, PAKET_HEAD],
    [UNGGAHAN_TAB, UNGGAHAN_HEAD],
  ];
  const created: string[] = [];
  const requests = want.filter(([t]) => !have.has(t)).map(([title]) => {
    created.push(title);
    return { addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } };
  });
  if (requests.length) await call(":batchUpdate", { method: "POST", body: { requests } });
  for (const [title, head] of want) {
    if (!created.includes(title)) continue;
    const range = `'${title}'!A1:${colLetter(head.length - 1)}1`;
    await call(`/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: "PUT", body: { range, majorDimension: "ROWS", values: [head] } });
  }
  clearPackageCache();
  return { created };
}

async function append(tab: string, rows: (string | number)[][]): Promise<void> {
  if (!rows.length) return;
  await call(`/values/${encodeURIComponent(`'${tab}'!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    body: { majorDimension: "ROWS", values: rows },
  });
  clearPackageCache();
}

export async function savePackages(list: PackageRecord[]): Promise<void> {
  await ensureTabs();
  await append(
    PAKET_TAB,
    list.map((p) => [p.code, p.station, p.category, p.from, p.to, p.createdAt, p.createdBy, p.ids.length, p.deletedAt, ...chunks(p.ids.join(","))]),
  );
}

export async function saveUpload(u: UploadRecord): Promise<void> {
  await ensureTabs();
  const json = JSON.stringify(u.undo.map((e) => [e.id, e.before.status, e.before.pic, e.before.action, e.before.done]));
  await append(UNGGAHAN_TAB, [[u.id, u.code, u.at, u.by, u.mode, u.summary, u.changed, u.undoneAt, u.version, ...chunks(u.undo.length ? json : "")]]);
}

async function setCell(tab: string, col: number, row: number, value: string): Promise<void> {
  const range = `'${tab}'!${colLetter(col)}${row}`;
  await call(`/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: "PUT", body: { range, majorDimension: "ROWS", values: [[value]] } });
  clearPackageCache();
}

export const markPackageDeleted = (row: number, at: string) => setCell(PAKET_TAB, 8, row, at);
export const markUploadUndone = (row: number, at: string) => setCell(UNGGAHAN_TAB, 7, row, at);
