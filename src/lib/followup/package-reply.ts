/**
 * Membaca balasan cabang dari berkas Excel/CSV. Cabang boleh mengirim template aslinya, file Excel buatan sendiri yang
 * memuat kolom ID, atau tabel apa saja yang berisi ID case. Isi sel hanya dibaca sebagai teks; tidak ada rumus yang dievaluasi.
 */
import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { extractTextItems, getDocumentProxy } from "unpdf";
import { PKG_PATTERN, parseReplyDate, rowsFromText, type ReplyRow } from "./package-core";
import { ID_PATTERN } from "./types";

export const REPLY_MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 5000;
const SCAN_HEAD = 40;

export interface ParsedReply {
  rows: ReplyRow[];
  /** Kode paket yang tercantum di berkas (template asli memuatnya), bila ada. */
  code: string | null;
  /** "tabel" = kolom dikenali dari judul; "pindai" = ID dicari di seluruh sel. */
  how: "tabel" | "pindai";
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((r) => r.text ?? "").join("");
    if ("result" in o && o.result !== undefined && o.result !== null) return cellText(o.result as ExcelJS.CellValue);
    if (typeof o.text === "string") return o.text;
    if (typeof o.hyperlink === "string") return o.hyperlink;
    return "";
  }
  return String(v);
}

const rawCell = (v: ExcelJS.CellValue): unknown => (v instanceof Date ? v : typeof v === "number" ? v : cellText(v));

type Field = "id" | "status" | "action" | "done" | "pic";
const HEADER_RULES: [Field, RegExp][] = [
  ["id", /^(id( case)?|id submission id|submission id|id feedback|no id|kode case)$|^id /],
  ["done", /tanggal selesai|tgl selesai|selesai pada|date done|completion date|tanggal penyelesaian/],
  ["pic", /\bpic\b|penanggung jawab|petugas/],
  ["action", /tindakan|tindak lanjut cabang|aksi|action|penanganan|keterangan|progress report|update/],
  ["status", /^status|status (case|tindak lanjut|penanganan)|^state$/],
];

function mapHeader(cells: string[]): Partial<Record<Field, number>> | null {
  const map: Partial<Record<Field, number>> = {};
  cells.forEach((raw, c) => {
    const h = norm(raw);
    if (!h) return;
    for (const [field, re] of HEADER_RULES) {
      if (map[field] === undefined && re.test(h)) {
        map[field] = c;
        break;
      }
    }
  });
  return map.id !== undefined && (map.status !== undefined || map.action !== undefined) ? map : null;
}

const unxml = (v: string) =>
  v.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/**
 * Pengaman zip-bomb (temuan audit L2): berkas .xlsx/.docx dibatasi ukuran TERURAI, bukan hanya ukuran terkompresi.
 * Ukuran terurai dibaca dari direktori zip (tanpa mengurai isinya).
 */
const UNZIPPED_MAX_TOTAL = 30 * 1024 * 1024;
const UNZIPPED_MAX_ENTRY = 20 * 1024 * 1024;
const UNZIPPED_MAX_ENTRIES = 2000;
async function assertZipSafe(bytes: Uint8Array): Promise<JSZip> {
  const zip = await JSZip.loadAsync(bytes);
  let total = 0;
  let n = 0;
  for (const entry of Object.values(zip.files)) {
    n++;
    const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    total += size;
    if (size > UNZIPPED_MAX_ENTRY || total > UNZIPPED_MAX_TOTAL || n > UNZIPPED_MAX_ENTRIES) throw new Error("Berkas terlalu besar setelah diurai.");
  }
  return zip;
}

/** Baca tabel dari .docx (form Word): tiap baris tabel menjadi satu baris sel teks. Tidak ada makro atau rumus yang dijalankan. */
async function docxGrid(bytes: Uint8Array): Promise<ExcelJS.CellValue[][]> {
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error("bukan docx");
  const zip = await assertZipSafe(bytes);
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error("bukan docx");
  const xml = await entry.async("string");
  if (xml.length > 20 * 1024 * 1024) throw new Error("terlalu besar");
  const grid: ExcelJS.CellValue[][] = [];
  for (const tr of xml.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? []) {
    const cells = (tr.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).map((tc) =>
      (tc.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [])
        .map((p) => unxml((p.match(/<w:t(?: [^>]*)?>[\s\S]*?<\/w:t>/g) ?? []).join("")))
        .filter(Boolean)
        .join(" ")
        .trim(),
    );
    if (cells.length) grid.push(cells);
    if (grid.length > MAX_ROWS + SCAN_HEAD) break;
  }
  // Teks di luar tabel (mis. kode paket di judul) ikut sebagai satu baris di awal.
  const head = unxml((xml.split("<w:tbl>")[0].match(/<w:t(?: [^>]*)?>[\s\S]*?<\/w:t>/g) ?? []).join(" "));
  return [[head], ...grid];
}

/**
 * Baca teks dari PDF yang punya lapisan teks (hasil cetak/ekspor Word atau Excel). Item teks dikelompokkan per baris
 * menurut posisi vertikalnya, lalu diurutkan dari kiri ke kanan. PDF hasil scan atau foto tidak punya teks dan ditolak.
 */
export async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw new Error("bukan pdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  if (doc.numPages > 60) throw new Error("PDF terlalu panjang (maksimal 60 halaman).");
  const { items } = await extractTextItems(doc);
  const lines: string[] = [];
  for (const page of items) {
    const rows: { y: number; cells: { x: number; str: string }[] }[] = [];
    for (const it of page) {
      if (!it.str.trim()) continue;
      const row = rows.find((r) => Math.abs(r.y - it.y) <= 3);
      if (row) row.cells.push({ x: it.x, str: it.str });
      else rows.push({ y: it.y, cells: [{ x: it.x, str: it.str }] });
    }
    rows.sort((a, b) => b.y - a.y); // koordinat PDF: y besar = di atas
    for (const r of rows) lines.push(r.cells.sort((a, b) => a.x - b.x).map((c) => c.str.trim()).join(" "));
    if (lines.length > MAX_ROWS * 4) break;
  }
  return lines;
}

export async function parseReplyFile(name: string, bytes: Uint8Array): Promise<ParsedReply> {
  if (bytes.byteLength > REPLY_MAX_BYTES) throw new Error("Berkas balasan terlalu besar (maksimal 2 MB).");
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (ext === "pdf") {
    let lines: string[];
    try {
      lines = await pdfLines(bytes);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("PDF terlalu")) throw err;
      throw new Error("Berkas tidak bisa dibaca. Pastikan file tidak rusak dan tidak diberi kata sandi.");
    }
    const text = lines.join("\n");
    if (!text.trim()) throw new Error("PDF ini tidak memuat teks (mungkin hasil scan atau foto). Gunakan PDF hasil cetak dari Word/Excel, atau unggah Excel/Word.");
    const m = text.match(/PKT-[A-Z0-9]{6}/);
    return { rows: rowsFromText(text).slice(0, MAX_ROWS), code: m && PKG_PATTERN.test(m[0]) ? m[0] : null, how: "pindai" };
  }
  const wb = new ExcelJS.Workbook();
  let docx: ExcelJS.CellValue[][] | null = null;
  try {
    if (ext === "docx") {
      docx = await docxGrid(bytes);
    } else if (ext === "csv") {
      const ws = await wb.csv.read(Readable.from(Buffer.from(bytes)));
      void ws;
    } else if (ext === "xlsx") {
      if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error("bukan xlsx");
      await assertZipSafe(bytes);
      await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
    } else {
      throw new Error("Format berkas balasan harus .xlsx, .docx, .pdf, atau .csv.");
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Format berkas")) throw err;
    if (err instanceof Error && err.message.startsWith("Berkas terlalu besar")) throw err;
    throw new Error("Berkas tidak bisa dibaca. Pastikan file tidak rusak dan tidak diberi kata sandi.");
  }

  let code: string | null = null;
  let how: ParsedReply["how"] = "pindai";
  const rows: ReplyRow[] = [];
  const idRe = /\bB2[CB]-\d{1,6}\b/;

  const grids: ExcelJS.CellValue[][][] = docx ? [docx] : wb.worksheets.map((ws) => {
    const g: ExcelJS.CellValue[][] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n > MAX_ROWS + SCAN_HEAD) return;
      const cells: ExcelJS.CellValue[] = [];
      row.eachCell({ includeEmpty: true }, (cell, c) => (cells[c - 1] = cell.value));
      g[n - 1] = cells;
    });
    return g;
  });

  for (const grid of grids) {

    // Kode paket di bagian atas lembar.
    for (let r = 0; r < Math.min(grid.length, SCAN_HEAD) && !code; r++) {
      for (const v of grid[r] ?? []) {
        const m = cellText(v).match(/PKT-[A-Z0-9]{6}/);
        if (m && PKG_PATTERN.test(m[0])) {
          code = m[0];
          break;
        }
      }
    }

    let headerAt = -1;
    let map: Partial<Record<Field, number>> | null = null;
    for (let r = 0; r < Math.min(grid.length, SCAN_HEAD); r++) {
      const m = grid[r] ? mapHeader((grid[r] ?? []).map((v) => cellText(v))) : null;
      if (m) {
        headerAt = r;
        map = m;
        break;
      }
    }

    if (map && headerAt >= 0) {
      how = "tabel";
      for (let r = headerAt + 1; r < grid.length && rows.length < MAX_ROWS; r++) {
        const row = grid[r];
        if (!row) continue;
        const id = cellText(row[map.id!]).trim();
        if (!ID_PATTERN.test(id)) continue;
        const get = (f: Field) => (map![f] === undefined ? "" : cellText(row[map![f]!]).trim());
        const doneRaw = map.done === undefined ? "" : rawCell(row[map.done]);
        rows.push({ id, status: get("status"), action: get("action"), pic: get("pic"), done: parseReplyDate(doneRaw) });
      }
    } else {
      // Tanpa judul kolom yang dikenali: cari ID di tiap sel, ambil teks lain di baris yang sama sebagai status/tindakan.
      for (let r = 0; r < grid.length && rows.length < MAX_ROWS; r++) {
        const row = grid[r];
        if (!row) continue;
        const texts = row.map((v) => cellText(v).trim());
        const idCell = texts.find((tx) => idRe.test(tx));
        if (!idCell) continue;
        const id = idCell.match(idRe)![0];
        if (!ID_PATTERN.test(id)) continue;
        const others = texts.filter((tx) => tx && tx !== idCell);
        const status = others.find((tx) => tx.length <= 40 && /selesai|done|close|proses|progress|tidak perlu|pemantauan/i.test(tx)) ?? "";
        const action = others.filter((tx) => tx !== status).sort((a, b) => b.length - a.length)[0] ?? "";
        rows.push({ id, status, action, pic: "", done: "" });
      }
    }
  }
  return { rows, code, how };
}
