/**
 * Email eskalasi JOUMPA: memilih jawaban yang layak diemail dan menyusun judul + HTML (format sama dengan CSS Airline, commit 10bfccb).
 * Murni, tidak mengirim apa pun. Pengiriman ada di email-kirim.ts.
 */
import type { ServerDashboardData } from "../sheets";
import { formatIndex } from "../scoring";
import { SEGMENT_IDS, SEGMENT_META, type Segment } from "../survey-config";
import { analyzeText, keluhanDiBest, layakEmail } from "./baca-teks-email";

/** Area dengan butir bernilai sampai angka ini masuk tabel rating rendah (skala 1 sampai 5). */
const NILAI_RENDAH_MAKS = 3;
const TAUTAN_CABANG = "https://css-joumpa-station-access-gapura-oneclick.pages.dev";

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

/** Kolom "Submitted at" dari Tally memakai UTC. Sheet menulis jam tanpa nol depan ("2026-12-18 3:28:28"). */
export function waktuMasuk(submittedAt: string): number {
  const m = submittedAt.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2})(:\d{2}(:\d{2})?)$/);
  return m ? Date.parse(`${m[1]}T${m[2].padStart(2, "0")}${m[3]}Z`) : NaN;
}

/** Jawaban yang waktunya tidak terbaca tidak pernah diemail. Hanya segmen dan nomor baris Sheet, tanpa data responden. */
export function waktuTidakTerbaca(data: ServerDashboardData): string[] {
  return SEGMENT_IDS.flatMap((segmen) =>
    data.segments[segmen].responses.filter((r) => Number.isNaN(waktuMasuk(r.submittedAt))).map((r) => `${segmen} baris ${r.rowIndex + 2}`),
  );
}

export interface JawabanEmail {
  segmen: Segment;
  station: string;
  nama: string;
  hp: string;
  /** Kosong selama form survei belum menanyakan email. */
  email: string;
  /** B2B saja. */
  instansi: string;
  layanan: string;
  /** B2C: nomor penerbangan & tanggal, teks asli penumpang. */
  penerbangan: string;
  csi: number | null;
  /** Kolom "Submitted at" apa adanya (UTC). */
  masuk: string;
  /** Teks yang ditampilkan di kolom feedback. */
  komentar: string[];
  /** Satu baris per area; nilai = rata-rata jawaban responden di area itu. */
  rendah: { area: string; nilai: number }[];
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

export function jawabanEmail(data: ServerDashboardData, { id, segmen }: Antrean): JawabanEmail | null {
  const seg = data.segments[segmen];
  const r = seg.responses.find((x) => x.id === id);
  if (!r) return null;
  const row = seg.rows[r.rowIndex] ?? [];
  const kolom = (re: RegExp) => sel(row, seg.headers.findIndex((h) => re.test(h)));
  const { improve, suggestion, best } = r.comments;
  const komentar = [improve, suggestion].filter((t) => analyzeText(t).kind !== "kosong");
  if (keluhanDiBest(best)) komentar.push(best);
  // Skor berurutan menurut bagian lalu butirnya.
  let awal = 0;
  const rendah = seg.sections.flatMap((s) => {
    const skor = r.scores.slice(awal, (awal += s.statements.length));
    return skor.some((v) => v !== null && v <= NILAI_RENDAH_MAKS) ? [{ area: s.title, nilai: rata(skor)! }] : [];
  });
  return {
    segmen,
    station: r.station,
    nama: kolom(/^\s*(\d+\.\s*)?nama penumpang/i),
    hp: kolom(/nomor hp|no\.?\s?hp/i),
    email: kolom(/^\s*(\d+\.\s*)?(alamat\s+)?e-?mail\b/i),
    instansi: r.institution,
    layanan: r.services.join(", "),
    penerbangan: kolom(/nomor penerbangan/i),
    csi: rata(r.scores),
    masuk: r.submittedAt,
    komentar: [...new Set(komentar.map((t) => t.trim()).filter(Boolean))],
    rendah,
  };
}

const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
/** Tanggal WIB "28-Des-2026" dari kolom "Submitted at" (UTC + 7); kosong bila tidak terbaca. */
export function tanggalWib(submittedAt: string): string {
  const ms = waktuMasuk(submittedAt);
  if (Number.isNaN(ms)) return "";
  const [tahun, bulan, hari] = new Date(ms + 7 * 3_600_000).toISOString().split(/[-T]/);
  return `${hari}-${BULAN[Number(bulan) - 1]}-${tahun}`;
}

// Kolom isian penumpang tidak pernah disalin mentah: hanya yang berbentuk nomor penerbangan yang tampil,
// sehingga tanggal ketikan (apa pun ejaannya) tidak ikut. Satu-satunya tanggal di email adalah tanggal masuk.
const MASKAPAI =
  "GA|QG|JT|ID|IU|IW|IP|IN|IL|SJ|8B|QZ|AK|FD|D7|OD|FY|MH|SQ|TR|3K|JQ|VJ|VN|TG|PR|5J|CX|HX|CZ|CA|MU|MF|HU|NH|JL|KE|OZ|7C|BR|CI|EK|EY|QR|SV|TK|WY|GF|KL|LH|AF|BA|QF|UA|DL|SU|UL|AI|6E|BI|FS|RI|WG|KS|HT|GT|ZE|T7|3U";
const KODE = new RegExp(`(?<![A-Z0-9])(${MASKAPAI})[\\s.-]{0,3}(\\d{2,4})(?!\\d)`, "g");
const BLN = "(?:JAN|[FP]EB|MAR|APR|MEI|MAY|JUN|JUL|AGU|AUG|AGT|SEP|O[CK]|N[OE][VPB]|DE[SC]|DSE)";
/** Sesudah angka 1-31: nama bulan atau "/12/2026", artinya angka itu tanggal, bukan nomor penerbangan. */
const SISA_TANGGAL = new RegExp(`^(?:\\s*[/.,\\p{Pd}]?\\s*${BLN}|\\s*[/.,\\p{Pd}]\\s*(?:0?[1-9]|1[0-2])\\s*[/.,\\p{Pd}]\\s*(?:20)?\\d\\d(?!\\d)|\\s+(?:0?[1-9]|1[0-2])\\s+20\\d\\d(?!\\d))`, "u");

/** Kode maskapai dikenal + nomor, sebagai "XX-000"; kode booking dan tanggal dilewati. */
function kodeDikenal(raw: string): string {
  const besar = raw.replace(/\s+/g, " ").trim().toUpperCase();
  const kode = [...besar.matchAll(KODE)].flatMap((m) => {
    const sesudah = besar.slice(m.index + m[0].length);
    // Huruf menempel sesudah angka = kode booking, bukan nomor penerbangan.
    if (/^[A-Z]/.test(sesudah) || (Number(m[2]) <= 31 && SISA_TANGGAL.test(sesudah))) return [];
    return [`${m[1]}-${m[2]}`];
  });
  return [...new Set(kode)].join(" & ");
}

/** Sebelum angka tanpa kode maskapai: nomor urut (SEQ, #), jam, tahun, atau tanggal; bukan nomor penerbangan. */
const BUKAN_FLIGHT = new RegExp(`(?:#|\\b(?:SEQ|JAM|PKL|PUKUL|TH|TAHUN|TGL|TANGGAL)|${BLN}[A-Z]*)[\\s/.,:\\p{Pd}]*$`, "iu");

/** "XX-000" atau "JT-34 & JT-35"; kode tak dikenal tampil seperti diketik ("G607"); selain itu kosong. */
export function nomorPenerbangan(raw: string): string {
  const kode = kodeDikenal(raw);
  if (kode) return kode;
  const teks = raw.replace(/\s+/g, " ").trim();
  // Angka 3-4 digit (bukan tahun), dengan huruf di depannya bila ada.
  for (const m of teks.matchAll(/(?<![A-Za-z0-9])(?:(?:[A-Za-z]{1,3}\d?|\d[A-Za-z])[\s-]?)??\d{3,4}(?![A-Za-z0-9])/g)) {
    const [awalan] = /^\D*/.exec(m[0]) ?? [""];
    if (/20[2-3]\d$/.test(m[0]) || BUKAN_FLIGHT.test(teks.slice(0, m.index) + awalan)) continue;
    return m[0];
  }
  return "";
}

/** Semua data responden lewat sini sebelum masuk HTML. */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const sel_ = (tag: "th" | "td", isi: string, gaya = "", lebar = 1) =>
  `<${tag}${lebar > 1 ? ` colspan="${lebar}"` : ""} style="border:1px solid #c5d3cc;padding:6px;text-align:left;vertical-align:top;font-size:10px;${gaya}">${isi}</${tag}>`;

/** `kosong` = isi satu baris selebar tabel bila tidak ada data. */
const tabel = (judul: string[], baris: string[][], kosong = "", lebar: string[] = []) =>
  `<table style="border-collapse:collapse;width:100%;font-size:10px">` +
  `<tr>${judul.map((j, i) => sel_("th", j, `background:#0f3d2e;color:#ffffff;${lebar[i] ? `width:${lebar[i]};` : ""}`)).join("")}</tr>` +
  baris.map((b) => `<tr>${b.map((c) => sel_("td", c)).join("")}</tr>`).join("") +
  (baris.length ? "" : `<tr>${sel_("td", kosong, "", judul.length)}</tr>`) +
  `</table>`;

/** Teks panjang boleh patah di mana saja supaya tabel muat di layar HP. */
const patah = (html: string) => `<div style="overflow-wrap:anywhere;word-break:break-word">${html}</div>`;

/**
 * Cadangan bila klien email membuang style di atas: <wbr> sesudah tanda @ . _ - / dan tiap 12 huruf tanpa spasi.
 * Sekaligus meng-escape; spasi dan baris baru dibiarkan.
 */
const lipat = (teks: string) =>
  teks
    .split(/(\s+)/)
    .map((kata) => (kata.match(/[^\s@._/-]{1,12}[@._/-]*|[@._/-]+/gu) ?? [kata]).map(esc).join("<wbr>"))
    .join("");

/** Isi kosong atau hanya tanda hubung dianggap tidak ada, supaya tidak ada label menggantung. */
const isi = (s: string) => (/^[\s\p{Pd}−]*$/u.test(s) ? "" : s.trim());

/** Baris di bawah tabel. B2C: ["Layanan: …", "Flight : GA-402"]; B2B: layanan saja. Tanggal masuk menyusul bagian terakhir. */
function infoLayanan(j: JawabanEmail): string[] {
  const layanan = isi(j.layanan) && `Layanan: ${isi(j.layanan)}`;
  const nomor = j.segmen === "b2c" ? nomorPenerbangan(isi(j.penerbangan)) : "";
  return [layanan, nomor && `Flight : ${nomor}`].filter(Boolean);
}

/**
 * Paragraf tanpa margin: jarak antar bagian diatur hanya oleh baris KOSONG, supaya sama di semua klien email.
 * Rata kanan-kiri (kecuali diminta lain); satu baris = satu paragraf, karena Outlook desktop merenggangkan baris yang diakhiri <br>.
 */
const p = (isi: string, gaya = "", rata: "justify" | "left" = "justify") => `<p style="margin:0;font-size:11px;text-align:${rata};${gaya}">${isi}</p>`;
const KOSONG = p("&nbsp;");

export function susunEmail(j: JawabanEmail): { judul: string; html: string } {
  const station = j.station.replace(/[|\r\n]+/g, " ").replace(/^[\s\p{Pd}−]+$/u, "").trim();
  const jenis = SEGMENT_META[j.segmen].label;
  const b2b = j.segmen === "b2b";
  const email = j.email && `<a href="mailto:${esc(j.email)}" style="color:#0f6b4a">${lipat(j.email)}</a>`;
  const kontak = [j.hp && lipat(j.hp), email].filter(Boolean).join("<br>") || "-";
  const tanggal = tanggalWib(j.masuk);
  // Tanggal tidak dipotong di tengah; di layar sempit seluruhnya turun ke baris baru.
  const waktu = tanggal && `<span style="white-space:nowrap">${tanggal}</span>`;
  const bagian = infoLayanan(j).map(lipat);
  const terakhir = bagian.pop() ?? "";
  const info = [...bagian, [terakhir, waktu].filter(Boolean).join(", ")].filter(Boolean).join(" | ");
  const komentar = j.komentar.map((t) => lipat(t).replace(/\r?\n/g, "<br>")).join("<br><br>") || "Tidak ada komentar tertulis";
  const html =
    `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:11px;color:#1f2a26;line-height:1.5">` +
    p("Kepada Yth.<br>Manajemen PT Gapura Angkasa", "", "left") +
    KOSONG +
    p(`Berikut kami informasikan bahwa telah diterimanya keluhan/kritik/saran/rating rendah dari responden <b>CSS JOUMPA - ${jenis}:</b>`, "", "left") + // rata kiri: justify merenggangkan kata di HP
    KOSONG +
    tabel(
      ["Station", "Nama Customer", ...(b2b ? ["Instansi/<wbr>Perusahaan"] : []), "Kontak", "Feedback Kritik/<wbr>Saran/<wbr>Keluhan/<wbr>Rekomendasi", "CSI"],
      [[
        patah(lipat(station || "-")),
        patah(lipat(j.nama || "-")),
        ...(b2b ? [patah(lipat(j.instansi || "-"))] : []),
        patah(kontak),
        patah(komentar),
        `<b style="white-space:nowrap">${j.csi === null ? "-" : formatIndex(j.csi)}</b>`,
      ]],
      "",
      b2b ? ["12%", "16%", "18%", "19%", "26%", "9%"] : ["13%", "21%", "27%", "30%", "9%"],
    ) +
    (info ? p(info, "color:#4a5a53;", "left") : "") +
    KOSONG +
    p("<b>Rating rendah pada pelayanan:</b>", "color:#0f3d2e;") +
    tabel(
      ["Area Layanan", "Nilai"],
      j.rendah.map((r) => [esc(r.area), formatIndex(r.nilai)]),
      "Tidak ada penilaian area layanan bernilai rendah",
    ) +
    KOSONG +
    p(`<b style="color:#0f3d2e">Akses Dashboard CSS JOUMPA - Akses Cabang</b>`) +
    p(`<a href="${TAUTAN_CABANG}" style="color:#0f6b4a">${TAUTAN_CABANG}</a>&nbsp;`) +
    `</div>`;
  // Subjek: "[CSS JOUMPA B2C] CGK — 2.75" (CSI memakai titik, hanya di subjek).
  const judul = [station, j.csi === null ? "" : formatIndex(j.csi).replace(",", ".")].filter(Boolean).join(" — ");
  return { judul: `[CSS JOUMPA ${jenis}] ${judul}`.trim(), html };
}

/** Data karangan untuk uji kirim; tidak berasal dari responden mana pun. */
export const CONTOH: JawabanEmail = {
  segmen: "b2c",
  station: "CGK",
  nama: "Penumpang Contoh",
  hp: "0800-0000-0000",
  email: "contoh@example.com",
  instansi: "",
  layanan: "Meet & Greet (contoh)",
  penerbangan: "GA 000 15 Januari 2027",
  csi: 2.75,
  masuk: "2026-12-28 3:05:00",
  komentar: ["Ini data contoh untuk uji kirim, bukan keluhan sungguhan."],
  rendah: [{ area: "Area Contoh", nilai: 2 }],
};
