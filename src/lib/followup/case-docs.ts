/**
 * Laporan dan tindak lanjut untuk SATU case (satu ID, B2C atau B2B). PDF = laporan final (isi terakhir dari tracker),
 * Word = form yang bisa diisi/diedit. Header memuat dua logo: Gapura (kiri) dan JOUMPA (kanan).
 * Dokumen per case memuat nama, No. HP, dan email responden (izin pemilik, 16 Des 2026, supaya cabang dapat menghubungi);
 * hanya bisa diunduh peran yang sudah login menu Tindak Lanjut.
 */
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { INK, INK2, LINE, MUTED, SUNKEN, t } from "../export/pdf";
import { formatDate } from "../format";
import { SEGMENT_META } from "../survey-config";
import { LOGO_MM, REPLY_GUIDE, loadLogos, logoRow, para, run, zipDocx } from "./docx-kit";
import type { ResponseDetail } from "./candidates";
import { parseEvidence, type FollowupItem } from "./types";

const quoteOf = (i: FollowupItem) => i.quote.replace(/^\s*Pernyataan asli:\s*/i, "").trim();
const audience = (i: FollowupItem) => SEGMENT_META[i.segment].audience.toLowerCase();

function details(i: FollowupItem, d: ResponseDetail | null): [string, string][] {
  const b2c = i.segment === "b2c";
  const rows: [string, string][] = [
    [b2c ? "Nama penumpang" : "Nama responden", d?.name || "-"],
    ["No. HP", d?.phone || "-"],
    ["Email", d?.email || "-"],
    ["Segmen", `${SEGMENT_META[i.segment].label} (${SEGMENT_META[i.segment].audience})`],
    ["Tanggal survei", formatDate(i.date, true)],
    ["Bandara", i.station || "-"],
    ...(b2c ? [] : ([["Instansi", i.context || d?.context || "-"], ["Periode kerja sama", /^\d{4}-\d{2}(-\d{2})?$/.test(d?.period ?? "") ? formatDate(d!.period, true) : d?.period || "-"]] as [string, string][])),
    ["Klasifikasi", i.klass || "-"],
    ["Prioritas", i.priority || "-"],
    ["Kategori isu", i.category || "-"],
    ["Layanan", d?.services || i.services || "-"],
    ...(b2c
      ? ([
          ["Kanal reservasi", d?.channels || i.channel || "-"],
          ["Nomor penerbangan", i.context || d?.context || "-"],
        ] as [string, string][])
      : []),
    ["Mengalami kendala", d?.issueAnswer || "-"],
    ["Index responden", d?.index != null ? d.index.toFixed(2).replace(".", ",") : "-"],
    ["Skor rekomendasi (0-10)", d?.nps != null ? String(d.nps) : i.nps != null ? String(i.nps) : "-"],
    ["Batas tindak lanjut", i.target ? formatDate(i.target, true) : "-"],
  ];
  return rows;
}

/** Teks feedback lengkap dari jawaban asli; jatuh ke ringkasan tracker bila jawaban sumber tidak ditemukan. */
function feedbackText(i: FollowupItem, d: ResponseDetail | null): string {
  // Jawaban kosong atau hanya tanda baca (mis. ".") dianggap tidak diisi.
  const real = (v: string) => (/[\p{L}\p{N}]/u.test(v) ? v.trim() : "");
  const parts = d
    ? [real(d.best) && `Hal terbaik: ${real(d.best)}`, real(d.improve) && `Perlu diperbaiki: ${real(d.improve)}`, real(d.suggestion) && `Saran: ${real(d.suggestion)}`].filter(Boolean)
    : [];
  return parts.length ? parts.join("\n") : [i.summary, quoteOf(i) ? `Pernyataan asli: ${quoteOf(i)}` : ""].filter(Boolean).join("\n") || "Tanpa ringkasan";
}

function lowText(i: FollowupItem, d: ResponseDetail | null): string {
  if (d?.lowItems.length) return d.lowItems.map((x) => `${x.no}. ${x.text} (skor ${x.score})`).join("\n");
  return i.lowItems && i.lowItems !== "Tidak ada" ? i.lowItems : "Tidak ada";
}

/** Isian yang belum ada: ditulis titik-titik agar cabang bisa melengkapinya. */
const BLANK = "............................................ (Diisikan oleh Cabang)";

const FADED: [number, number, number] = [170, 174, 179];
const FADED_HEX = "AAAEB3";

const statusText = (i: FollowupItem) => (i.status === "Dalam pemantauan" ? "Belum ada balasan (Dalam pemantauan)" : i.status);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());

export function caseFileBase(i: FollowupItem): string {
  return `${i.id}_${i.station}`.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60);
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

export function buildCasePdf(i: FollowupItem, d: ResponseDetail | null = null): Buffer {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const W = 210;
  const M = 14;
  const logos = loadLogos();
  const gap = LOGO_MM.gapura;
  const jm = LOGO_MM.joumpa;
  if (logos.gapura) doc.addImage(dataUrl(logos.gapura), "PNG", M, M, gap.w, gap.h);
  // Logo JOUMPA di kanan, sejajar vertikal dengan logo Gapura.
  if (logos.joumpa) doc.addImage(dataUrl(logos.joumpa), "PNG", W - M - jm.w, M + (gap.h - jm.h) / 2, jm.w, jm.h);
  const tx = M + gap.w + 6;
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...MUTED);
  doc.text(t(`LAPORAN TINDAK LANJUT FEEDBACK ${audience(i).toUpperCase()}`), tx, M + 1.5, { baseline: "top" });
  doc.setFont("helvetica", "bold").setFontSize(17).setTextColor(...INK);
  doc.text(t(`Case ${i.id}`), tx, M + 6.5, { baseline: "top" });
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...MUTED);
  doc.text(t(`Data dibuat pada ${formatDate(today(), true)}`), tx, M + 14, { baseline: "top" });
  doc.setDrawColor(...LINE).setLineWidth(0.3).line(M, M + 22, W - M, M + 22);

  const common = {
    margin: { left: M, right: M, bottom: 16 },
    theme: "plain" as const,
    styles: { font: "helvetica", fontSize: 9, textColor: INK, cellPadding: { top: 1.8, bottom: 1.8, left: 2, right: 2 }, valign: "top" as const },
  };
  autoTable(doc, {
    ...common,
    startY: M + 27,
    body: details(i, d).map(([k, v]) => [k, t(v)]),
    columnStyles: { 0: { cellWidth: 42, textColor: MUTED }, 1: { fontStyle: "bold" } },
    bodyStyles: { lineWidth: { bottom: 0.2 }, lineColor: LINE },
  });

  const block = (title: string, body: string, y: number) => {
    autoTable(doc, {
      ...common,
      startY: y,
      head: [[title]],
      body: [[t(body)]],
      headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 9 },
      bodyStyles: { fillColor: SUNKEN, textColor: INK2 },
    });
    return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  };
  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  y = block(`Feedback ${audience(i)}`, feedbackText(i, d), y);
  y = block("Butir skor 3 atau kurang", lowText(i, d), y);

  const evidence = parseEvidence(i.evidence);
  autoTable(doc, {
    ...common,
    startY: y,
    head: [["Tindak lanjut", ""]],
    body: [
      ["Status", statusText(i)],
      ["PIC", i.pic || BLANK],
      ["Tindakan", i.action || BLANK],
      ["Tanggal selesai", i.done ? formatDate(i.done, true) : BLANK],
      ["Evidence", evidence.length ? evidence.map((e) => e.title || "Berkas").join("\n") : BLANK],
    ].map(([k, v]) => [k, t(v)]),
    headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 9 },
    columnStyles: { 0: { cellWidth: 42, textColor: MUTED }, 1: { fontStyle: "bold" } },
    bodyStyles: { lineWidth: { bottom: 0.2 }, lineColor: LINE },
    didParseCell: (h) => {
      if (h.section === "body" && h.column.index === 1 && String(h.cell.raw) === t(BLANK)) {
        h.cell.styles.textColor = FADED;
        h.cell.styles.fontStyle = "normal";
      }
    },
  });
  const p = doc.getNumberOfPages();
  for (let n = 1; n <= p; n++) {
    doc.setPage(n);
    doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
    doc.text(t(`${i.id} · Bandara ${i.station}`), M, 297 - 9, { baseline: "top" });
    doc.text(`Halaman ${n} dari ${p}`, W - M, 297 - 9, { align: "right", baseline: "top" });
  }
  return Buffer.from(doc.output("arraybuffer"));
}

/* ---------- Word: tampilan disamakan dengan PDF (batang judul gelap, label abu, garis tipis) ---------- */

const TOTAL_W = 9638;
const LABEL_W = 2800;
const VALUE_W = TOTAL_W - LABEL_W;

function cellXml(w: number, text: string, o: { fill?: string; color?: string; b?: boolean; size?: number; span?: number } = {}): string {
  if (text === BLANK) o = { ...o, color: FADED_HEX, b: false };
  const lines = (text || " ").split("\n");
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${o.span ? `<w:gridSpan w:val="${o.span}"/>` : ""}` +
    `${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : ""}</w:tcPr>` +
    lines.map((l) => para(run(l, { size: o.size ?? 18, b: o.b, color: o.color }), 20)).join("") +
    "</w:tc>"
  );
}

const tblOpen = (borders: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${TOTAL_W}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders>` +
  `<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${LABEL_W}"/><w:gridCol w:w="${VALUE_W}"/></w:tblGrid>`;
const LINES = `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="E2E0D8"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E0D8"/>`;

/** Batang judul gelap berteks putih, sama seperti PDF. */
const bar = (title: string) =>
  tblOpen("") + `<w:tr>${cellXml(TOTAL_W, title, { fill: "15191D", color: "FFFFFF", b: true, span: 2 })}</w:tr></w:tbl>`;
/** Daftar label/nilai: label abu, nilai tebal, garis tipis di bawah tiap baris. */
const kv = (rows: [string, string][], input = false) =>
  tblOpen(LINES) +
  rows
    .map(([k, v]) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cellXml(LABEL_W, k, { color: "646A71" })}${cellXml(VALUE_W, v, { b: true, fill: input ? "FDF1D8" : undefined })}</w:tr>`)
    .join("") +
  "</w:tbl>";
/** Kotak teks berlatar abu muda. */
const box = (text: string) => tblOpen("") + `<w:tr>${cellXml(TOTAL_W, text, { fill: "F3F2EE", color: "3D434A", span: 2 })}</w:tr></w:tbl>`;
const gapPara = (after = 140) => para("", after);

export async function buildCaseWord(i: FollowupItem, d: ResponseDetail | null = null): Promise<Buffer> {
  const logos = loadLogos();
  const evidence = parseEvidence(i.evidence).map((e) => e.title || "Berkas").join(", ");

  const body =
    logoRow(logos, TOTAL_W) +
    para(run(`LAPORAN TINDAK LANJUT FEEDBACK ${audience(i).toUpperCase()}`, { size: 16, color: "646A71" }), 20) +
    para(run(`Case ${i.id}`, { size: 34, b: true }), 20) +
    `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="E2E0D8"/></w:pBdr><w:spacing w:before="0" w:after="200"/></w:pPr>${run(`Data dibuat pada ${formatDate(today(), true)}`, { size: 16, color: "646A71" })}</w:p>` +
    kv(details(i, d)) +
    gapPara() +
    bar(`Feedback ${audience(i)}`) +
    box(feedbackText(i, d)) +
    gapPara(100) +
    bar("Butir skor 3 atau kurang") +
    box(lowText(i, d)) +
    gapPara() +
    bar("Tindak lanjut (isi pada kolom kuning)") +
    kv(
      [
        ["Status", i.status === "Dalam pemantauan" ? BLANK : i.status],
        ["PIC", i.pic || BLANK],
        ["Tindakan", i.action || BLANK],
        ["Tanggal selesai", i.done ? formatDate(i.done, true) : BLANK],
        ["Evidence (nama berkas)", evidence || BLANK],
      ],
      true,
    ) +
    gapPara() +
    para(run("Cara memberi balasan", { b: true, size: 18 }), 60) +
    REPLY_GUIDE.map((l, k) => para(run(`${k + 1}. ${l}`, { size: 17, color: "3D434A" }), 40)).join("");

  const document =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="1134" w:bottom="850" w:left="1134" w:header="283" w:footer="283" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zipDocx(document, logos);
}
