"use server";

import { headers } from "next/headers";
import { assertShare, isAdmin, requireAdmin, unlockShareWithPin } from "@/lib/admin";
import { parseScope, scopeToSearch } from "@/lib/filters";
import { clientIp, isGuessBlocked, recordMiss } from "@/lib/guess-limit";
import { clearSamplingCache } from "@/lib/sampling";
import { createLink, deleteAllInactiveLinks, deleteInactiveLink, listLinks, revokeLink, type ShareLink } from "@/lib/share-store";
import { clearSheetCache } from "@/lib/sheets";
import { runSurveySync } from "@/lib/survey-sync";

export async function refreshData() {
  await requireAdmin();
  // Muat ulang minta salinan Supabase menyusul Google Sheet lebih dulu (jeda minimum 20 detik di Supabase, tidak pernah menulis ke Google).
  await runSurveySync({ kind: "hint" }).catch(() => {});
  clearSheetCache();
  clearSamplingCache();
}

/**
 * PIN untuk membuka Bagikan dan Share Akses Cabang (sama dengan password admin Tindak Lanjut). Hanya sesi admin dashboard
 * biasa; sesi Bu Agatha ditolak. Percobaan salah dibatasi per IP (pembatas tebak kode: 20 per 10 menit).
 */
export async function unlockShare(pin: string): Promise<{ ok: boolean; error?: string }> {
  if (!(await isAdmin())) return { ok: false, error: "Tidak diizinkan." };
  const ip = clientIp(await headers());
  if (isGuessBlocked(ip)) return { ok: false, error: "Terlalu banyak percobaan. Coba lagi dalam beberapa menit." };
  if (await unlockShareWithPin(String(pin ?? "").slice(0, 200))) return { ok: true };
  recordMiss(ip);
  return { ok: false, error: "PIN salah." };
}

const BRANCH_DAYS = [7, 30, 90, 0] as const;

/** Link akses cabang: berlaku untuk semua cabang. days = 0 berarti tanpa batas waktu. */
export async function createBranchLink(days: number): Promise<ShareLink> {
  await assertShare();
  if (!(BRANCH_DAYS as readonly number[]).includes(days)) throw new Error("Masa berlaku tidak valid.");
  return createLink(days ? new Date(Date.now() + days * 86_400_000).toISOString() : undefined);
}

export async function listBranchLinks(): Promise<ShareLink[]> {
  await assertShare();
  return listLinks();
}

export async function revokeBranchLink(code: string): Promise<boolean> {
  await assertShare();
  return revokeLink(String(code));
}

export async function deleteBranchLink(code: string): Promise<boolean> {
  await assertShare();
  return deleteInactiveLink(String(code));
}

export async function deleteInactiveBranchLinks(): Promise<number> {
  await assertShare();
  return deleteAllInactiveLinks("cabang");
}

/* ── Link laporan (tombol Bagikan di halaman utama) ── */

/** Link laporan hanya-baca. Cakupan data dikunci di server saat link dibuat; days = 0 berarti tanpa batas waktu. */
export async function createReportLink(search: string, days: number): Promise<ShareLink> {
  await assertShare();
  if (!(BRANCH_DAYS as readonly number[]).includes(days)) throw new Error("Masa berlaku tidak valid.");
  // Dinormalkan lewat parser yang sama dengan halaman: hanya nilai yang dikenal yang tersimpan.
  const scope = scopeToSearch(parseScope(new URLSearchParams(String(search).slice(0, 8_000))));
  return createLink(days ? new Date(Date.now() + days * 86_400_000).toISOString() : undefined, { kind: "laporan", scope });
}

export async function listReportLinks(): Promise<ShareLink[]> {
  await assertShare();
  return listLinks("laporan");
}

export async function revokeReportLink(code: string): Promise<boolean> {
  await assertShare();
  return revokeLink(String(code));
}

export async function deleteReportLink(code: string): Promise<boolean> {
  await assertShare();
  return deleteInactiveLink(String(code));
}

export async function deleteInactiveReportLinks(): Promise<number> {
  await assertShare();
  return deleteAllInactiveLinks("laporan");
}
