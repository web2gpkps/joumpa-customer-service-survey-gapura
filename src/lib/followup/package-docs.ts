/**
 * PDF, Excel, dan Word untuk satu paket laporan cabang. Memuat nama, No. HP, dan email responden supaya cabang dapat
 * menindaklanjuti (keputusan pemilik 28 Des). Berkas ini berisi data pribadi.
 * Satu paket memuat case B2C dan B2B; di setiap dokumen isinya dipisah menjadi daftar B2C dan daftar B2B.
 */
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { INK, INK2, LINE, MUTED, SUNKEN, t } from "../export/pdf";
import { formatDate } from "../format";
import { SEGMENT_META } from "../survey-config";
import { LOGO_MM, REPLY_GUIDE, loadLogos, logoRow, para, run, zipDocx } from "./docx-kit";
import { ALL_CATEGORY, COLLECTIVE_CATEGORY, bySegment, isClosedStatus, packageDue, type PackageRecord } from "./package-core";
import type { Contact } from "./candidates";
import type { FollowupItem, Segment } from "./types";

export { REPLY_GUIDE };

const PRIORITY_RANK: Record<string, number> = { Tinggi: 0, Sedang: 1, Rendah: 2 };

export const clip = (s: string, n: number) => {
  const x = s.replace(/\s+/g, " ").trim();
  return x.length <= n ? x : `${x.slice(0, n - 1).trimEnd()}…`;
};

/** Urutan di dokumen: prioritas tertinggi dulu, lalu tanggal survei terlama. */
export function sortForDoc(items: FollowupItem[]): FollowupItem[] {
  return [...items].sort((a, b) => (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export const feedbackOf = (i: FollowupItem) => clip([i.summary, i.quote && !i.summary.includes(i.quote.slice(1, 30)) ? i.quote : ""].filter(Boolean).join(" "), 420);

export const sentOn = (createdAt: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(createdAt));

type Contacts = Map<string, Contact>;

const contactText = (c: Contact | undefined) => [c?.name || "-", c?.phone || "-", c?.email || "-"].join("\n");

/** Paket gabungan tidak dipisah per kategori, jadi kategori ditulis di tiap baris. */
const rowFeedback = (pkg: PackageRecord, i: FollowupItem) =>
  `${pkg.category === ALL_CATEGORY || pkg.category === COLLECTIVE_CATEGORY ? `[${i.category}] ` : ""}${feedbackOf(i) || "Tanpa ringkasan"}`;

/** Label konteks per segmen: nomor penerbangan (B2C) atau instansi (B2B). */
const contextLabel = (segment: Segment) => (segment === "b2c" ? "Nomor Penerbangan" : "Instansi");

const sectionTitle = (segment: Segment, n: number) => `Daftar ${SEGMENT_META[segment].label} · ${SEGMENT_META[segment].audience} (${n} case)`;

export function packageFileBase(pkg: PackageRecord): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${pkg.code}_${clean(pkg.station)}_${clean(pkg.category)}`.slice(0, 90);
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/* ---------- PDF (laporan final) ---------- */

export function buildPackagePdf(pkg: PackageRecord, items: FollowupItem[], contacts: Contacts = new Map()): Buffer {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape", compress: true });
  const W = 297;
  const M = 12;
  const logos = loadLogos();
  const groups = bySegment(items.map((i) => i)).map((g) => ({ ...g, items: sortForDoc(g.items) }));
  const all = groups.flatMap((g) => g.items);
  const high = all.filter((i) => i.priority === "Tinggi").length;
  const sent = sentOn(pkg.createdAt);

  const gap = LOGO_MM.gapura;
  const jm = LOGO_MM.joumpa;
  if (logos.gapura) doc.addImage(dataUrl(logos.gapura), "PNG", M, M, gap.w, gap.h);
  const tx = M + gap.w + 6;
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...MUTED);
  doc.text("LAPORAN TINDAK LANJUT FEEDBACK PELANGGAN", tx, M + 3, { baseline: "top" });
  doc.setFont("helvetica", "bold").setFontSize(17).setTextColor(...INK);
  doc.text(t(`Cabang ${pkg.station}`), tx, M + 8, { baseline: "top" });
  doc.setFont("helvetica", "normal").setFontSize(10.5).setTextColor(...INK2);
  doc.text(t(pkg.category), tx, M + 16, { baseline: "top" });

  // Logo JOUMPA di kanan atas, meta di bawahnya.
  if (logos.joumpa) doc.addImage(dataUrl(logos.joumpa), "PNG", W - M - jm.w, M, jm.w, jm.h);
  doc.setFontSize(8.5).setTextColor(...MUTED);
  const meta = [
    `Kode paket: ${pkg.code}`,
    `Survei tanggal ${formatDate(pkg.from, true)} sampai ${formatDate(pkg.to, true)}`,
    `Data dibuat pada ${formatDate(sent, true)}`,
    `${all.length} case, ${high} prioritas tinggi, ${all.filter((i) => isClosedStatus(i.status)).length} selesai`,
  ];
  meta.forEach((line, k) => doc.text(t(line), W - M, M + 14 + k * 3.9, { align: "right", baseline: "top" }));

  doc.setDrawColor(...LINE).setLineWidth(0.3).line(M, M + 30, W - M, M + 30);
  doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(...INK2);
  const note =
    "Status dan tindakan di bawah adalah data terakhir per case saat laporan ini dibuat. Status yang dipakai: Dalam proses, Selesai, Tidak perlu tindak lanjut. Bukti tindakan (evidence) disimpan oleh pusat.";
  doc.text(doc.splitTextToSize(t(note), W - M * 2) as string[], M, M + 33, { baseline: "top" });

  let startY = M + 44;
  for (const g of groups) {
    const ctx = contextLabel(g.segment);
    // Judul daftar; pindah halaman bila tersisa ruang kurang dari tinggi judul + satu baris.
    if (startY > 170) {
      doc.addPage();
      startY = 20;
    }
    doc.setFont("helvetica", "bold").setFontSize(11).setTextColor(...INK);
    doc.text(t(sectionTitle(g.segment, g.items.length)), M, startY, { baseline: "top" });
    autoTable(doc, {
      startY: startY + 7,
      margin: { left: M, right: M, top: 16, bottom: 14 },
      theme: "plain",
      rowPageBreak: "avoid", // nama dan No. HP satu responden tidak terbelah antar halaman
      styles: { font: "helvetica", fontSize: 7.8, textColor: INK, cellPadding: { top: 1.6, bottom: 1.6, left: 1.8, right: 1.8 }, lineColor: LINE, valign: "top", minCellHeight: 13 },
      headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7.8, minCellHeight: 7 },
      bodyStyles: { lineWidth: { bottom: 0.2 } },
      columnStyles: {
        0: { cellWidth: 7 },
        1: { cellWidth: 18, font: "courier" },
        2: { cellWidth: 17 },
        3: { cellWidth: 15 },
        4: { cellWidth: 33 },
        5: { cellWidth: 52 },
        6: { cellWidth: 30 },
        7: { cellWidth: 22 },
        8: { cellWidth: 18 },
        9: { cellWidth: 22, fillColor: SUNKEN },
        10: { cellWidth: 39, fillColor: SUNKEN },
      },
      head: [["No", "ID Case", "Tgl survei", "Prioritas", "Penumpang (nama, HP, email)", "Ringkasan feedback", "Butir skor 3 atau kurang", ctx, "Batas", "Status", "Tindakan"]],
      body: g.items.map((i, k) => [
        String(k + 1),
        i.id,
        formatDate(i.date),
        i.priority,
        t(contactText(contacts.get(i.id))),
        t(rowFeedback(pkg, i)),
        t(clip(i.lowItems === "Tidak ada" ? "-" : i.lowItems, 150)),
        t(clip(i.context || "-", 60)),
        formatDate(packageDue(i, pkg.createdAt)),
        i.status === "Dalam pemantauan" ? "Belum ada balasan" : i.status,
        t(clip([i.action, i.pic ? `PIC: ${i.pic}` : "", i.done ? `Selesai ${formatDate(i.done)}` : ""].filter(Boolean).join(" · "), 220)),
      ]),
      didParseCell: (d) => {
        if (d.section === "body" && d.column.index === 3 && d.cell.raw === "Tinggi") {
          d.cell.styles.textColor = [180, 35, 24];
          d.cell.styles.fontStyle = "bold";
        }
      },
      didDrawPage: () => {
        const p = doc.getCurrentPageInfo().pageNumber;
        doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
        doc.text(t(`${pkg.code} · Cabang ${pkg.station} · ${pkg.category}`), M, 210 - 8, { baseline: "top" });
        doc.text(`Halaman ${p}`, W - M, 210 - 8, { align: "right", baseline: "top" });
        if (p > 1) {
          doc.setFont("helvetica", "bold").setFontSize(8.5).setTextColor(...INK);
          doc.text(t(`Laporan tindak lanjut · Cabang ${pkg.station} · ${pkg.category}`), M, M, { baseline: "top" });
        }
      },
    });
    startY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? startY + 20) + 10;
  }
  return Buffer.from(doc.output("arraybuffer"));
}

/* ---------- Excel template (satu lembar per segmen) ---------- */

const FONT = "Arial";
const HEAD_FILL = "FF15191D";
const INPUT_FILL = "FFFDF1D8";
const BRAND = "FF0D7A4D";
const STATUS_OPTIONS = ["Dalam proses", "Selesai", "Tidak perlu tindak lanjut"];

export async function buildPackageExcel(pkg: PackageRecord, items: FollowupItem[], contacts: Contacts = new Map()): Promise<Buffer> {
  const groups = bySegment(items).map((g) => ({ ...g, items: sortForDoc(g.items) }));
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const logos = loadLogos();
  const wb = new ExcelJS.Workbook();
  wb.creator = "JOUMPA CSS SURVEY DASHBOARD";
  wb.created = new Date(pkg.createdAt);
  const font = (extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: FONT, size: 10, ...extra });

  for (const g of groups) {
    const meta = SEGMENT_META[g.segment];
    const ws = wb.addWorksheet(meta.label, { views: [{ state: "frozen", ySplit: 5, xSplit: 1 }], properties: { tabColor: { argb: BRAND } } });
    ws.columns = [16, 13, 11, 24, 18, 26, 62, 38, 26, 28, 14, 24, 52, 15, 22].map((width) => ({ width }));

    if (logos.gapura) {
      const id = wb.addImage({ buffer: logos.gapura as unknown as ExcelJS.Buffer, extension: "png" });
      // Rasio logo 1052:569. Tinggi tiga baris atas (3 x 22 pt) menjadi acuan.
      ws.addImage(id, { tl: { col: 0.15, row: 0.15 }, ext: { width: 118, height: 64 } });
    }
    [1, 2, 3].forEach((r) => (ws.getRow(r).height = 22));

    ws.mergeCells("C1:H1");
    ws.getCell("C1").value = `LAPORAN TINDAK LANJUT FEEDBACK ${meta.audience.toUpperCase()} (${meta.label})`;
    ws.getCell("C1").font = font({ size: 8.5, bold: true, color: { argb: "FF646A71" } });
    ws.getCell("C1").alignment = { vertical: "middle" };
    ws.mergeCells("C2:H2");
    ws.getCell("C2").value = `Cabang ${pkg.station} · ${pkg.category}`;
    ws.getCell("C2").font = font({ size: 16, bold: true });
    ws.getCell("C2").alignment = { vertical: "middle" };
    ws.mergeCells("C3:H3");
    ws.getCell("C3").value = `Kode paket: ${pkg.code}   ·   Survei ${formatDate(pkg.from)} sampai ${formatDate(pkg.to)}   ·   Data dibuat pada ${formatDate(sentOn(pkg.createdAt))}   ·   ${g.items.length} case ${meta.label}`;
    ws.getCell("C3").font = font({ color: { argb: "FF3D434A" } });
    ws.getCell("C3").alignment = { vertical: "middle" };

    // Baris 4 sengaja kosong sebagai spasi; judul tabel di baris 5. Petunjuk lengkap ada di lembar "Petunjuk".
    ws.getRow(4).height = 8;

    const head = ["ID Case", "Tanggal Survei", "Prioritas", "Nama Penumpang", "No. HP", "Email", "Ringkasan Feedback", "Butir Skor ≤ 3", "Layanan", contextLabel(g.segment), "Batas Tindak Lanjut", "Status", "Tindakan Tindak Lanjut", "Tanggal Selesai", "PIC Cabang"];
    const HEAD_ROW = 5;
    const col = (name: string) => head.indexOf(name);
    const INPUT_FROM = col("Status");
    const WRAP = [col("Ringkasan Feedback"), col("Butir Skor ≤ 3"), col("Tindakan Tindak Lanjut")];
    const hr = ws.getRow(HEAD_ROW);
    head.forEach((h, c) => {
      const cell = hr.getCell(c + 1);
      cell.value = h;
      cell.font = font({ bold: true, color: { argb: "FFFFFFFF" } });
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c >= INPUT_FROM ? BRAND : HEAD_FILL } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
    hr.height = 30;

    g.items.forEach((i, k) => {
      const r = ws.getRow(HEAD_ROW + 1 + k);
      const values: string[] = [
        i.id,
        i.date,
        i.priority,
        contacts.get(i.id)?.name ?? "",
        contacts.get(i.id)?.phone ?? "",
        contacts.get(i.id)?.email ?? "",
        rowFeedback(pkg, i),
        i.lowItems === "Tidak ada" ? "" : clip(i.lowItems, 300),
        clip(i.services, 120),
        clip(i.context, 80),
        packageDue(i, pkg.createdAt),
        "",
        "",
        "",
        "",
      ];
      values.forEach((v, c) => {
        const cell = r.getCell(c + 1);
        // Teks selalu ditulis sebagai teks biasa; sel tidak pernah berisi rumus.
        cell.value = v;
        cell.font = font(c === 0 ? { name: "Consolas", size: 10 } : c === 2 && i.priority === "Tinggi" ? { bold: true, color: { argb: "FFB42318" } } : {});
        cell.alignment = { vertical: "top", wrapText: WRAP.includes(c) };
        cell.border = { bottom: { style: "thin", color: { argb: "FFE2E0D8" } } };
        if (c >= INPUT_FROM) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INPUT_FILL } };
      });
      // Kolom tanggal selesai berformat tanggal agar Excel tidak mengubah ketikan cabang menjadi serial.
      r.getCell(col("Tanggal Selesai") + 1).numFmt = "dd mmm yyyy";
      r.getCell(col("Status") + 1).dataValidation = { type: "list", allowBlank: true, formulae: [`"${STATUS_OPTIONS.join(",")}"`], showErrorMessage: true, errorTitle: "Status", error: "Pilih salah satu status dari daftar." };
      r.height = 42;
    });
    ws.autoFilter = { from: { row: HEAD_ROW, column: 1 }, to: { row: HEAD_ROW + Math.max(g.items.length, 1), column: head.length } };
  }

  const info = wb.addWorksheet("Petunjuk");
  info.columns = [{ width: 110 }];
  [
    `Kode paket: ${pkg.code}`,
    "",
    `Buka lembar ${groups.map((g) => `"${SEGMENT_META[g.segment].label}"`).join(" dan ")}. Setiap baris adalah satu case feedback. Isi kolom berwarna kuning.`,
    ...REPLY_GUIDE.map((l, k) => `${k + 1}. ${l}`),
    `Kirim kembali file ini ke pusat. Satu kali unggah memperbarui semua case di paket ini (${total} case).`,
  ].forEach((line, k) => {
    const c = info.getCell(k + 1, 1);
    c.value = line;
    c.font = font(k === 0 ? { bold: true, size: 12 } : {});
    c.alignment = { wrapText: true };
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ---------- Word (form balasan cabang) ---------- */

/** Kolom tabel Word identik untuk B2C dan B2B (parser balasan mengandalkan urutan yang sama). */
const WORD_COLS: [string, number, boolean][] = [
  ["No", 500, false],
  ["ID Case", 1300, false],
  ["Tgl Survei", 1000, false],
  ["Prioritas", 900, false],
  ["Penumpang (nama, HP, email)", 2300, false],
  ["Ringkasan Feedback", 3100, false],
  ["Batas", 1000, false],
  ["Status", 1400, true],
  ["Tindakan", 2000, true],
  ["Tanggal Selesai", 1100, true],
  ["Evidence (nama berkas)", 1104, true],
];

function wCell(text: string, w: number, o: { head?: boolean; input?: boolean; b?: boolean; color?: string } = {}) {
  const fill = o.head ? "15191D" : o.input ? "FDF1D8" : null;
  const lines = text.split("\n");
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ""}</w:tcPr>` +
    lines.map((l) => para(run(l, { size: 16, b: o.head || o.b, color: o.head ? "FFFFFF" : o.color }))).join("") +
    "</w:tc>"
  );
}

export async function buildPackageWord(pkg: PackageRecord, items: FollowupItem[], contacts: Contacts = new Map()): Promise<Buffer> {
  const groups = bySegment(items).map((g) => ({ ...g, items: sortForDoc(g.items) }));
  const all = groups.flatMap((g) => g.items);
  const logos = loadLogos();
  const high = all.filter((i) => i.priority === "Tinggi").length;

  const header =
    logoRow(logos, 15704) +
    para(run("LAPORAN TINDAK LANJUT FEEDBACK PELANGGAN", { size: 16, color: "646A71" })) +
    para(run(`Cabang ${pkg.station} · ${pkg.category}`, { size: 32, b: true })) +
    para(
      run(
        `Kode paket: ${pkg.code}   ·   Survei ${formatDate(pkg.from)} sampai ${formatDate(pkg.to)}   ·   Data dibuat pada ${formatDate(sentOn(pkg.createdAt))}   ·   ${all.length} case, ${high} prioritas tinggi`,
        { size: 18, color: "3D434A" },
      ),
      120,
    );

  const guide =
    para(run("Cara memberi balasan", { b: true, size: 18 })) +
    REPLY_GUIDE.map((l, k) => para(run(`${k + 1}. ${l}`, { size: 17, color: "3D434A" }))).join("") +
    para("", 120);

  const table = (segment: Segment, rows: FollowupItem[]) =>
    para(run(sectionTitle(segment, rows.length), { b: true, size: 22 }), 80) +
    `<w:tbl><w:tblPr><w:tblW w:w="15704" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>` +
    ["top", "left", "bottom", "right", "insideH", "insideV"].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="D6D3CA"/>`).join("") +
    `</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="70" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${WORD_COLS.map(([, w]) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    `<w:tr><w:trPr><w:tblHeader/></w:trPr>${WORD_COLS.map(([h, w]) => wCell(h, w, { head: true })).join("")}</w:tr>` +
    rows
      .map((i, k) => {
        const feedback = rowFeedback(pkg, i);
        const ctx = i.context ? `\n${contextLabel(segment)}: ${clip(i.context, 80)}` : "";
        const low = i.lowItems === "Tidak ada" ? "" : `\nButir skor 3 atau kurang: ${clip(i.lowItems, 200)}`;
        const cells = [String(k + 1), i.id, formatDate(i.date), i.priority, contactText(contacts.get(i.id)), feedback + ctx + low, formatDate(packageDue(i, pkg.createdAt)), "", "", "", ""];
        return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.map((v, c) => wCell(v, WORD_COLS[c][1], { input: WORD_COLS[c][2], b: c === 3 && i.priority === "Tinggi", color: c === 3 && i.priority === "Tinggi" ? "B42318" : undefined })).join("")}</w:tr>`;
      })
      .join("") +
    "</w:tbl>" +
    para("", 160);

  const document =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<w:body>${header}${guide}${groups.map((g) => table(g.segment, g.items)).join("")}` +
    `<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="567" w:right="567" w:bottom="567" w:left="567" w:header="283" w:footer="283" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  return zipDocx(document, logos);
}
