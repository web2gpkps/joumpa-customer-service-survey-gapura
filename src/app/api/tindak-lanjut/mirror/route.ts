import { clientIp, isGuessBlocked, recordMiss } from "@/lib/guess-limit";
import { safeEqual } from "@/lib/session";
import { cleanupStaleEvidence, cloneToDrive } from "@/lib/followup/evidence-store";
import { runMirror } from "@/lib/followup/mirror";
import { supabaseConfigured } from "@/lib/followup/supabase-transport";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Dipanggil pg_cron (lewat pg_net) di Supabase hanya bila ada baris yang belum dicerminkan ke Google Sheet.
 * Dijaga rahasia FOLLOWUP_MIRROR_SECRET (minimal 24 karakter). Hasilnya tidak memuat data tracker.
 */
export async function POST(request: Request) {
  const expected = process.env.FOLLOWUP_MIRROR_SECRET?.trim();
  if (!expected || expected.length < 24 || !supabaseConfigured()) return new Response("Cermin belum dikonfigurasi.", { status: 503 });

  const ip = clientIp(request.headers);
  if (isGuessBlocked(ip)) return new Response("Terlalu banyak percobaan.", { status: 429 });

  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!given || !(await safeEqual(given, expected))) {
    recordMiss(ip);
    return new Response("Tidak sah.", { status: 401 });
  }

  let kind: "push" | "full" = "push";
  try {
    const body = (await request.json()) as { kind?: string };
    if (body.kind === "full") kind = "full";
  } catch {
    /* badan kosong = push biasa */
  }
  const report = await runMirror(kind);
  // Putaran penuh harian: sekalian salin evidence ke Drive (tidur bila Apps Script belum dipasang) dan bersihkan unggahan setengah jalan.
  if (kind === "full") {
    await cloneToDrive(10).catch(() => undefined);
    await cleanupStaleEvidence().catch(() => undefined);
  }
  return Response.json({ ran: report.ran, rows: report.rows, tabs: report.tabs, skipped: report.skipped, error: report.error ? "gagal, lihat sync_state.last_error" : undefined }, { status: report.error ? 502 : 200 });
}

export const GET = () => new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
