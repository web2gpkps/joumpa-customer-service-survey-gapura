/**
 * Akses menu Tindak Lanjut: tiga tingkat.
 * - admin   : password admin (akses penuh; sesi yang sama dengan dashboard utama)
 * - manager : FOLLOWUP_MANAGER_PASSWORD, boleh mengisi dan mengubah
 * - viewer  : FOLLOWUP_VIEWER_PASSWORD, hanya melihat
 *
 * Sesi manager/viewer memakai cookie sendiri yang ditandatangani dengan kunci turunan, sehingga cookie ini
 * tidak pernah sah sebagai sesi admin (dan sebaliknya).
 */
import { PREVIEW_MESSAGE, previewOn } from "../preview";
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
  signSession,
} from "../session";
import { getLink, isDead, kindOf } from "../share-store";
import { ROLE_LABEL, canEdit, canReply, type Role } from "./types";

export const FOLLOWUP_COOKIE = "joumpa_tindak_lanjut";
export const FOLLOWUP_SESSION_MS = 12 * 60 * 60 * 1000;

/** Sesi Cabang: cookie sendiri, hanya sah selama link akses cabang asalnya masih aktif (dicek ulang tiap permintaan). */
export const CABANG_COOKIE = "joumpa_cabang_tl";
export const CABANG_SESSION_MS = 12 * 60 * 60 * 1000;
export const STATION_PATTERN = /^[A-Z0-9]{2,6}$/;
const cabangSecret = (): string | null => {
  const s = authSecret();
  return s ? `${s}|cabang-tindak-lanjut` : null;
};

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
  if (role === "cabang") {
    const station = await getCabangStation();
    return station ? `Cabang ${station}` : ROLE_LABEL.cabang;
  }
  return role === "manager" && (await readAgathaMenuSession()) ? AGATHA_NAME : ROLE_LABEL[role];
}

/** Memulai sesi Cabang untuk link dan stasiun yang sudah divalidasi pemanggil. Kode link dan stasiun ikut di cookie (satu sesi, satu cabang). */
export async function startCabangSession(kode: string, station: string): Promise<boolean> {
  if (!STATION_PATTERN.test(station)) return false;
  const secret = cabangSecret();
  if (!secret) return false;
  (await cookies()).set(CABANG_COOKIE, await signSession({ exp: Date.now() + CABANG_SESSION_MS, role: "cabang", kode, station }, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: CABANG_SESSION_MS / 1000,
  });
  return true;
}

export async function clearCabangSession(): Promise<void> {
  (await cookies()).delete(CABANG_COOKIE);
}

/**
 * Kode link dan stasiun untuk sesi Cabang yang masih sah, atau null. Link dibaca ulang dari penyimpanan tiap kali, jadi
 * "Putus" atau kedaluwarsa menutup akses cabang saat itu juga. Gangguan penyimpanan = tertutup.
 */
export async function getCabangSession(): Promise<{ kode: string; station: string } | null> {
  const secret = cabangSecret();
  if (!secret) return null;
  const session = await readSession<{ exp: number; role?: string; kode?: string; station?: string }>((await cookies()).get(CABANG_COOKIE)?.value, secret);
  // Sesi tanpa stasiun (belum memilih cabang) tidak sah: pengguna harus memilih cabang lagi.
  if (session?.role !== "cabang" || typeof session.kode !== "string" || typeof session.station !== "string" || !STATION_PATTERN.test(session.station)) return null;
  try {
    const link = await getLink(session.kode);
    return link && kindOf(link) === "cabang" && !isDead(link) ? { kode: session.kode, station: session.station } : null;
  } catch {
    return null;
  }
}

export async function getCabangKode(): Promise<string | null> {
  return (await getCabangSession())?.kode ?? null;
}

/** Kode stasiun yang dipilih sesi Cabang (mis. "DPS"), atau null. Semua data Tindak Lanjut cabang dibatasi ke stasiun ini di server. */
export async function getCabangStation(): Promise<string | null> {
  return (await getCabangSession())?.station ?? null;
}

/**
 * Peran diambil HANYA dari sesi menu ini. Sesi admin dashboard utama tidak otomatis membuka menu: admin pun harus
 * memasukkan salah satu dari tiga password di halaman masuk Tindak Lanjut (lalu sesi menu berlaku 12 jam).
 */
export async function getRole(): Promise<Role | null> {
  const menuRole = await getMenuRole();
  if (menuRole) return menuRole;
  // Tanpa sesi menu: sesi Cabang (dari tombol Tindak Lanjut di halaman akses cabang) bila link-nya masih aktif.
  return (await getCabangKode()) ? "cabang" : null;
}

async function getMenuRole(): Promise<Exclude<Role, "cabang"> | null> {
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

/** Untuk server action dan route balasan (remarks + evidence): Admin, Management, dan Cabang. */
export async function requireReplier(): Promise<"admin" | "manager" | "cabang"> {
  const role = await getRole();
  if (!canReply(role)) throw new Error("Tidak berwenang mengubah data.");
  if (previewOn()) throw new Error(PREVIEW_MESSAGE);
  return role;
}

/** Untuk server action dan route: melempar galat bila tidak berhak mengubah data. */
export async function requireEditor(): Promise<"admin" | "manager"> {
  const role = await getRole();
  if (!canEdit(role)) throw new Error("Tidak berwenang mengubah data.");
  if (previewOn()) throw new Error(PREVIEW_MESSAGE);
  return role;
}
