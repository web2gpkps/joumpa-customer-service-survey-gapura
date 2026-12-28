/**
 * Email eskalasi JOUMPA: memilih jawaban yang layak diemail dan menyusun judul + HTML (format sama dengan CSS Airline).
 * Murni, tidak mengirim apa pun. Pengiriman ada di email-kirim.ts.
 */
import type { ServerDashboardData } from "../sheets";
import { formatIndex } from "../scoring";
import { SEGMENT_IDS, SEGMENT_META, type Segment } from "../survey-config";
import { analyzeText, keluhanDiBest, layakEmail } from "./baca-teks-email";

/** Butir bernilai sampai angka ini masuk tabel "Rating Rendah" (skala 1 sampai 5). */
const NILAI_RENDAH_MAKS = 3;

/**
 * Tanggal aktivasi: "YYYY-MM-DD" (mulai 00.00 WIB) atau ISO dengan zona, mis. "2027-01-02T08:00:00+07:00".
 * Kosong atau tidak jelas = null, artinya tidak ada yang dikirim.
 */
export function bacaAktifSejak(raw: string | undefined): number | null {
  const t = (raw ?? "").trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T00:00:00+07:00` : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(t) ? t : "";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Kolom "Submitted at" dari Tally memakai UTC. */
export function waktuMasuk(submittedAt: string): number {
  const m = submittedAt.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(:\d{2})?)$/);
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) : NaN;
}

export interface JawabanEmail {
  segmen: Segment;
  station: string;
  nama: string;
  hp: string;
  /** B2B saja. */
  instansi: string;
  layanan: string;
  /** B2C: nomor penerbangan & tanggal, teks asli penumpang. */
  penerbangan: string;
  csi: number | null;
  komentar: string[];
  rendah: { area: string; pertanyaan: string; nilai: number }[];
}

export interface Antrean {
  id: string;
  segmen: Segment;
}

const rata = (skor: (number | null)[]): number | null => {
  const v = skor.filter((s): s is number => s !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

/** Jawaban yang layak diemail dan masuk SETELAH aktivasi (B2C dan B2B), yang paling lama dulu. */
export function daftarEmail(data: ServerDashboardData, aktifSejak: number | null): Antrean[] {
  if (aktifSejak === null) return [];
  const semua = SEGMENT_IDS.flatMap((segmen) => data.segments[segmen].responses.map((r) => ({ segmen, r, masuk: waktuMasuk(r.submittedAt) })))
    // ID pengganti "b2c-<nomor>" bisa bergeser bila baris sheet dihapus, jadi tidak pernah dikirim.
    .filter(({ r, masuk }) => masuk > aktifSejak && !/^b2[bc]-\d+$/.test(r.id))
    .filter(({ r }) => layakEmail({ ...r.comments, csi: rata(r.scores) }).layak)
    .sort((a, b) => a.masuk - b.masuk || a.r.rowIndex - b.r.rowIndex);
  const sudah = new Set<string>();
  return semua.flatMap(({ segmen, r }) => (sudah.has(r.id) ? [] : (sudah.add(r.id), [{ id: r.id, segmen }])));
}

const sel = (row: string[], i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
const rapikan = (s: string) => s.replace(/&amp;/gi, "&");

export function jawabanEmail(data: ServerDashboardData, { id, segmen }: Antrean): JawabanEmail | null {
  const seg = data.segments[segmen];
  const r = seg.responses.find((x) => x.id === id);
  if (!r) return null;
  const row = seg.rows[r.rowIndex] ?? [];
  const kolom = (re: RegExp) => sel(row, seg.headers.findIndex((h) => re.test(h)));
  const butir = seg.sections.flatMap((s) => s.statements.map((st) => ({ area: s.title, pertanyaan: rapikan(st.text) })));
  const { improve, suggestion, best } = r.comments;
  const komentar = [improve, suggestion].filter((t) => analyzeText(t).kind !== "kosong");
  if (keluhanDiBest(best)) komentar.push(best);
  return {
    segmen,
    station: r.station,
    nama: kolom(/^\s*(\d+\.\s*)?nama penumpang/i),
    hp: kolom(/nomor hp|no\.?\s?hp/i),
    instansi: r.institution,
    layanan: r.services.join(", "),
    penerbangan: kolom(/nomor penerbangan/i),
    csi: rata(r.scores),
    komentar: [...new Set(komentar.map((t) => t.trim()).filter(Boolean))],
    rendah: r.scores.flatMap((s, k) => (s !== null && s <= NILAI_RENDAH_MAKS && butir[k] ? [{ ...butir[k], nilai: s }] : [])),
  };
}

/** Semua data responden lewat sini sebelum masuk HTML. */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const kotak = (tag: "th" | "td", isi: string, gaya = "") =>
  `<${tag} style="border:1px solid #c5d3cc;padding:8px;text-align:left;vertical-align:top;${gaya}">${isi}</${tag}>`;

const tabel = (judul: string[], baris: string[][], latar: string, teks: string) =>
  `<table style="border-collapse:collapse;width:100%;font-size:14px">` +
  `<tr>${judul.map((j) => kotak("th", j, `background:${latar};color:${teks};`)).join("")}</tr>` +
  baris.map((b) => `<tr>${b.map((c) => kotak("td", c)).join("")}</tr>`).join("") +
  `</table>`;

/** Paragraf tanpa margin: jarak antar bagian diatur hanya oleh baris KOSONG, supaya sama di semua klien email. */
const p = (isi: string, gaya = "") => `<p style="margin:0;${gaya}">${isi}</p>`;
const KOSONG = p("&nbsp;");

export function susunEmail(j: JawabanEmail, tautan = ""): { judul: string; html: string } {
  const station = j.station.replace(/[|\r\n]+/g, " ").replace(/^[\s\p{Pd}−]+$/u, "").trim();
  const komentar = j.komentar.map((t) => esc(t).replace(/\r?\n/g, "<br>")).join("<br><br>") || "Tidak ada komentar tertulis";
  const jenis = SEGMENT_META[j.segmen].label;
  const rincian =
    j.segmen === "b2b"
      ? `Instansi: ${esc(j.instansi || "-")} | Layanan: ${esc(j.layanan || "-")}`
      : `Layanan: ${esc(j.layanan || "-")} | Penerbangan: ${esc(j.penerbangan.replace(/\s+/g, " ").trim() || "-")}`;
  const html =
    `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:14px;color:#1f2a26;line-height:1.5">` +
    p("Yth. Bapak/Ibu<br>Manajemen Kantor Pusat dan Kantor Cabang<br>PT Gapura Angkasa<br>di Tempat") +
    KOSONG +
    KOSONG +
    p(`Berikut kami informasikan bahwa telah diterimanya keluhan/kritik/saran/rating rendah dari responden <b>Customer Satisfaction Survey (CSS) - JOUMPA ${jenis}</b>:`) +
    KOSONG +
    tabel(
      ["Station", "Nama Customer", "Kontak", "Feedback Kritik/Saran/Keluhan/Rekomendasi", "CSI"],
      [[esc(station || "-"), esc(j.nama || "-"), esc(j.hp || "-"), komentar, `<b>${j.csi === null ? "-" : formatIndex(j.csi)}</b>`]],
      "#0f3d2e",
      "#ffffff",
    ) +
    p(rincian, "font-size:13px;color:#4a5a53;") +
    KOSONG +
    p("<b>Rating Rendah</b>", "color:#0f3d2e;") +
    (j.rendah.length
      ? p("Responden/penumpang memberikan rating rendah pada pelayanan:") +
        tabel(["Area Layanan", "Pertanyaan Survei", "Nilai"], j.rendah.map((r) => [esc(r.area), esc(r.pertanyaan), `${r.nilai} / 5`]), "#e6efea", "#0f3d2e")
      : p("Tidak ada pertanyaan bernilai rendah")) +
    KOSONG +
    p("Mohon dapat ditindaklanjuti. Terima kasih.") +
    KOSONG +
    (tautan ? p(`<b style="color:#0f3d2e">Akses Dashboard CSS JOUMPA - Tindak Lanjut</b><br><a href="${esc(tautan)}" style="color:#0f6b4a">${esc(tautan)}</a>&nbsp;`) + KOSONG + KOSONG : KOSONG) +
    p("Hormat kami,<br>Customer Service PT Gapura Angkasa") +
    `</div>`;
  return { judul: `[CSS JOUMPA] ${station ? `${station} - ` : ""}Eskalasi Feedback Penumpang`, html };
}

/** Data karangan untuk uji kirim; tidak berasal dari responden mana pun. */
export const CONTOH: JawabanEmail = {
  segmen: "b2c",
  station: "CGK",
  nama: "Penumpang Contoh",
  hp: "0800-0000-0000",
  instansi: "",
  layanan: "Meet & Greet (contoh)",
  penerbangan: "XX-000, 01-Jan-2027",
  csi: 2.75,
  komentar: ["Ini data contoh untuk uji kirim, bukan keluhan sungguhan."],
  rendah: [{ area: "Area Contoh", pertanyaan: "Pertanyaan contoh", nilai: 2 }],
};
