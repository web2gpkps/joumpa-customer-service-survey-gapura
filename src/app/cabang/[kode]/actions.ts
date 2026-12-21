"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { startCabangSession } from "@/lib/followup/auth";
import { clientIp, isGuessBlocked, recordMiss } from "@/lib/guess-limit";
import { CODE_PATTERN, getLink, isDead, kindOf } from "@/lib/share-store";
import { getDashboardData } from "@/lib/sheets";

/**
 * Tombol "Tindak Lanjut" di halaman cabang: memeriksa link, memasang sesi Cabang untuk SATU stasiun pilihan (cookie sendiri, 12 jam), lalu
 * membuka menu Tindak Lanjut. Sesi ini hanya sah selama link masih aktif; diputus atau kedaluwarsa = tertutup saat itu juga.
 */
export async function masukTindakLanjut(kode: string, formData: FormData): Promise<void> {
  if (!CODE_PATTERN.test(String(kode))) redirect("/login");
  const back = `/cabang/${kode}`;

  const ip = clientIp(await headers());
  if (isGuessBlocked(ip)) redirect(back);

  let ok = false;
  try {
    const link = await getLink(kode);
    ok = Boolean(link && kindOf(link) === "cabang" && !isDead(link));
  } catch {
    ok = false;
  }
  if (!ok) {
    recordMiss(ip);
    redirect(back);
  }

  // Cabang yang dipilih harus salah satu stasiun di data survei (dicek di server, bukan percaya kiriman browser).
  const station = String(formData.get("station") ?? "").trim().toUpperCase();
  let known = false;
  try {
    const data = await getDashboardData();
    known = Object.values(data.segments).some((seg) => seg.responses.some((r) => r.station === station));
  } catch {
    known = false;
  }
  if (!known) redirect(back);
  if (!(await startCabangSession(kode, station))) redirect(back);
  redirect("/tindak-lanjut");
}
