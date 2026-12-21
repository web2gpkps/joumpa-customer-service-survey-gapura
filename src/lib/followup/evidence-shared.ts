/** Aturan evidence yang dipakai bersama oleh browser (pemilihan berkas) dan server (pemeriksaan ulang). */

export type EvidenceGroup = "dokumen" | "gambar" | "ppt" | "excel";

export const EVIDENCE_GROUPS: Record<EvidenceGroup, { label: string; exts: string[] }> = {
  dokumen: { label: "Dokumen", exts: ["pdf", "docx"] },
  gambar: { label: "Gambar", exts: ["jpg", "jpeg", "png", "gif", "webp", "heic"] },
  ppt: { label: "PPT", exts: ["pptx"] },
  excel: { label: "Excel", exts: ["xlsx"] },
};
// Hanya format modern: .doc/.xls/.ppt lama (bisa memuat makro), .rtf, .txt, .csv (rumus), dan .odt tidak diterima.

// Per berkas, sesudah dikecilkan di browser. Sama dengan CSS Airline: hemat kuota penyimpanan dan di bawah batas badan permintaan Vercel (4,5 MB).
export const EVIDENCE_MAX_BYTES = 3 * 1024 * 1024;
export const EVIDENCE_MAX_FILES = 3; // per simpan
export const EVIDENCE_TITLE_MAX = 100;

// Evidence paket (satu unggahan untuk seluruh case paket): dibatasi supaya muat dalam badan permintaan server action
// (badan permintaan Vercel 4,5 MB; `serverActions.bodySizeLimit` = 4mb di next.config.ts).
/** Berkas mentah yang masih boleh dipilih sebelum dikecilkan (foto ponsel sering 5 sampai 12 MB). */
export const EVIDENCE_RAW_MAX_BYTES = 25 * 1024 * 1024;
export const PACKAGE_EVIDENCE_MAX_FILES = 3;
export const PACKAGE_EVIDENCE_FILE_BYTES = 3 * 1024 * 1024;
export const PACKAGE_EVIDENCE_TOTAL_BYTES = 3.5 * 1024 * 1024;
/** Jenis berkas evidence paket: sama dengan evidence per case (foto, PDF, docx, xlsx, pptx). */
export const PACKAGE_EVIDENCE_EXTS: string[] = Object.values(EVIDENCE_GROUPS).flatMap((g) => g.exts);

export const ALL_EVIDENCE_EXTS: string[] = Object.values(EVIDENCE_GROUPS).flatMap((g) => g.exts);

export const extOf = (name: string): string => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

export const groupOfExt = (ext: string): EvidenceGroup | null =>
  (Object.entries(EVIDENCE_GROUPS).find(([, g]) => g.exts.includes(ext))?.[0] as EvidenceGroup | undefined) ?? null;

export const acceptFor = (group: EvidenceGroup): string => EVIDENCE_GROUPS[group].exts.map((e) => `.${e}`).join(",");

export const formatBytes = (n: number): string =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Number((n / 1024 / 1024).toFixed(1))} MB`;

/** Nama berkas di Drive: ID, tanggal survei, bandara, judul dari pengguna (dipisah garis bawah). */
export function evidenceFileName(parts: { id: string; date: string; station: string; title: string; ext: string }): string {
  const clean = (s: string) =>
    [...s]
      .filter((ch) => ch.charCodeAt(0) >= 32 && !'\\/:*?"<>|'.includes(ch))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  const base = [parts.id, parts.date, clean(parts.station) || "-", clean(parts.title)].join("_");
  return `${base.slice(0, 180)}.${parts.ext}`;
}
