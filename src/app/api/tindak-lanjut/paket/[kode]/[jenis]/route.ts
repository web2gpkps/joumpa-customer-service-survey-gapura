import { getCabangStation, getRole } from "@/lib/followup/auth";
import { contactsOf } from "@/lib/followup/candidates";
import { buildPackageExcel, buildPackagePdf, buildPackageWord, packageFileBase } from "@/lib/followup/package-docs";
import { PKG_PATTERN } from "@/lib/followup/package-core";
import { PackageError, findPackage, itemsOfPackage } from "@/lib/followup/package-service";
import { getDashboardData } from "@/lib/sheets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/** Unduh PDF (laporan), Excel atau Word (form balasan) satu paket. Semua peran yang sudah masuk menu boleh mengunduh. */
export async function GET(_request: Request, ctx: { params: Promise<{ kode: string; jenis: string }> }) {
  const role = await getRole();
  if (!role) return text("Tidak diizinkan.", 401);
  const { kode, jenis } = await ctx.params;
  if (!PKG_PATTERN.test(kode) || (jenis !== "pdf" && jenis !== "excel" && jenis !== "word")) return text("Permintaan tidak valid.", 400);
  try {
    const pkg = await findPackage(kode);
    // Akses cabang hanya boleh mengunduh paket stasiun pilihannya.
    if (role === "cabang" && pkg.station !== (await getCabangStation())) return text("Paket tidak ditemukan.", 404);
    const items = await itemsOfPackage(pkg);
    const base = packageFileBase(pkg);
    const contacts = contactsOf(await getDashboardData(), items);
    const body = jenis === "pdf" ? buildPackagePdf(pkg, items, contacts) : jenis === "word" ? await buildPackageWord(pkg, items, contacts) : await buildPackageExcel(pkg, items, contacts);
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": jenis === "pdf" ? "application/pdf" : jenis === "word" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${base}.${jenis === "pdf" ? "pdf" : jenis === "word" ? "docx" : "xlsx"}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof PackageError) return text(err.message, 404);
    console.error("Gagal membuat dokumen paket:", err);
    return text("Gagal membuat dokumen.", 500);
  }
}
