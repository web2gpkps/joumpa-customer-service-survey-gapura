/**
 * Klasifikasi otomatis jawaban survei menjadi item tindak lanjut. Murni berbasis aturan (tanpa AI, tanpa jaringan),
 * jadi hasilnya dapat diprediksi dan diuji. Pembacaan sistem boleh diubah manual oleh Management di halaman Tindak Lanjut.
 */
import { analyzeText, tentukanKategori, type TextAnalysis, type TextField, type TextKind } from "./baca-teks";
import {
  DETRACTOR_MAX,
  FOLLOWUP_KPI,
  LOW_ITEM_MAX,
  type FollowupClass,
  type Priority,
} from "./types";

export const normText = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s/'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Bacaan teks ada di baca-teks.ts (salinan persis dari CSS Airline; jangan diubah di sini).
export { analyzeText, type TextAnalysis, type TextField, type TextKind };

/* ------------------------------------------------------------------ */

export interface ClassifyInput {
  index: number | null; // rata-rata skor jawaban (1–5)
  nps: number | null;
  issueYes: boolean; // menjawab "Ya, pernah mengalami kendala"
  improve: string;
  suggestion: string;
  /** Butir yang dinilai ≤ 3. */
  lowItems: { no: number; text: string; score: number }[];
}

export interface Classification {
  needsFollowup: boolean;
  klass: FollowupClass | null; // null = apresiasi
  priority: Priority | null;
  /** Ada keluhan kuat di teks (dipakai menentukan bagian penanganan kendala). */
  complaint: boolean;
  reasons: string[];
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function classify(i: ClassifyInput): Classification {
  const k = tentukanKategori({ nps: i.nps, issueYes: i.issueYes, improve: i.improve, suggestion: i.suggestion, lowCount: i.lowItems.length });
  return { needsFollowup: k.kategori !== null, klass: k.kategori, priority: k.prioritas, complaint: k.keluhan, reasons: k.alasan };
}

/* ------------------------------------------------------------------ */

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`;
};

const firstSentence = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  const m = t.match(/^.{20,}?[.!?](?=\s|$)/);
  return m ? m[0] : t;
};

export interface SummaryInput extends ClassifyInput {
  klass: FollowupClass;
}

/** Versi ringkas (satu kalimat) dan kutipan asli yang disimpan di sheet. Versi panjang selalu diambil langsung dari survei. */
export function buildSummary(i: SummaryInput, opts: { force?: boolean } = {}): { summary: string; quote: string } {
  const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();
  // force = pengguna menandai jawaban ini sebagai masukan walau sistem membacanya apresiasi: semua teks berisi dipakai.
  const kindOf = (t: string, field: TextField): TextKind => {
    const k = analyzeText(t, field).kind;
    return opts.force && k === "apresiasi" ? "masukan" : k;
  };
  const improveKind = kindOf(i.improve, "improve");
  const suggestionKind = kindOf(i.suggestion, "saran");
  // Teks utama = kolom "perlu diperbaiki" bila berisi masukan; selain itu kolom saran.
  const primary = improveKind === "masukan" ? oneLine(i.improve) : suggestionKind === "masukan" ? oneLine(i.suggestion) : "";
  const extraRaw = primary === oneLine(i.improve) ? i.suggestion : i.improve;
  const extra = analyzeText(extraRaw, primary === oneLine(i.improve) ? "saran" : "improve").kind === "kosong" ? "" : oneLine(extraRaw);
  const verbatim = primary;
  const texts = primary ? [primary] : [];

  if (!texts.length) {
    if (i.issueYes) {
      return {
        summary: "Responden menyatakan pernah mengalami kendala, tanpa uraian masalah tertulis.",
        quote: "Tidak ada uraian tertulis; responden memilih Ya pada pertanyaan kendala.",
      };
    }
    const parts: string[] = [];
    if (i.index !== null && round2(i.index) < FOLLOWUP_KPI) parts.push(`Index jawaban ${round2(i.index).toLocaleString("id-ID", { minimumFractionDigits: 2 })} di bawah standar ${FOLLOWUP_KPI.toLocaleString("id-ID", { minimumFractionDigits: 2 })}`);
    if (i.lowItems.length) parts.push(`${i.lowItems.length} butir bernilai ${LOW_ITEM_MAX} atau kurang`);
    if (i.nps !== null && i.nps <= DETRACTOR_MAX) parts.push(`skor rekomendasi ${i.nps}`);
    return { summary: `${parts.join("; ") || "Perlu ditinjau"}, tanpa komentar tertulis.`, quote: "" };
  }

  const lead = i.issueYes
    ? "Responden pernah mengalami kendala dan menyampaikan"
    : analyzeText(verbatim).complaint
      ? "Responden menyampaikan keluhan"
      : "Responden menyampaikan masukan";
  const quote = `“${clip(verbatim, 400)}”` + (extra && extra !== verbatim ? `\nMasukan tambahan: “${clip(extra, 300)}”` : "");
  return { summary: `${lead}: ${clip(firstSentence(verbatim), 140)}`, quote };
}

export function formatLowItems(items: { no: number; text: string; score: number }[]): string {
  if (!items.length) return "Tidak ada";
  const shown = items.slice(0, 6).map((x) => `No. ${x.no} (skor ${x.score}): ${clip(x.text, 70)}`);
  const rest = items.length - shown.length;
  return shown.join("; ") + (rest > 0 ? `; dan ${rest} butir lainnya` : "");
}
