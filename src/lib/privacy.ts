/**
 * Penyamaran data pribadi di teks bebas responden (komentar, kutipan, ringkasan).
 * Dipakai saat jawaban survei dibaca dan saat baris tracker dibaca, sehingga tidak tampil di web, dokumen paket, export,
 * link laporan, dan akses cabang, serta tidak ikut tersimpan di database tracker.
 *
 * Yang disamarkan: alamat email, nomor telepon (8 digit atau lebih), akun media sosial (@nama).
 * Tidak dapat disamarkan: nama orang yang diketik di kalimat bebas.
 */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const HANDLE = /(^|[\s(])@[A-Za-z0-9_.]{3,}/g;
// Urutan angka dengan pemisah spasi, titik, strip, atau tanda kurung; panjang diperiksa sesudahnya.
const PHONE = /(?<![\w/])\+?\d[\d\s().-]{6,}\d(?![\w])/g;
const DATE_LIKE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/;

export const MASK_EMAIL = "[email disamarkan]";
export const MASK_PHONE = "[nomor disamarkan]";
export const MASK_HANDLE = "[akun disamarkan]";

export function scrubPersonal(text: string): string {
  if (!text) return text;
  return text
    .replace(EMAIL, MASK_EMAIL)
    .replace(PHONE, (m, offset: number, whole: string) => {
      const digits = m.replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 16) return m;
      if (DATE_LIKE.test(m.trim())) return m;
      // Nominal uang ("Rp 15.000.000") bukan nomor telepon.
      if (/rp\.?\s*$/i.test(whole.slice(Math.max(0, offset - 4), offset))) return m;
      return MASK_PHONE;
    })
    .replace(HANDLE, (_m, lead: string) => `${lead}${MASK_HANDLE}`);
}

/** Waktu kirim survei dibulatkan ke tanggal (tanpa jam) untuk tampilan yang tidak boleh membuka identitas. */
export const dateOnly = (submittedAt: string): string => submittedAt.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? submittedAt;
