import { getCabangStation, getRole } from "@/lib/followup/auth";
import { clientIp, isGuessBlocked, recordMiss } from "@/lib/guess-limit";
import { evidenceBackend, serveInfo, signedUrl } from "@/lib/followup/evidence-store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const text = (message: string, status: number, extra: Record<string, string> = {}) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...extra } });

const FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[a-z0-9]{2,5}$/;

/**
 * Tampilkan satu berkas evidence. Wajib sesi menu Tindak Lanjut (semua peran); akses cabang hanya untuk berkas stasiunnya.
 * Byte tidak lewat Vercel: dialihkan ke tautan bertanda tangan Supabase (1 jam) yang dipakai ulang supaya cache browser bekerja.
 * Bila batas tampil harian tercapai: dialihkan ke salinan Drive bila ada, selain itu 429 (kuota Supabase terlindungi).
 */
export async function GET(request: Request, ctx: { params: Promise<{ file: string }> }) {
  const role = await getRole();
  if (!role) return text("Tidak diizinkan.", 401);
  const ip = clientIp(request.headers);
  if (isGuessBlocked(ip)) return text("Terlalu banyak percobaan.", 429);
  const { file } = await ctx.params;
  const m = FILE.exec(file);
  if (!m || evidenceBackend() !== "supabase") return text("Berkas tidak ditemukan.", 404);
  const id = m[1];

  try {
    const info = await serveInfo(id);
    // Cabang hanya melihat berkas stasiunnya; selain itu dibalas sama seperti berkas yang tidak ada.
    if (!info.found || !info.path || (role === "cabang" && info.station !== (await getCabangStation()))) {
      if (role === "cabang") recordMiss(ip);
      return text("Berkas tidak ditemukan.", 404);
    }
    if (info.limit) {
      if (info.drive_url && /^https:\/\/(drive|docs)\.google\.com\//.test(info.drive_url)) {
        return new Response(null, { status: 302, headers: { Location: info.drive_url, "Cache-Control": "private, max-age=600" } });
      }
      return text("Batas tampil evidence hari ini tercapai. Coba lagi besok.", 429, { "Retry-After": "3600" });
    }
    const url = await signedUrl(info.path);
    return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, max-age=3000", "Referrer-Policy": "no-referrer" } });
  } catch (err) {
    console.error("Tampil evidence gagal:", err);
    return text("Evidence tidak dapat dimuat saat ini.", 502);
  }
}
