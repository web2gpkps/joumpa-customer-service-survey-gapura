/**
 * Cadangan link bagikan di Supabase. Upstash Redis tetap sumber utama; ini hanya salinan.
 *
 * Aturan keras (permintaan pemilik): link yang DIHAPUS di aplikasi juga dihapus di sini, dan link yang DIPUTUS ditandai
 * diputus, supaya akses yang sudah dicabut tidak pernah terbuka lagi lewat cadangan. Cadangan hanya dibaca bila Upstash
 * tidak bisa dihubungi (bukan bila link "tidak ditemukan": tidak ada penghidupan kembali link yang sudah dihapus).
 * Hanya aktif bila penyimpanan utama adalah Upstash dan Supabase dikonfigurasi (pengembangan lokal memakai berkas dan
 * tidak menyentuh database produksi). Semua operasi ini "upaya terbaik": gagal dicatat, tidak menggagalkan aplikasi;
 * rekonsiliasi berkala (reconcileShareBackup) merapikan sisa.
 */
import { rpc, supabaseConfigured } from "./followup/supabase-transport";
import type { ShareLink } from "./share-store";

export const backupEnabled = (): boolean =>
  supabaseConfigured() && Boolean((process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL) && (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN));

export async function backupUpsert(link: ShareLink): Promise<void> {
  if (!backupEnabled()) return;
  try {
    await rpc("sl_upsert", { p_link: link });
  } catch (err) {
    console.error("Cadangan link gagal disimpan:", err instanceof Error ? err.message : err);
  }
}

export async function backupDelete(code: string): Promise<void> {
  if (!backupEnabled()) return;
  try {
    await rpc("sl_delete", { p_code: code });
  } catch (err) {
    console.error("Cadangan link gagal dihapus:", err instanceof Error ? err.message : err);
  }
}

/** Link dari cadangan, atau null (tidak ada / tidak aktif / gagal). Hanya dipakai saat Upstash tidak terjangkau. */
export async function backupGet(code: string): Promise<ShareLink | null> {
  if (!backupEnabled()) return null;
  try {
    return (await rpc<ShareLink | null>("sl_get", { p_code: code })) ?? null;
  } catch {
    return null;
  }
}

/** Samakan cadangan dengan Upstash: simpan semua link yang ada, buang yang sudah tidak ada. Mengembalikan jumlah yang dibuang. */
export async function backupReconcile(links: ShareLink[]): Promise<number> {
  for (const l of links) await rpc("sl_upsert", { p_link: l });
  const existing = (await rpc<string[]>("sl_codes")) ?? [];
  // Daftar kosong dari Upstash padahal cadangan berisi banyak: kemungkinan gangguan, jangan membuang apa pun.
  if (links.length === 0 && existing.length > 3) return 0;
  return (await rpc<number>("sl_prune", { p_keep: links.map((l) => l.code) })) ?? 0;
}
