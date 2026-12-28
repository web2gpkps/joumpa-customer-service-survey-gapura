/**
 * Pengiriman email eskalasi: server -> flow Power Automate (webhook) -> Outlook customer.service@gapura.id.
 * Dipanggil sesudah sinkron survei berhasil (pg_cron, tiap 2 menit).
 *
 * SAKELAR: mati kecuali EMAIL_ESKALASI_AKTIF_SEJAK, EMAIL_WEBHOOK_URL, EMAIL_WEBHOOK_KODE, dan Upstash Redis semuanya ada.
 * Catatan terkirim di Upstash (joumpa:email:kirim:<id>), tanpa data responden. Ditandai SEBELUM dikirim: bila hasilnya
 * tidak pasti, tanda tetap "mengirim" dan tidak dikirim ulang otomatis.
 */
import type { ServerDashboardData } from "../sheets";
import { bacaAktifSejak, daftarEmail, jawabanEmail, susunEmail, waktuTidakTerbaca } from "./email-eskalasi";

export const BATAS_HARIAN = 100;
const BATAS_JALAN_MS = 20_000;
/** Tanpa baris baru, antrean tetap diperiksa sesekali (sisa kuota, gagal sebelumnya). */
const PERIKSA_ULANG_MS = 15 * 60_000;
const PREFIX = "joumpa:email:";

export type Perintah = (...args: (string | number)[]) => Promise<unknown>;

export interface Alat {
  env: Record<string, string | undefined>;
  redis: Perintah | null;
  data: () => Promise<ServerDashboardData>;
  fetch: typeof fetch;
  now: () => number;
}

export interface HasilKirim {
  aktif: boolean;
  terkirim: number;
  catatan?: string;
}

const hariWib = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

export async function kirimEskalasi(alat: Alat, barisBerubah: number): Promise<HasilKirim> {
  const aktifSejak = bacaAktifSejak(alat.env.EMAIL_ESKALASI_AKTIF_SEJAK);
  const url = alat.env.EMAIL_WEBHOOK_URL?.trim();
  const kode = alat.env.EMAIL_WEBHOOK_KODE?.trim();
  const redis = alat.redis;
  // Tanpa catatan yang tahan lama, tidak ada yang boleh dikirim.
  if (aktifSejak === null || !url?.startsWith("https://") || !kode || kode.length < 24 || !redis) return { aktif: false, terkirim: 0 };

  const jedaHabis = (await redis("SET", PREFIX + "periksa", "1", "NX", "PX", PERIKSA_ULANG_MS)) === "OK";
  if (!barisBerubah && !jedaHabis) return { aktif: true, terkirim: 0 };

  // Satu pengirim pada satu waktu: urutan terjaga. Kunci dibiarkan kedaluwarsa bila proses terputus.
  if ((await redis("SET", PREFIX + "kunci", "1", "NX", "PX", 90_000)) !== "OK") return { aktif: true, terkirim: 0, catatan: "putaran lain berjalan" };
  let terkirim = 0;
  try {
    const mulai = alat.now();
    const data = await alat.data();
    const tanpaWaktu = waktuTidakTerbaca(data);
    if (tanpaWaktu.length) console.warn(`Email eskalasi: waktu masuk ${tanpaWaktu.length} jawaban tidak terbaca, dilewati (${tanpaWaktu.slice(0, 10).join(", ")}).`);
    for (const antre of daftarEmail(data, aktifSejak)) {
      const tanda = PREFIX + "kirim:" + antre.id;
      if ((await redis("GET", tanda)) !== null) continue;
      const hari = PREFIX + "hari:" + hariWib(alat.now());
      if (Number(await redis("GET", hari)) >= BATAS_HARIAN) return { aktif: true, terkirim, catatan: "batas harian tercapai" };
      if (alat.now() - mulai > BATAS_JALAN_MS) return { aktif: true, terkirim, catatan: "dilanjutkan putaran berikutnya" };
      const jawaban = jawabanEmail(data, antre);
      if (!jawaban) continue;
      const surat = susunEmail(jawaban);
      if ((await redis("SET", tanda, "mengirim", "NX")) !== "OK") continue;
      await redis("INCR", hari);
      await redis("EXPIRE", hari, 3 * 86_400);

      let status = 0;
      try {
        const res = await alat.fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kode, judul: surat.judul, html: surat.html }),
          cache: "no-store",
          signal: AbortSignal.timeout(15_000),
        });
        status = res.status;
      } catch {
        /* jaringan atau waktu habis: tidak pasti */
      }
      if (status >= 200 && status < 300) {
        await redis("SET", tanda, "terkirim");
        terkirim++;
        continue;
      }
      // Ditolak dengan jelas (4xx): belum terkirim, boleh dicoba lagi. Selain itu tetap tertanda, dicek manusia.
      if (status >= 400 && status < 500) {
        await redis("DEL", tanda);
        await redis("DECR", hari);
      }
      // Berhenti supaya urutan tidak terlompati.
      console.error(`Email eskalasi: webhook menjawab ${status || "tanpa kepastian"} untuk jawaban ${antre.id}.`);
      return { aktif: true, terkirim, catatan: "pengiriman gagal" };
    }
    return { aktif: true, terkirim };
  } finally {
    await redis("DEL", PREFIX + "kunci").catch(() => {});
  }
}
