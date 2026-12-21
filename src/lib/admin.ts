import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  ADMIN_COOKIE,
  AGATHA_NAME,
  AGATHA_SESSION_MS,
  agathaDashboardSecret,
  authSecret,
  followupAdminPin,
  readSession,
  safeEqual,
  signAgathaToken,
  signSession,
  verifyDashboardSession,
} from "./session";

export { ADMIN_COOKIE };

export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

export async function isAdmin(): Promise<boolean> {
  return verifyDashboardSession((await cookies()).get(ADMIN_COOKIE)?.value);
}

/** Memasang sesi dashboard Bu Agatha (30 hari). False bila akun Agatha atau dashboard belum dikonfigurasi. */
export async function setAgathaDashboardCookie(): Promise<boolean> {
  const secret = agathaDashboardSecret();
  if (!secret) return false;
  (await cookies()).set(ADMIN_COOKIE, await signAgathaToken({ exp: Date.now() + AGATHA_SESSION_MS, name: AGATHA_NAME }, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: AGATHA_SESSION_MS / 1000,
  });
  return true;
}

/** Dipakai di halaman dan server action admin; proxy saja tidak cukup sebagai pengaman. */
export async function requireAdmin(next = "/") {
  if (!(await isAdmin())) redirect(`/login?next=${encodeURIComponent(next)}`);
}

/** Sesi dashboard milik Bu Agatha (token berawalan "a."): sah dan belum kedaluwarsa. */
export async function isAgathaSession(): Promise<boolean> {
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  return Boolean(token?.startsWith("a.")) && (await verifyDashboardSession(token));
}

/**
 * Akses Bagikan dan Share Akses Cabang:
 * - denied: bukan admin, atau sesi Bu Agatha (tombolnya disembunyikan dan ditolak di server)
 * - locked: sesi admin dashboard, harus memasukkan PIN (= password admin Tindak Lanjut) dulu
 * - open  : PIN sudah dimasukkan dan masih berlaku
 */
export type ShareAccess = "denied" | "locked" | "open";

export const SHARE_UNLOCK_COOKIE = "joumpa_share_unlock";
export const SHARE_UNLOCK_MS = 30 * 60_000;

/** Kunci memuat PIN: mengganti FOLLOWUP_ADMIN_PASSWORD mengunci kembali semua sesi yang sudah terbuka. */
export function shareUnlockSecret(): string | null {
  const s = authSecret();
  const pin = followupAdminPin();
  return s && pin ? `${s}|share-unlock|${pin}` : null;
}

export async function shareAccess(): Promise<ShareAccess> {
  if (!(await isAdmin()) || (await isAgathaSession())) return "denied";
  const secret = shareUnlockSecret();
  if (!secret) return "locked";
  const session = await readSession<{ exp: number; scope?: string }>((await cookies()).get(SHARE_UNLOCK_COOKIE)?.value, secret);
  return session?.scope === "share" ? "open" : "locked";
}

/** Untuk server action: melempar galat bila Bagikan/Share Akses Cabang belum terbuka-kunci. */
export async function assertShare() {
  if ((await shareAccess()) !== "open") throw new Error("Tidak diizinkan.");
}

/** Memeriksa PIN dan memasang cookie buka-kunci. Pemanggil bertanggung jawab atas pembatas percobaan. */
export async function unlockShareWithPin(pin: string): Promise<boolean> {
  const secret = shareUnlockSecret();
  const expected = followupAdminPin();
  if (!secret || !expected || !(await isAdmin()) || (await isAgathaSession())) return false;
  if (!(await safeEqual(pin, expected))) return false;
  (await cookies()).set(SHARE_UNLOCK_COOKIE, await signSession({ exp: Date.now() + SHARE_UNLOCK_MS, scope: "share" }, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SHARE_UNLOCK_MS / 1000,
  });
  return true;
}
