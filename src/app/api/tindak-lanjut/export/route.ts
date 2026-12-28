import { getCabangStation, getRole } from "@/lib/followup/auth";
import { contactsOf } from "@/lib/followup/candidates";
import { buildItemsExcel } from "@/lib/followup/items-excel";
import { readTracker } from "@/lib/followup/tracker";
import { getDashboardData } from "@/lib/sheets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** ID tracker Joumpa: B2C-007 atau B2B-012 (jumlah digit bebas). */
const ID_PATTERN = /^B2[CB]-[0-9]{1,6}$/;

const MAX_IDS = 5000;
const MAX_BODY = 400_000;

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/**
 * Export Excel daftar Tindak Lanjut. Browser mengirim ID case yang sedang tampil (sesuai filter di layar), server
 * mengambil isinya dari tracker lalu menyusun berkas. Semua peran menu boleh mengekspor; memuat kontak responden.
 */
export async function POST(request: Request) {
  const role = await getRole();
  if (!role) return text("Tidak diizinkan.", 401);

  // Permintaan lintas situs ditolak (pelindung CSRF tambahan di atas cookie SameSite).
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== request.headers.get("host")) return text("Asal permintaan tidak sah.", 403);
    } catch {
      return text("Asal permintaan tidak sah.", 403);
    }
  }
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return text("Permintaan tidak valid.", 415);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return text("Permintaan terlalu besar.", 413);

  let ids: string[];
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return text("Permintaan terlalu besar.", 413);
    const body = JSON.parse(raw) as { ids?: unknown };
    if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > MAX_IDS) return text("Permintaan tidak valid.", 400);
    if (!body.ids.every((x): x is string => typeof x === "string" && ID_PATTERN.test(x))) return text("Permintaan tidak valid.", 400);
    ids = [...new Set(body.ids)];
  } catch {
    return text("Permintaan tidak valid.", 400);
  }

  try {
    const snap = await readTracker({ fresh: true });
    const byId = new Map(snap.items.map((i) => [i.id, i]));
    // Urutan mengikuti daftar di layar; ID yang sudah tidak ada di tracker dilewati.
    // Akses cabang: ID dari stasiun lain dibuang di server.
    const station = role === "cabang" ? await getCabangStation() : null;
    if (role === "cabang" && !station) return text("Tidak diizinkan.", 401);
    const items = ids.flatMap((id) => (byId.has(id) && (!station || byId.get(id)!.station === station) ? [{ ...byId.get(id)!, history: "" }] : []));
    if (items.length === 0) return text("Tidak ada case yang cocok.", 404);
    const body = await buildItemsExcel(items, contactsOf(await getDashboardData(), items));
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="Tindak-Lanjut-Joumpa_${day}.xlsx"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("Gagal membuat export Excel:", err);
    return text("Gagal membuat berkas.", 500);
  }
}
