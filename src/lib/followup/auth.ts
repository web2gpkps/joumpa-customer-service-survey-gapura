/**
 * Akses menu Tindak Lanjut: tiga tingkat.
 * - admin   : password admin (akses penuh; sesi yang sama dengan dashboard utama)
 * - manager : FOLLOWUP_MANAGER_PASSWORD, boleh mengisi dan mengubah
 * - viewer  : FOLLOWUP_VIEWER_PASSWORD, hanya melihat
 *
 * Sesi manager/viewer memakai cookie sendiri yang ditandatangani dengan kunci turunan, sehingga cookie ini
 * tidak pernah sah sebagai sesi admin (dan sebaliknya).
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  AGATHA_NAME,
  AGATHA_SESSION_MS,
  agathaMenuSecret,
  authSecret,
  readAgathaToken,
  readSession,
  signAgathaToken,
} from "../session";
import { ROLE_LABEL, canEdit, type Role } from "./types";

export const FOLLOWUP_COOKIE = "joumpa_tindak_lanjut";
export const FOLLOWUP_SESSION_MS = 12 * 60 * 60 * 1000;

export const followupSecret = (): string | null => {
  const s = authSecret();
  return s ? `${s}|tindak-lanjut` : null;
};

/** Memasang sesi menu Bu Agatha (Management, 30 hari), diberi kunci terpisah yang memuat password Agatha. */
export async function setAgathaMenuCookie(): Promise<void> {
  const secret = agathaMenuSecret();
  if (!secret) return;
  (await cookies()).set(FOLLOWUP_COOKIE, await signAgathaToken({ exp: Date.now() + AGATHA_SESSION_MS, role: "manager", name: AGATHA_NAME }, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: AGATHA_SESSION_MS / 1000,
  });
}

/** Keluar dari dashboard: bila sesi menu yang terbuka milik Bu Agatha (token berawalan "a."), ikut ditutup. */
export async function clearAgathaMenuCookie(): Promise<void> {
  const jar = await cookies();
  if (jar.get(FOLLOWUP_COOKIE)?.value?.startsWith("a.")) jar.delete(FOLLOWUP_COOKIE);
}

async function readAgathaMenuSession() {
  const secret = agathaMenuSecret();
  if (!secret) return null;
  const session = await readAgathaToken<{ exp: number; role?: string; name?: string }>((await cookies()).get(FOLLOWUP_COOKIE)?.value, secret);
  return session?.name === AGATHA_NAME && session.role === "manager" ? session : null;
}

/** Nama pelaku untuk kolom "Diubah Oleh": nama akun pribadi bila ada, selain itu nama peran. */
export async function actorLabel(role: Role): Promise<string> {
  return role === "manager" && (await readAgathaMenuSession()) ? AGATHA_NAME : ROLE_LABEL[role];
}

/**
 * Peran diambil HANYA dari sesi menu ini. Sesi admin dashboard utama tidak otomatis membuka menu: admin pun harus
 * memasukkan salah satu dari tiga password di halaman masuk Tindak Lanjut (lalu sesi menu berlaku 12 jam).
 */
export async function getRole(): Promise<Role | null> {
  if ((await cookies()).get(FOLLOWUP_COOKIE)?.value?.startsWith("a.")) return (await readAgathaMenuSession()) ? "manager" : null;
  const secret = followupSecret();
  if (!secret) return null;
  const session = await readSession<{ exp: number; role?: string }>((await cookies()).get(FOLLOWUP_COOKIE)?.value, secret);
  return session?.role === "admin" || session?.role === "manager" || session?.role === "viewer" ? session.role : null;
}

/** Untuk halaman: tanpa sesi diarahkan ke halaman masuk. */
export async function requireRole(): Promise<Role> {
  const role = await getRole();
  if (!role) redirect("/tindak-lanjut/masuk");
  return role;
}

/** Untuk server action dan route: melempar galat bila tidak berhak mengubah data. */
export async function requireEditor(): Promise<"admin" | "manager"> {
  const role = await getRole();
  if (!canEdit(role)) throw new Error("Tidak berwenang mengubah data.");
  return role;
}
