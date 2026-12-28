/**
 * Export Excel daftar Tindak Lanjut (sesuai filter di layar). Data tracker ditambah kontak responden (nama, No. HP,
 * email) dari data survei. Nilai teks ditulis sebagai teks (bukan rumus), jadi isi yang diawali "=" tidak dijalankan Excel.
 */
import ExcelJS from "exceljs";
import { formatDate } from "../format";
import { SEGMENT_META } from "../survey-config";
import type { Contact } from "./candidates";
import type { FollowupItem } from "./types";

const FONT = "Arial";
const INK = "FF15191D";
const MUTED = "FF646A71";
const LINE = "FFE2E0D8";
const SUNKEN = "FFF3F2EE";

const border = { style: "thin" as const, color: { argb: LINE } };

/** Tanggal YYYY-MM-DD menjadi tanggal Excel sungguhan (bisa diurutkan dan difilter), kosong bila tidak valid. */
function dateCell(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

const todayJakarta = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());

const quoteOf = (i: FollowupItem) => i.quote.replace(/^\s*Pernyataan asli:\s*/i, "").trim();

interface Col {
  header: string;
  width: number;
  value: (i: FollowupItem, today: string, c?: Contact) => string | number | Date | null;
  date?: boolean;
}

const COLUMNS: Col[] = [
  { header: "ID Case", width: 18, value: (i) => i.id },
  { header: "Segmen", width: 10, value: (i) => SEGMENT_META[i.segment].label },
  { header: "Tanggal Survei", width: 14, value: (i) => dateCell(i.date), date: true },
  { header: "Bandara", width: 9, value: (i) => i.station },
  { header: "Nama Penumpang", width: 24, value: (_i, _t, c) => c?.name ?? "" },
  { header: "No. HP", width: 18, value: (_i, _t, c) => c?.phone ?? "" },
  { header: "Email", width: 26, value: (_i, _t, c) => c?.email ?? "" },
  { header: "Prioritas", width: 10, value: (i) => i.priority },
  { header: "Klasifikasi", width: 20, value: (i) => i.klass },
  { header: "Kategori Isu", width: 28, value: (i) => i.category },
  { header: "Ringkasan Feedback", width: 52, value: (i) => i.summary },
  { header: "Pernyataan Asli", width: 52, value: (i) => quoteOf(i) },
  { header: "Butir Skor 3 atau Kurang", width: 40, value: (i) => (i.lowItems && i.lowItems !== "Tidak ada" ? i.lowItems : "") },
  { header: "Skor Rekomendasi (0-10)", width: 12, value: (i) => i.nps },
  { header: "Layanan", width: 26, value: (i) => i.services },
  { header: "Kanal Reservasi", width: 20, value: (i) => i.channel },
  { header: "Nomor Penerbangan / Instansi", width: 26, value: (i) => i.context },
  { header: "Status", width: 22, value: (i) => i.status },
  { header: "PIC", width: 20, value: (i) => i.pic },
  { header: "Tindakan Follow Up", width: 48, value: (i) => i.action },
  { header: "Target Selesai", width: 14, value: (i) => dateCell(i.target), date: true },
  { header: "Tanggal Selesai", width: 14, value: (i) => dateCell(i.done), date: true },
  {
    header: "Keterlambatan (hari)",
    width: 13,
    value: (i, today) => {
      const closed = i.status === "Selesai" || i.status === "Tidak perlu tindak lanjut";
      const t = dateCell(i.target);
      const n = dateCell(today);
      if (closed || !t || !n) return null;
      const d = Math.round((n.getTime() - t.getTime()) / 86_400_000);
      return d > 0 ? d : null;
    },
  },
  { header: "Diubah Oleh", width: 18, value: (i) => i.updatedBy },
  { header: "Terakhir Diubah", width: 18, value: (i) => i.updatedAt },
  { header: "Link Evidence", width: 50, value: (i) => i.evidence },
];

export async function buildItemsExcel(items: FollowupItem[], contacts: Map<string, Contact> = new Map()): Promise<Buffer> {
  const today = todayJakarta();
  const wb = new ExcelJS.Workbook();
  wb.creator = "JOUMPA CSS SURVEY DASHBOARD";
  wb.created = new Date();
  const ws = wb.addWorksheet("Tindak Lanjut", { views: [{ state: "frozen", ySplit: 5, xSplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ width: c.width }));
  const last = COLUMNS.length;

  // Judul: 3 baris, 1 baris spasi, lalu judul tabel (baris 5), data mulai baris 6.
  const title = ws.getCell(1, 1);
  const segments = [...new Set(items.map((i) => i.segment))];
  const who = segments.length === 1 ? SEGMENT_META[segments[0]].audience : "Penumpang dan Mitra Bisnis";
  title.value = `Export Tindak Lanjut Feedback ${who} · JOUMPA CSS SURVEY DASHBOARD`;
  title.font = { name: FONT, size: 14, bold: true, color: { argb: INK } };
  ws.getCell(2, 1).value = `Data dibuat pada ${formatDate(today, true)}`;
  ws.getCell(3, 1).value = `${items.length} case (sesuai filter di layar)`;
  for (const r of [2, 3]) ws.getCell(r, 1).font = { name: FONT, size: 10, color: { argb: MUTED } };
  ws.getRow(4).height = 8;

  const head = ws.getRow(5);
  COLUMNS.forEach((c, k) => {
    const cell = head.getCell(k + 1);
    cell.value = c.header;
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INK } };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = { top: border, bottom: border, left: border, right: border };
  });
  head.height = 30;

  items.forEach((it, n) => {
    const row = ws.getRow(6 + n);
    COLUMNS.forEach((c, k) => {
      const cell = row.getCell(k + 1);
      const v = c.value(it, today, contacts.get(it.id));
      cell.value = v === "" ? null : v;
      cell.font = { name: FONT, size: 10, color: { argb: INK }, bold: c.header === "ID Case" };
      cell.alignment = { vertical: "top", wrapText: true };
      cell.border = { bottom: border };
      if (c.date) cell.numFmt = "dd mmm yyyy";
      if (n % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SUNKEN } };
    });
  });

  ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + Math.max(items.length, 1), column: last } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
