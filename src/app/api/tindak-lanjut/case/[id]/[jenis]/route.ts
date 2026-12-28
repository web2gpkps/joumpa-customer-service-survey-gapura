import { getRole } from "@/lib/followup/auth";
import { buildCasePdf, buildCaseWord, caseFileBase } from "@/lib/followup/case-docs";
import { responseDetail } from "@/lib/followup/candidates";
import { readTracker } from "@/lib/followup/tracker";
import { getDashboardData } from "@/lib/sheets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** ID tracker Joumpa: B2C-007 atau B2B-012 (jumlah digit bebas, baris lama mungkin tidak berlapis nol). */
const ID_PATTERN = /^B2[CB]-[0-9]{1,6}$/;

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/** Unduh laporan satu case: PDF (laporan final) atau Word (form tindak lanjut). Semua peran menu boleh mengunduh, kecuali akses cabang. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string; jenis: string }> }) {
  const role = await getRole();
  if (!role) return text("Tidak diizinkan.", 401);
  // Dokumen per case tidak untuk akses cabang (cabang memakai dokumen paket dan Export Excel).
  if (role === "cabang") return text("Tidak diizinkan.", 403);
  const { id, jenis } = await ctx.params;
  if (!ID_PATTERN.test(id) || (jenis !== "pdf" && jenis !== "word")) return text("Permintaan tidak valid.", 400);
  try {
    const snap = await readTracker({ fresh: true });
    const item = snap.items.find((i) => i.id === id);
    if (!item) return text("Case tidak ditemukan.", 404);
    const detail = item.responseId ? responseDetail(await getDashboardData(), item.segment, item.responseId) : null;
    const body = jenis === "pdf" ? buildCasePdf(item, detail) : await buildCaseWord(item, detail);
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": jenis === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${caseFileBase(item)}.${jenis === "pdf" ? "pdf" : "docx"}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("Gagal membuat dokumen case:", err);
    return text("Gagal membuat dokumen.", 500);
  }
}
