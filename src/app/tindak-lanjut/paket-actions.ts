"use server";

import { headers } from "next/headers";
import { actorLabel, getCabangStation, requireEditor, requireReplier } from "@/lib/followup/auth";
import { cabangWriteBlocked } from "@/lib/followup/cabang";
import { clientIp } from "@/lib/guess-limit";
import {
  PackageError,
  applyReply,
  findPackage,
  createCollective,
  createPackages,
  deletePackage,
  previewReply,
  undoUpload,
  validateCollective,
  validateCreate,
  type CreateOutcome,
  type EvidenceUpload,
  type PlanView,
  type ReplySource,
} from "@/lib/followup/package-service";
import { PKG_PATTERN } from "@/lib/followup/package-core";
import { REPLY_MAX_BYTES } from "@/lib/followup/package-reply";

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

function fail(err: unknown, what: string): { ok: false; error: string } {
  if (err instanceof PackageError) return { ok: false, error: err.message };
  if (err instanceof Error && (err.message === "Tidak berwenang mengubah data." || /^(Berkas|Format berkas|PDF|Penyimpanan evidence|Database|Data paket)/.test(err.message))) return { ok: false, error: err.message };
  console.error(`Gagal ${what}:`, err);
  return { ok: false, error: `Gagal ${what}. Coba lagi.` };
}

export async function createPackagesAction(input: unknown): Promise<Result<CreateOutcome>> {
  try {
    const role = await requireEditor();
    return { ok: true, ...(await createPackages(validateCreate(input), await actorLabel(role))) };
  } catch (err) {
    return fail(err, "membuat paket");
  }
}

/** Paket dari case yang dicentang di daftar ("Tindak lanjut feedback kolektif"). Wajib satu cabang. */
export async function createCollectiveAction(ids: unknown): Promise<Result<{ code: string; reused: boolean }>> {
  try {
    const role = await requireEditor();
    const out = await createCollective(validateCollective(ids), await actorLabel(role));
    return out.created ? { ok: true, code: out.created.code, reused: false } : { ok: true, code: out.existing, reused: true };
  } catch (err) {
    return fail(err, "membuat paket kolektif");
  }
}

const codeOf = (v: unknown): string => {
  const code = String(v ?? "");
  if (!PKG_PATTERN.test(code)) throw new PackageError("Kode paket tidak valid.");
  return code;
};

async function sourceOf(form: FormData): Promise<ReplySource> {
  const mode = String(form.get("mode") ?? "");
  if (mode === "file") {
    const f = form.get("file");
    if (!(f instanceof File) || !f.size) throw new PackageError("Pilih berkas balasan (.xlsx, .docx, atau .pdf).");
    if (f.size > REPLY_MAX_BYTES) throw new PackageError("Berkas balasan terlalu besar (maksimal 2 MB).");
    return { mode: "file", name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
  }
  if (mode === "text") {
    const text = String(form.get("text") ?? "");
    if (!text.trim()) throw new PackageError("Tempel isi balasan terlebih dulu.");
    return { mode: "text", text };
  }
  if (mode === "remarks") {
    return { mode: "remarks", status: String(form.get("status") ?? ""), remarks: String(form.get("remarks") ?? "").slice(0, 2000) };
  }
  if (mode === "all") {
    let ids: string[] | undefined;
    const raw = String(form.get("ids") ?? "");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === "string").slice(0, 5000);
      } catch {
        throw new PackageError("Daftar case tidak valid.");
      }
    }
    return { mode: "all", status: String(form.get("status") ?? ""), action: String(form.get("action") ?? "").slice(0, 2000), pic: String(form.get("pic") ?? "").slice(0, 80), ids };
  }
  throw new PackageError("Pilih cara memasukkan balasan.");
}

export async function previewReplyAction(code: string, form: FormData): Promise<Result<{ view: PlanView }>> {
  try {
    await requireEditor();
    return { ok: true, view: await previewReply(codeOf(code), await sourceOf(form)) };
  } catch (err) {
    return fail(err, "membaca balasan");
  }
}

export async function applyReplyAction(code: string, form: FormData): Promise<Result<{ view: PlanView; uploadId: string; applied: number; evidence: number; skipped: number }>> {
  try {
    const role = await requireReplier();
    const src = await sourceOf(form);
    // Akses cabang: hanya mode remarks (remarks ditambahkan, bukan menimpa), dan dibatasi lajunya.
    if (role === "cabang") {
      if (src.mode !== "remarks") throw new PackageError("Cabang hanya bisa mengirim remarks dan evidence.");
      // Hanya paket stasiun pilihannya.
      if ((await findPackage(codeOf(code))).station !== (await getCabangStation())) throw new PackageError("Paket tidak ditemukan.");
      if (cabangWriteBlocked(clientIp(await headers()))) throw new PackageError("Terlalu banyak perubahan dalam waktu singkat. Coba lagi dalam beberapa menit.");
    }
    let titles: string[] = [];
    try {
      titles = JSON.parse(String(form.get("titles") ?? "[]")) as string[];
    } catch {
      throw new PackageError("Judul evidence tidak valid.");
    }
    const files = form.getAll("evidence").filter((f): f is File => typeof f !== "string" && f.size > 0);
    if (files.length !== titles.length) throw new PackageError("Setiap evidence perlu judul.");
    const evidence: EvidenceUpload[] = [];
    for (const [i, f] of files.entries()) evidence.push({ title: String(titles[i] ?? ""), name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    const out = await applyReply(codeOf(code), src, await actorLabel(role), evidence, undefined, undefined, { append: role === "cabang" });
    return { ok: true, view: out.view, uploadId: out.uploadId, applied: out.applied, evidence: out.evidence, skipped: out.skipped.length };
  } catch (err) {
    return fail(err, "menerapkan balasan");
  }
}

export async function undoUploadAction(uploadId: string): Promise<Result<{ restored: number; skipped: number }>> {
  try {
    const role = await requireEditor();
    const out = await undoUpload(String(uploadId), await actorLabel(role));
    return { ok: true, restored: out.restored, skipped: out.skipped.length };
  } catch (err) {
    return fail(err, "membatalkan unggahan");
  }
}

export async function deletePackageAction(code: string): Promise<Result<object>> {
  try {
    await requireEditor();
    await deletePackage(codeOf(code));
    return { ok: true };
  } catch (err) {
    return fail(err, "menghapus paket");
  }
}
