import { after } from "next/server";
import { getCabangStation, getRole } from "@/lib/followup/auth";
import { syncTracker } from "@/lib/followup/sync";
import { loadView } from "@/lib/followup/view";

export const dynamic = "force-dynamic";

/**
 * Polling ringan dari browser. Balasan 304 (tanpa isi) bila data tidak berubah. Sinkronisasi ke Google Sheet
 * dijalankan di belakang layar dan dibatasi satu kali per 60 detik untuk seluruh pengguna.
 */
export async function GET(request: Request) {
  const role = await getRole();
  if (!role) return new Response("Perlu login.", { status: 401, headers: { "Cache-Control": "no-store" } });
  const isCabang = role === "cabang";
  // Akses cabang hanya membaca: tidak memicu sinkronisasi yang menulis ke tracker.
  if (!isCabang) {
    after(async () => {
      await syncTracker({ minIntervalMs: 60_000 });
    });
  }

  try {
    // Sesi cabang: data dibatasi ke stasiun pilihannya di server.
    const station = isCabang ? await getCabangStation() : null;
    if (isCabang && !station) return new Response("Perlu login.", { status: 401, headers: { "Cache-Control": "no-store" } });
    const view = await loadView({ forCabang: isCabang, station: station ?? undefined });
    const etag = `"${view.version}"`;
    const headers = { "Cache-Control": "no-store", ETag: etag };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return Response.json(view, { headers });
  } catch (err) {
    console.error("Gagal memuat data tindak lanjut:", err);
    return Response.json({ error: "Gagal memuat data." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
