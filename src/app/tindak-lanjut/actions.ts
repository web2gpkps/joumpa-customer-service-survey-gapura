"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { buildCandidates, responseDetail, isIssueYes, type ResponseDetail } from "@/lib/followup/candidates";
import { ADMIN_COOKIE, setAgathaDashboardCookie } from "@/lib/admin";
import {
  CABANG_COOKIE,
  FOLLOWUP_COOKIE,
  FOLLOWUP_SESSION_MS,
  actorLabel,
  followupSecret,
  getCabangKode,
  getCabangStation,
  getRole,
  requireEditor,
  requireReplier,
  requireRole,
  setAgathaMenuCookie,
} from "@/lib/followup/auth";
import { appendRemark, cabangWriteBlocked, hasText } from "@/lib/followup/cabang";
import { buildSummary } from "@/lib/followup/classify";
import { syncTracker, toNewRow, type SyncStatus } from "@/lib/followup/sync";
import {
  ConflictError,
  ValidationError,
  appendRows,
  nextId,
  readTracker,
  todayWib,
  updateItem,
  validatePatch,
} from "@/lib/followup/tracker";
import { CLASSES, CLASS_PRIORITY, TARGET_DAYS, canEdit, type FollowupClass, type FollowupItem, type Segment } from "@/lib/followup/types";
import { clientIp } from "@/lib/guess-limit";
import { dateOnly } from "@/lib/privacy";
import { getDashboardData } from "@/lib/sheets";
import { agathaPassword, authSecret, safeEqual, signSession } from "@/lib/session";

/* ── Masuk / keluar ── */

export interface LoginState {
  error?: string;
}

// 8 kali gagal per 10 menit per IP (per instance). Sama dengan login admin.
const WINDOW_MS = 10 * 60_000;
const MAX_FAILS = 8;
const store = globalThis as unknown as { __followupFails?: Map<string, number[]> };
const fails = (store.__followupFails ??= new Map<string, number[]>());
const recentFails = (ip: string) => {
  const now = Date.now();
  const list = (fails.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  fails.set(ip, list);
  return list;
};

const safeNext = (next: string) => (/^\/tindak-lanjut(?!\/\/)[\w\-./?=&%]*$/.test(next) ? next : "/tindak-lanjut");

export async function loginFollowup(_prev: LoginState, form: FormData): Promise<LoginState> {
  const secret = authSecret();
  const fSecret = followupSecret();
  // ADMIN_PASSWORD hanya untuk masuk dashboard CSS JOUMPA. Menu ini punya tiga password sendiri, dan password yang sama
  // dengan ADMIN_PASSWORD diabaikan: password dashboard tidak pernah membuka menu Tindak Lanjut.
  const dashboardPw = process.env.ADMIN_PASSWORD;
  const menuPw = (value: string | undefined) => (value && value !== dashboardPw ? value : undefined);
  const adminPw = menuPw(process.env.FOLLOWUP_ADMIN_PASSWORD);
  const managerPw = menuPw(process.env.FOLLOWUP_MANAGER_PASSWORD);
  const viewerPw = menuPw(process.env.FOLLOWUP_VIEWER_PASSWORD);
  const agathaPw = agathaPassword();
  if (!secret || !fSecret || !(adminPw || managerPw || viewerPw || agathaPw)) {
    return {
      error:
        "Password menu belum diatur di environment server. FOLLOWUP_ADMIN_PASSWORD, FOLLOWUP_MANAGER_PASSWORD, dan FOLLOWUP_VIEWER_PASSWORD harus diisi dan berbeda dari ADMIN_PASSWORD (password dashboard).",
    };
  }

  const ip = clientIp(await headers());
  if (recentFails(ip).length >= MAX_FAILS) return { error: "Terlalu banyak percobaan. Coba lagi dalam beberapa menit." };

  const password = String(form.get("password") ?? "");
  // Semua password selalu dibandingkan (tanpa berhenti di yang cocok) supaya waktu respons tidak membocorkan jenisnya.
  const [isAdminPw, isManagerPw, isViewerPw, isAgathaPw] = await Promise.all([
    adminPw ? safeEqual(password, adminPw) : Promise.resolve(false),
    managerPw ? safeEqual(password, managerPw) : Promise.resolve(false),
    viewerPw ? safeEqual(password, viewerPw) : Promise.resolve(false),
    agathaPw ? safeEqual(password, agathaPw) : Promise.resolve(false),
  ]);
  if (!password || !(isAdminPw || isManagerPw || isViewerPw || isAgathaPw)) {
    recentFails(ip).push(Date.now());
    return { error: "Password salah." };
  }

  // Akun Bu Agatha (password-nya dijamin berbeda dari semua yang lain): sesi menu 30 hari, dan dashboard utama ikut terbuka.
  if (isAgathaPw) {
    await setAgathaMenuCookie();
    await setAgathaDashboardCookie();
    redirect(safeNext(String(form.get("next") ?? "/tindak-lanjut")));
  }

  const role = isAdminPw ? "admin" : isManagerPw ? "manager" : "viewer";
  (await cookies()).set(FOLLOWUP_COOKIE, await signSession({ exp: Date.now() + FOLLOWUP_SESSION_MS, role }, fSecret), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: FOLLOWUP_SESSION_MS / 1000,
  });
  redirect(safeNext(String(form.get("next") ?? "/tindak-lanjut")));
}

export async function logoutFollowup() {
  // Sesi Cabang (dari link akses cabang): Keluar mengembalikan ke halaman cabang asalnya.
  const cabangKode = (await getRole()) === "cabang" ? await getCabangKode() : null;
  // Hanya mengakhiri sesi menu ini; sesi dashboard utama (bila ada) tidak disentuh.
  const jar = await cookies();
  jar.delete(FOLLOWUP_COOKIE);
  jar.delete(CABANG_COOKIE);
  if (cabangKode) redirect(`/cabang/${cabangKode}`);
  // Sesi dashboard milik Bu Agatha (token berawalan "a.", 30 hari) ikut ditutup; sesi dashboard admin biasa tidak disentuh.
  if (jar.get(ADMIN_COOKIE)?.value?.startsWith("a.")) jar.delete(ADMIN_COOKIE);
  redirect("/tindak-lanjut/masuk");
}

/* ── Data ── */

export type UpdateResult =
  | { ok: true; item: FollowupItem }
  | { ok: false; error: string; conflict?: boolean; item?: FollowupItem };

const SEGMENTS: Segment[] = ["b2c", "b2b"];
const asSegment = (s: unknown): Segment => {
  if (!SEGMENTS.includes(s as Segment)) throw new ValidationError("Segmen tidak valid.");
  return s as Segment;
};
const asId = (s: unknown): string => {
  const id = String(s ?? "");
  if (!/^B2[CB]-\d{1,5}$/.test(id)) throw new ValidationError("ID tidak valid.");
  return id;
};

export async function updateFollowupItem(segment: string, id: string, patch: unknown, version: string): Promise<UpdateResult> {
  try {
    const role = await requireEditor();
    const item = await updateItem(asSegment(segment), asId(id), validatePatch(patch), await actorLabel(role), String(version ?? "").slice(0, 40), {
      // requireEditor() hanya meloloskan akun utama (admin/management) dari sesi server; cabang memakai replyFollowupItem.
      actionOptional: canEdit(role),
    });
    return { ok: true, item: { ...item, history: "" } };
  } catch (err) {
    if (err instanceof ConflictError) {
      const latest = (await readTracker({ fresh: true }).catch(() => null))?.items.find((i) => i.segment === segment && i.id === id);
      return { ok: false, error: err.message, conflict: true, item: latest ? { ...latest, history: "" } : undefined };
    }
    if (err instanceof ValidationError) return { ok: false, error: err.message };
    if (err instanceof Error && err.message === "Tidak berwenang mengubah data.") return { ok: false, error: err.message };
    console.error("Gagal mengubah item tindak lanjut:", err);
    return { ok: false, error: "Gagal menyimpan ke database. Coba lagi." };
  }
}

export interface ItemDetail {
  history: string;
  /** Null bila jawaban survei tidak ditemukan lagi (mis. baris sumber dihapus). */
  response: ResponseDetail | null;
}

/** Versi panjang: jawaban asli penumpang beserta kontaknya. Boleh dibuka semua peran yang sudah masuk. */
export async function getItemDetail(segment: string, responseId: string, id: string): Promise<ItemDetail | null> {
  await requireRole();
  try {
    const seg = asSegment(segment);
    const data = await getDashboardData();
    const snap = await readTracker();
    const item = snap.items.find((i) => i.segment === seg && i.id === String(id));
    const isCabang = (await getRole()) === "cabang";
    // Akses cabang: hanya case stasiun pilihannya; jawaban survei diambil dari case itu sendiri (bukan dari kiriman browser).
    if (isCabang && (!item || item.station !== (await getCabangStation()))) return null;
    const rid = String((isCabang ? item?.responseId : responseId) ?? "").slice(0, 40);
    const response = rid ? responseDetail(data, seg, rid) : null;
    // Akses cabang juga menerima kontak responden (keputusan pemilik 28 Des), hanya untuk case stasiun pilihannya.
    // Jam kirim yang persis tetap dibuang untuk cabang (cukup tanggal).
    const safe = response && isCabang ? { ...response, submittedAt: dateOnly(response.submittedAt) } : response;
    return { history: item?.history ?? "", response: safe };
  } catch (err) {
    console.error("Gagal memuat detail:", err);
    return null;
  }
}

/** Jadikan jawaban yang dibaca apresiasi sebagai item tindak lanjut (sistem salah baca). */
export async function promoteResponse(segment: string, responseId: string, klass: string): Promise<{ ok: boolean; error?: string; id?: string }> {
  try {
    const role = await requireEditor();
    const seg = asSegment(segment);
    if (!(CLASSES as readonly string[]).includes(klass)) return { ok: false, error: "Klasifikasi tidak dikenal." };
    const data = await getDashboardData();
    const snap = await readTracker({ fresh: true });
    if (snap.items.some((i) => i.segment === seg && i.responseId === responseId)) return { ok: false, error: "Item ini sudah ada di tracker." };
    const c = buildCandidates(data, seg).find((x) => x.responseId === responseId);
    const detail = responseDetail(data, seg, responseId);
    if (!c || !detail) return { ok: false, error: "Jawaban survei tidak ditemukan." };

    const input = {
      index: detail.index,
      nps: detail.nps,
      issueYes: isIssueYes(detail.issueAnswer),
      improve: detail.improve,
      suggestion: detail.suggestion,
      lowItems: detail.lowItems,
    };
    const built = buildSummary({ ...input, klass: klass as (typeof CLASSES)[number] }, { force: true });
    const category = c.category;
    const priority = CLASS_PRIORITY[klass as FollowupClass];
    // Tenggat jawaban yang dipindah dari Apresiasi dihitung dari tanggal dipindah, bukan tanggal survei.
    const target = new Date(Date.parse(`${todayWib()}T00:00:00Z`) + TARGET_DAYS[priority] * 86_400_000).toISOString().slice(0, 10);
    const id = nextId(seg, [...snap.items, ...snap.removed])();
    await appendRows(seg, [
      { ...toNewRow(seg, id, c, { klass, priority, summary: built.summary, quote: built.quote, category }), target, note: `Ditandai manual oleh ${await actorLabel(role)} (sistem membacanya sebagai apresiasi).` },
    ]);
    return { ok: true, id };
  } catch (err) {
    if (err instanceof Error && err.message === "Tidak berwenang mengubah data.") return { ok: false, error: err.message };
    console.error("Gagal menambahkan item:", err);
    return { ok: false, error: "Gagal menyimpan ke database." };
  }
}

/** Tombol "Sinkronkan": jeda minimum 5 detik antar-sinkronisasi untuk seluruh pengguna. */
export async function syncNow(): Promise<SyncStatus> {
  await requireEditor();
  return syncTracker({ minIntervalMs: 5_000, fresh: true });
}

export interface ReplyInput {
  remarks: string;
  status: string;
}

/**
 * Balasan satu case oleh Cabang (juga boleh Management/Admin): remarks DITAMBAHKAN ke kolom Tindakan (isi lama tidak
 * berubah), status hanya On Progress (Dalam proses) atau Closed (Selesai). Case yang sudah selesai tidak bisa diubah lagi.
 * PIC, target, prioritas, klasifikasi, kategori, dan tanggal tidak tersentuh.
 */
export async function replyFollowupItem(segment: string, id: string, input: ReplyInput): Promise<UpdateResult> {
  try {
    const role = await requireReplier();
    if (role === "cabang" && cabangWriteBlocked(clientIp(await headers()))) {
      return { ok: false, error: "Terlalu banyak perubahan dalam waktu singkat. Coba lagi dalam beberapa menit." };
    }
    const seg = asSegment(segment);
    const status = String(input?.status ?? "");
    if (status !== "Dalam proses" && status !== "Selesai") return { ok: false, error: "Pilih status: On Progress atau Closed." };
    const remarks = String(input?.remarks ?? "").trim();
    if (!hasText(remarks)) return { ok: false, error: "Isi remarks terlebih dulu." };

    const itemId = asId(id);
    const snap = await readTracker({ fresh: true });
    const item = snap.items.find((i) => i.segment === seg && i.id === itemId);
    if (!item) return { ok: false, error: "Item tidak ditemukan." };
    if (role === "cabang" && item.station !== (await getCabangStation())) return { ok: false, error: "Item tidak ditemukan." };
    if (item.status === "Selesai" || item.status === "Tidak perlu tindak lanjut") return { ok: false, error: "Case ini sudah selesai dan tidak bisa diubah lagi." };

    const who = await actorLabel(role);
    const action = appendRemark(item.action, who, remarks, new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10));
    if (!action) return { ok: false, error: "Kolom Tindakan sudah penuh. Hubungi pusat." };
    const saved = await updateItem(seg, item.id, validatePatch({ status, action }), who, item.updatedAt);
    return { ok: true, item: { ...saved, history: "" } };
  } catch (err) {
    if (err instanceof ConflictError) return { ok: false, error: "Item ini baru saja diubah orang lain. Coba kirim lagi.", conflict: true };
    if (err instanceof ValidationError) return { ok: false, error: err.message };
    if (err instanceof Error && err.message === "Tidak berwenang mengubah data.") return { ok: false, error: err.message };
    console.error("Gagal membalas item tindak lanjut:", err);
    return { ok: false, error: "Gagal menyimpan ke database. Coba lagi." };
  }
}
