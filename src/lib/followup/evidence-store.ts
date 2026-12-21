/**
 * Penyimpanan evidence di Supabase Storage (bucket privat `evidence`), dengan penjaga kuota supaya tidak melewati batas
 * gratis Supabase (1 GB penyimpanan, 5 GB egress per bulan) maupun batas Vercel.
 *
 * Alur unggah : browser mengecilkan berkas -> server memeriksa isi -> hash SHA-256 (berkas kembar tidak disimpan dua kali)
 *               -> `ev_reserve` (satu transaksi: cek kuota total + harian) -> PUT ke Storage -> `ev_commit`.
 * Alur tampil : /api/tindak-lanjut/evidence/f/<id>.<ext> (wajib sesi menu; cabang hanya berkas stasiunnya) -> alihkan ke
 *               tautan bertanda tangan Supabase 1 jam. Byte tidak lewat Vercel dan tautan dipakai ulang supaya cache browser bekerja.
 * Salinan Drive: opsional dan tidur selama Apps Script belum dipasang (EVIDENCE_UPLOAD_URL/TOKEN). Bila aktif, setiap berkas
 *               disalin ke Drive di latar belakang; kegagalan tidak pernah menggagalkan unggahan pengguna.
 *
 * Bila Supabase tidak terkonfigurasi (mis. lokal tanpa env), unggahan memakai jalur lama (langsung ke Drive via Apps Script).
 */
import { createHash } from "node:crypto";
import { publicOrigin } from "../site-url";
import { MIME, evidenceConfigured, uploadToDrive } from "./evidence";
import { extOf } from "./evidence-shared";
import { rpc, supabaseConfigured } from "./supabase-transport";

export const BUCKET = "evidence";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const MB = 1024 * 1024;
/** Batas keras total isi bucket (bawaan 600 MB dari 1 GB gratis; sisanya untuk cadangan dan lonjakan). */
export const maxTotalBytes = () => Math.floor(num(process.env.EVIDENCE_MAX_TOTAL_MB, 600) * MB);
/** Batas unggah per hari (WIB). */
export const maxDayBytes = () => Math.floor(num(process.env.EVIDENCE_MAX_DAY_MB, 120) * MB);
export const maxDayFiles = () => Math.floor(num(process.env.EVIDENCE_MAX_DAY_FILES, 400));
/** Batas "pemunculan" per hari (WIB), dihitung per permintaan tampil (cache browser tidak dihitung, jadi konservatif). Bawaan 200 MB/hari. */
export const maxDayServeBytes = () => Math.floor(num(process.env.EVIDENCE_MAX_DAY_SERVE_MB, 200) * MB);

/** Penyimpanan utama: supabase bila terkonfigurasi, selain itu Drive (jalur lama), selain itu tidak ada. */
export function evidenceBackend(): "supabase" | "drive" | "none" {
  if (supabaseConfigured()) return "supabase";
  return evidenceConfigured() ? "drive" : "none";
}

export class EvidenceError extends Error {}

/* ---------- Supabase Storage (REST) ---------- */

type Fetcher = typeof fetch;
let testFetch: Fetcher | null = null;
/** Hanya untuk uji: ganti pemanggilan HTTP ke Storage dengan fungsi palsu. */
export function __setStorageFetch(fn: Fetcher | null): void {
  testFetch = fn;
  signedCache.clear();
}
const http: Fetcher = (input, init) => (testFetch ?? fetch)(input, init);
const base = () => process.env.SUPABASE_URL!.trim().replace(/\/+$/, "");
const key = () => process.env.SUPABASE_SECRET_KEY!.trim();
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function putObject(path: string, mime: string, bytes: Uint8Array): Promise<void> {
  let res: Response;
  try {
    res = await http(`${base()}/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
      method: "POST",
      headers: { apikey: key(), "Content-Type": mime, "x-upsert": "false", "cache-control": "max-age=86400" },
      body: Buffer.from(bytes),
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    } as RequestInit);
  } catch {
    throw new EvidenceError("Penyimpanan evidence tidak merespons.");
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 160);
    throw new EvidenceError(`Penyimpanan evidence menolak berkas (${res.status})${/quota|exceeded|limit/i.test(detail) ? ": kuota penuh" : ""}.`);
  }
}

async function deleteObjects(paths: string[]): Promise<void> {
  if (!paths.length) return;
  try {
    await http(`${base()}/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { apikey: key(), "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    } as RequestInit);
  } catch {
    /* sisa objek yatim dibersihkan putaran berikutnya (atau tak berbahaya: privat dan kecil) */
  }
}

/** Tautan bertanda tangan dipakai ulang ±50 menit per instance supaya URL stabil dan cache browser bekerja. */
const signedCache = new Map<string, { url: string; until: number }>();
const SIGN_TTL = 3600;

export async function signedUrl(path: string): Promise<string> {
  const hit = signedCache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  const res = await http(`${base()}/storage/v1/object/sign/${BUCKET}/${encodePath(path)}`, {
    method: "POST",
    headers: { apikey: key(), "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: SIGN_TTL }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  } as RequestInit);
  if (!res.ok) throw new EvidenceError(`Tautan evidence gagal dibuat (${res.status}).`);
  const out = (await res.json()) as { signedURL?: string };
  if (!out.signedURL) throw new EvidenceError("Tautan evidence tidak dikenali.");
  const url = `${base()}/storage/v1${out.signedURL.startsWith("/") ? "" : "/"}${out.signedURL}`;
  if (signedCache.size > 2_000) signedCache.clear();
  signedCache.set(path, { url, until: Date.now() + (SIGN_TTL - 600) * 1000 });
  return url;
}

async function readObject(path: string): Promise<Uint8Array> {
  const res = await http(`${base()}/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
    headers: { apikey: key() },
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  } as RequestInit);
  if (!res.ok) throw new Error(`baca objek ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/* ---------- unggah ---------- */

export const evidencePath = (id: string, ext: string): string => `/api/tindak-lanjut/evidence/f/${id}.${ext}`;

export interface StoreInput {
  /** Nama berkas yang rapi (ID, tanggal, bandara, judul). */
  name: string;
  bytes: Uint8Array;
  uploader: string;
  /** Stasiun pemilik berkas; akses cabang dibatasi ke ini. */
  station: string;
  /** ID case atau kode paket (hanya catatan). */
  item: string;
}

interface Reserve {
  dup?: boolean;
  id?: string;
  path?: string;
  error?: "total" | "day";
}

/**
 * Simpan satu berkas evidence dan kembalikan tautan yang ditulis ke kolom Link Evidence.
 * Memakai Supabase Storage bila tersedia; kalau tidak, jalur lama ke Drive.
 */
export async function storeEvidence(input: StoreInput): Promise<{ url: string; name: string }> {
  const backend = evidenceBackend();
  if (backend === "none") throw new EvidenceError("Penyimpanan evidence belum tersambung ke Database.");
  if (backend === "drive") return uploadToDrive(input.name, input.bytes);

  const ext = extOf(input.name);
  const mime = MIME[ext] ?? "application/octet-stream";
  const sha = createHash("sha256").update(input.bytes).digest("hex");
  const driveOn = evidenceConfigured();

  const r = await rpc<Reserve>("ev_reserve", {
    p_sha: sha,
    p_name: input.name,
    p_ext: ext,
    p_mime: mime,
    p_size: input.bytes.byteLength,
    p_uploader: input.uploader.slice(0, 80),
    p_station: input.station,
    p_item: input.item.slice(0, 40),
    p_max_total: maxTotalBytes(),
    p_max_day_bytes: maxDayBytes(),
    p_max_day_files: maxDayFiles(),
  });
  if (r.error === "total") throw new EvidenceError("Penyimpanan evidence penuh. Hubungi admin untuk menambah ruang.");
  if (r.error === "day") throw new EvidenceError("Batas unggah evidence hari ini sudah tercapai. Coba lagi besok.");
  if (!r.id || !r.path) throw new EvidenceError("Penyimpanan evidence tidak merespons.");
  if (r.dup) return { url: urlFor(r.id, ext), name: input.name };

  try {
    await putObject(r.path, mime, input.bytes);
  } catch (err) {
    await rpc("ev_abort", { p_id: r.id }).catch(() => undefined);
    throw err;
  }
  const c = await rpc<{ ok?: boolean; dup?: boolean; id?: string; orphan_path?: string }>("ev_commit", { p_id: r.id, p_drive: driveOn ? "pending" : "off" });
  if (!c?.ok) throw new EvidenceError("Penyimpanan evidence tidak merespons.");
  if (c.dup && c.id) {
    if (c.orphan_path) await deleteObjects([c.orphan_path]);
    return { url: urlFor(c.id, ext), name: input.name };
  }
  if (driveOn) scheduleDriveClone();
  return { url: urlFor(r.id, ext), name: input.name };
}

function urlFor(id: string, ext: string): string {
  return `${publicOrigin() ?? ""}${evidencePath(id, ext)}`;
}

/* ---------- tampil ---------- */

export interface ServeInfo {
  found: boolean;
  limit?: boolean;
  path?: string;
  station?: string;
  name?: string;
  ext?: string;
  mime?: string;
  drive_url?: string | null;
}

export const serveInfo = (id: string): Promise<ServeInfo> => rpc<ServeInfo>("ev_serve", { p_id: id, p_day_cap: maxDayServeBytes() });

/* ---------- salinan ke Drive (tidur sampai Apps Script dipasang) ---------- */

let cloning = false;

/** Jadwalkan salinan di latar belakang tanpa menunda respons; bila di luar konteks permintaan, putaran harian yang menangkap. */
function scheduleDriveClone(): void {
  void import("next/server")
    .then(({ after }) => {
      try {
        after(() => cloneToDrive(3));
      } catch {
        /* di luar konteks permintaan: ditangkap putaran harian */
      }
    })
    .catch(() => undefined);
}

export interface CloneReport {
  ran: boolean;
  done: number;
  failed: number;
}

/**
 * Salin berkas yang belum ada di Drive. Aman dipanggil kapan saja: tidak melakukan apa-apa bila Drive belum dipasang.
 * Satu berkas per putaran kecil supaya tidak membebani fungsi (memori dan waktu); gagal = dicoba lagi (maks 5 kali) lalu ditandai gagal.
 */
export async function cloneToDrive(limit = 5): Promise<CloneReport> {
  const report: CloneReport = { ran: false, done: 0, failed: 0 };
  if (!supabaseConfigured() || !evidenceConfigured() || cloning) return report;
  cloning = true;
  try {
    report.ran = true;
    const jobs = await rpc<{ id: string; path: string; name: string }[]>("ev_drive_pending", { p_limit: limit, p_enable: true });
    for (const j of jobs ?? []) {
      try {
        const bytes = await readObject(j.path);
        const up = await uploadToDrive(j.name, bytes);
        await rpc("ev_drive_done", { p_id: j.id, p_url: up.url });
        report.done++;
      } catch (err) {
        report.failed++;
        await rpc("ev_drive_fail", { p_id: j.id, p_error: err instanceof Error ? err.message : "gagal" }).catch(() => undefined);
      }
    }
  } finally {
    cloning = false;
  }
  return report;
}

/** Bersihkan unggahan setengah jalan (objek dan catatan). Dipanggil dari putaran cermin harian. */
export async function cleanupStaleEvidence(): Promise<number> {
  if (!supabaseConfigured()) return 0;
  const stale = await rpc<{ id: string; path: string }[]>("ev_stale", { p_minutes: 30 });
  if (!stale?.length) return 0;
  await deleteObjects(stale.map((s) => s.path));
  for (const s of stale) await rpc("ev_abort", { p_id: s.id }).catch(() => undefined);
  return stale.length;
}

export interface EvidenceUsage {
  files: number;
  bytes: number;
  drive_pending: number;
  drive_done: number;
  drive_failed: number;
}
export const evidenceUsage = (): Promise<EvidenceUsage> => rpc<EvidenceUsage>("ev_usage");
