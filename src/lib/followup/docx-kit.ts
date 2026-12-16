/**
 * Perangkat bersama untuk membuat dokumen Word (.docx) tanpa pustaka tambahan: potongan XML dasar,
 * dua logo (Gapura di kiri, JOUMPA di kanan), dan pembungkus ZIP. Dipakai dokumen laporan per case.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";

/** Petunjuk memberi balasan (status dan evidence). */
export const REPLY_GUIDE = [
  "Status: pilih Dalam proses bila masih ditangani, Selesai bila sudah tuntas, atau Tidak perlu tindak lanjut bila tidak ada yang perlu dilakukan.",
  "Tindakan: tulis singkat apa yang sudah dilakukan untuk case tersebut.",
  "Evidence: kirim foto, dokumen, atau tangkapan layar bukti tindakan bersama file ini ke pusat, dan sebutkan ID Case pada nama berkas atau pesan.",
  "Baris yang dikosongkan tidak diubah. Jangan mengubah ID Case dan jangan menambah atau menghapus baris.",
];

export interface Logos {
  gapura: Buffer | null;
  joumpa: Buffer | null;
}

/** Nama berkas logo (PNG, karena jsPDF dan Word tidak membaca WebP). Harus ikut dilacak di next.config.ts. */
export const LOGO_FILES = { gapura: "logo-gapura.png", joumpa: "logo-joumpa-header.png" } as const;

const readLogo = (file: string): Buffer | null => {
  try {
    return readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "public", file));
  } catch {
    return null;
  }
};

export const loadLogos = (): Logos => ({ gapura: readLogo(LOGO_FILES.gapura), joumpa: readLogo(LOGO_FILES.joumpa) });

/** Ukuran logo (mm): Gapura 1052x569, JOUMPA 879x226 (lebar). Tinggi JOUMPA dibuat sedikit lebih kecil agar seimbang. */
export const LOGO_MM = { gapura: { w: 27, h: 14.6 }, joumpa: { w: 44.7, h: 11.5 } } as const;

export const xmlEsc = (v: string) =>
  v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

export const run = (text: string, o: { b?: boolean; size?: number; color?: string } = {}) =>
  `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${o.b ? "<w:b/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}<w:sz w:val="${o.size ?? 18}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
export const para = (inner: string, after = 0, align?: "left" | "right") =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="${after}"/>${align ? `<w:jc w:val="${align}"/>` : ""}</w:pPr>${inner}</w:p>`;

const EMU_PER_MM = 36000;

function drawing(rid: string, id: number, name: string, mm: { w: number; h: number }): string {
  const cx = Math.round(mm.w * EMU_PER_MM);
  const cy = Math.round(mm.h * EMU_PER_MM);
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${name}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

/** Baris logo tanpa garis: Gapura di kiri, JOUMPA di kanan (tabel dua kolom selebar halaman). */
export function logoRow(logos: Logos, totalWidth: number): string {
  if (!logos.gapura && !logos.joumpa) return "";
  const half = Math.floor(totalWidth / 2);
  const cell = (w: number, inner: string) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${inner}</w:tc>`;
  const left = logos.gapura ? para(drawing("rIdLogoG", 1, "Logo Gapura", LOGO_MM.gapura), 0, "left") : para("", 0);
  const right = logos.joumpa ? para(drawing("rIdLogoJ", 2, "Logo JOUMPA", LOGO_MM.joumpa), 0, "right") : para("", 0);
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${half}"/><w:gridCol w:w="${totalWidth - half}"/></w:tblGrid>` +
    `<w:tr>${cell(half, left)}${cell(totalWidth - half, right)}</w:tr></w:tbl>` +
    para("", 60)
  );
}

/** Bungkus document.xml (dan logo bila ada) menjadi berkas .docx. */
export async function zipDocx(document: string, logos: Logos): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const image = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `${logos.gapura ? `<Relationship Id="rIdLogoG" Type="${image}" Target="media/logo-gapura.png"/>` : ""}` +
      `${logos.joumpa ? `<Relationship Id="rIdLogoJ" Type="${image}" Target="media/logo-joumpa.png"/>` : ""}</Relationships>`,
  );
  if (logos.gapura) zip.file("word/media/logo-gapura.png", logos.gapura);
  if (logos.joumpa) zip.file("word/media/logo-joumpa.png", logos.joumpa);
  zip.file("word/document.xml", document);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
