import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_COOKIE, AGATHA_NAME, AGATHA_SESSION_MS, agathaDashboardSecret, signAgathaToken, verifyDashboardSession } from "./session";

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
