import { clientIp, isGuessBlocked, recordMiss } from "@/lib/guess-limit";
import { safeEqual } from "@/lib/session";
import { supabaseConfigured } from "@/lib/followup/supabase-transport";
import { runSurveySync } from "@/lib/survey-sync";
import { kirimEskalasi } from "@/lib/followup/email-kirim";
import { redisKetat } from "@/lib/followup/kv";
import { getDashboardData } from "@/lib/sheets";
import { publicOrigin } from "@/lib/site-url";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Dipanggil pg_cron (lewat pg_net) di Supabase tiap 2 menit: menyalin baris baru/berubah dari Google Sheet survei ke Supabase.
 * Dijaga rahasia yang sama dengan cermin tracker (FOLLOWUP_MIRROR_SECRET, minimal 24 karakter). Hasilnya tidak memuat data survei.
 * Badan {"kind":"full"} memaksa salinan penuh; tambahan "force" hanya untuk melewati pengaman tab menyusut.
 */
export async function POST(request: Request) {
  const expected = process.env.FOLLOWUP_MIRROR_SECRET?.trim();
  if (!expected || expected.length < 24 || !supabaseConfigured()) return new Response("Sinkron belum dikonfigurasi.", { status: 503 });

  const ip = clientIp(request.headers);
  if (isGuessBlocked(ip)) return new Response("Terlalu banyak percobaan.", { status: 429 });

  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!given || !(await safeEqual(given, expected))) {
    recordMiss(ip);
    return new Response("Tidak sah.", { status: 401 });
  }

  let kind: "auto" | "full" = "auto";
  let force = false;
  try {
    const body = (await request.json()) as { kind?: string; force?: boolean };
    if (body.kind === "full") kind = "full";
    force = body.force === true;
  } catch {
    /* badan kosong = putaran otomatis */
  }
  const r = await runSurveySync({ kind, force });
  // Email eskalasi (mati secara bawaan). Gagal mengirim tidak pernah menggagalkan sinkron.
  let email;
  if (r.ran) {
    try {
      const origin = publicOrigin();
      email = await kirimEskalasi(
        { env: process.env, redis: redisKetat(), data: getDashboardData, fetch, now: Date.now, tautan: origin ? `${origin}/tindak-lanjut` : "" },
        r.changed,
      );
    } catch (err) {
      console.error("Email eskalasi gagal:", err instanceof Error ? err.message : err);
    }
  }
  return Response.json(
    { ran: r.ran, kind: r.kind, changed: r.changed, last: r.last, shareBackup: r.shareBackup, skipped: r.skipped, email, error: r.error ? "gagal, lihat sv_state.last_error" : undefined },
    { status: r.error ? 502 : 200 },
  );
}

export const GET = () => new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
