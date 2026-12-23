import { OTHER_SECTION, SECTION_CATALOG, type Segment } from "../survey-config";

export type { Segment };

/** Standar minimum Index JOUMPA. Tidak lagi memicu tindak lanjut; dipakai untuk ringkasan dan pemilihan bagian. */
export const FOLLOWUP_KPI = 4.5;
/** Butir bernilai sampai angka ini dianggap skor rendah. */
export const LOW_ITEM_MAX = 3;
/** Skor rekomendasi sampai angka ini dianggap detractor. */
export const DETRACTOR_MAX = 6;

export const STATUSES = ["Dalam pemantauan", "Dalam proses", "Selesai", "Tidak perlu tindak lanjut"] as const;
export type Status = (typeof STATUSES)[number];
export const CLOSED_STATUSES: readonly Status[] = ["Selesai", "Tidak perlu tindak lanjut"];

export const PRIORITIES = ["Tinggi", "Sedang", "Rendah"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Batas waktu penyelesaian sejak tanggal survei; sama dengan rumus kolom Target Selesai di sheet. */
export const TARGET_DAYS: Record<Priority, number> = { Tinggi: 3, Sedang: 14, Rendah: 30 };
/** Rumus kolom Target Selesai untuk satu baris. */
export const targetFormula = (row: number): string =>
  `=B${row}+IF(E${row}="Tinggi",${TARGET_DAYS.Tinggi},IF(E${row}="Rendah",${TARGET_DAYS.Rendah},${TARGET_DAYS.Sedang}))`;

/** Kategori tindak lanjut, berurutan: yang pertama cocok dipakai. */
export const CLASSES = ["Keluhan & Kendala", "Skor Rendah ≤3", "Saran Perbaikan"] as const;
export type FollowupClass = (typeof CLASSES)[number];
/** Prioritas otomatis hanya ditentukan kategori. */
export const CLASS_PRIORITY: Record<FollowupClass, Priority> = {
  "Keluhan & Kendala": "Tinggi",
  "Skor Rendah ≤3": "Sedang",
  "Saran Perbaikan": "Rendah",
};
/** Label sebelum aturan 3 kategori: tetap harus terbaca selama data lama belum dimigrasi. */
export const LEGACY_CLASSES = ["Pengalaman Kendala", "Indikasi Kendala", "Saran + Skor Rendah", "Skor Rendah"] as const;
export const ALL_CLASSES: readonly string[] = [...CLASSES, ...LEGACY_CLASSES];
/**
 * Jawaban bertanggal survei sebelum ini dan belum ada di tracker (dulu dibaca Apresiasi) tidak dipindah otomatis.
 * Jawaban itu tetap di tab Apresiasi dengan usulan kategori sampai disetujui pemilik.
 */
/**
 * Tanggal aturan baru dipasang di produksi: env SCREENING_BEFORE (YYYY-MM-DD), bila kosong memakai tanggal deploy di bawah. Bila env
 * diisi tetapi bukan tanggal yang benar-benar ada, semua jawaban dianggap lama: sinkronisasi tidak menambah apa pun otomatis,
 * pemindahan hanya lewat skrip migrasi (bercadangan).
 */
const DEFAULT_SCREENING_BEFORE = "2026-12-23";
const screening = process.env.SCREENING_BEFORE?.trim() || DEFAULT_SCREENING_BEFORE;
const screeningTime = /^\d{4}-\d{2}-\d{2}$/.test(screening) ? Date.parse(`${screening}T00:00:00Z`) : NaN;
// Tanggal mustahil (2026-99-99, 2026-02-30) ditolak: hasil baca ulang harus sama dengan yang ditulis.
export const SCREENING_SET: boolean = Number.isFinite(screeningTime) && new Date(screeningTime).toISOString().startsWith(screening);
export const RULES_SINCE: string = SCREENING_SET ? screening : "9999-12-31";

/** PIC bawaan baris buatan sistem. */
export const picFor = (segment: Segment, station: string): string => (segment === "b2c" ? `Cabang ${station}` : `CA & Cabang ${station}`);

/**
 * Case yang dikeluarkan migrasi ke Apresiasi: barisnya dikosongkan kecuali "Catatan Sinkron" berisi
 * `<penanda>|<ID>|<ID Respons>`, supaya nomor baris dan ID tidak dipakai ulang dan bisa dikembalikan.
 */
export const REMOVED_MARK = "Dipindah ke Apresiasi (migrasi)";
export interface RemovedCase {
  segment: Segment;
  row: number;
  id: string;
  responseId: string;
}

/** Pembacaan sistem untuk jawaban yang tidak perlu ditindaklanjuti. Ditampilkan di tab Apresiasi, belum masuk sheet. */
export const APPRECIATION = "Apresiasi";

/**
 * Kategori isu = bagian kuesioner, sama dengan "Index per bagian layanan" di dashboard (Reservasi, Keberangkatan,
 * Kedatangan, dst.). Tiap segmen punya daftar bagiannya sendiri, ditambah "Lainnya".
 */
export const categoriesFor = (segment: Segment): string[] => [...SECTION_CATALOG[segment].map((s) => s.short), OTHER_SECTION.short];
export const ALL_CATEGORIES: string[] = [...new Set([...categoriesFor("b2c"), ...categoriesFor("b2b")])];
export type Category = string;

/** Bagian yang menampung jawaban "mengalami kendala". */
export const KENDALA_CATEGORY: Record<Segment, string> = { b2c: "Penanganan kendala", b2b: "Irregularity & komplain" };

/** Format evidence di sheet: satu baris per berkas, "Judul | https://tautan". */
export const EVIDENCE_SEP = " | ";
export interface EvidenceEntry {
  title: string;
  url: string;
}
/** Tautan evidence yang sah: Google Drive (lama / salinan) atau berkas di penyimpanan aplikasi (/api/tindak-lanjut/evidence/f/<id>.<ext>). */
export const EVIDENCE_FILE_PATH = /\/api\/tindak-lanjut\/evidence\/f\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-z0-9]{2,5})$/;
const EVIDENCE_URL = /^(https:\/\/(drive|docs)\.google\.com\/|(https?:\/\/[^\s/]+)?\/api\/tindak-lanjut\/evidence\/f\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$)/;
export function parseEvidence(cell: string): EvidenceEntry[] {
  return cell
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const i = line.lastIndexOf(EVIDENCE_SEP);
      const url = i >= 0 ? line.slice(i + EVIDENCE_SEP.length).trim() : "";
      return EVIDENCE_URL.test(url) ? [{ title: line.slice(0, i).trim(), url }] : [];
    });
}

/** "cabang" = pemegang link akses cabang: hanya menambah remarks, status On Progress/Closed, dan evidence (tanpa data responden). */
export type Role = "admin" | "manager" | "viewer" | "cabang";
export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", manager: "Management", viewer: "Lihat saja", cabang: "Cabang" };
export const canEdit = (role: Role | null): role is "admin" | "manager" => role === "admin" || role === "manager";
/** Boleh membalas (remarks + evidence): Management/Admin dan Cabang. */
export const canReply = (role: Role | null): role is "admin" | "manager" | "cabang" => canEdit(role) || role === "cabang";

/** Satu baris tracker. Tidak memuat data pribadi responden; itu diambil terpisah saat detail dibuka. */
export interface FollowupItem {
  segment: Segment;
  id: string; // mis. B2C-007
  row: number; // nomor baris di sheet (1-based)
  responseId: string; // Submission ID di sheet survei; kosong bila belum terpetakan
  date: string; // YYYY-MM-DD
  station: string;
  klass: string;
  priority: string;
  category: string;
  summary: string; // versi ringkas
  quote: string; // kutipan asli yang ikut tersimpan di sheet (boleh kosong)
  status: Status;
  pic: string;
  action: string;
  target: string; // YYYY-MM-DD
  done: string; // YYYY-MM-DD
  contacted: boolean;
  nps: number | null;
  lowItems: string;
  services: string;
  channel: string;
  context: string; // nomor penerbangan (B2C) atau instansi (B2B)
  systemClass: string;
  updatedBy: string;
  updatedAt: string;
  history: string;
  note: string;
  /** Tautan evidence yang sudah diunggah ke Drive, satu baris per berkas ("Judul | tautan"). */
  evidence: string;
}

/** Jawaban survei yang sistem nilai tidak perlu ditindaklanjuti (apresiasi). Belum ada di sheet tracker. */
export interface AppreciationItem {
  segment: Segment;
  responseId: string;
  date: string;
  station: string;
  summary: string;
  nps: number | null;
  index: number | null;
  /** Usulan kategori untuk jawaban lama yang menurut aturan sekarang perlu ditindaklanjuti; menunggu persetujuan. */
  suggested?: string;
}

/** ID tracker Joumpa: B2C-007 atau B2B-012 (jumlah digit bebas). */
export const ID_PATTERN = /^B2[CB]-[0-9]{1,6}$/;

export const SEGMENT_PREFIX: Record<Segment, string> = { b2c: "B2C", b2b: "B2B" };

/** Kolom sheet tracker. A sampai R sudah ada; S sampai X ditambahkan oleh sistem. */
export const COLS = [
  "ID",
  "Tanggal Survei",
  "Bandara",
  "Klasifikasi",
  "Prioritas",
  "Kategori Isu",
  "Ringkasan Feedback",
  "Status",
  "PIC",
  "Tindakan Follow Up",
  "Target Selesai",
  "Tanggal Selesai",
  "Pelanggan Dihubungi",
  "Skor Rekomendasi (0–10)",
  "Butir Skor ≤ 3",
  "Layanan",
  "Kanal Reservasi",
  "Penerbangan / Instansi",
  "ID Respons",
  "Klasifikasi Sistem",
  "Diubah Oleh",
  "Terakhir Diubah",
  "Riwayat Perubahan",
  "Catatan Sinkron",
  "Link Evidence",
] as const;
export const COL = Object.fromEntries(COLS.map((c, i) => [c, i])) as Record<(typeof COLS)[number], number>;
export const LAST_COL_LETTER = "Y";

export const QUOTE_MARK = "\nPernyataan asli:";
