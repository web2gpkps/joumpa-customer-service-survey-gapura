/**
 * Logika paket laporan cabang di sisi server, tanpa urusan sesi dan cookie (itu di server action) supaya bisa diuji langsung.
 */
import { randomBytes } from "node:crypto";
import { contentOk, validateFile } from "./evidence";
import { storeEvidence } from "./evidence-store";
import { EVIDENCE_TITLE_MAX, PACKAGE_EVIDENCE_EXTS, PACKAGE_EVIDENCE_FILE_BYTES, PACKAGE_EVIDENCE_TOTAL_BYTES, evidenceFileName, extOf, formatBytes } from "./evidence-shared";
import { release, setIfAbsent } from "./kv";
import {
  PKG_PATTERN,
  codeFromBytes,
  groupOpen,
  isClosedStatus,
  planReply,
  rowsForAll,
  rowsFromText,
  selectItems,
  summarize,
  type PackageRecord,
  type PackageSummary,
  type PlannedChange,
  type ReplyPlan,
  type ReplyRow,
} from "./package-core";
import { parseReplyFile } from "./package-reply";
import { markPackageDeleted, markUploadUndone, readPackages, savePackages, saveUpload, type StoredPackage, type StoredUpload } from "./package-store";
import { bulkRestore, bulkUpdate, readTracker, todayWib, type BulkChange } from "./tracker";
import { appendRemark } from "./cabang";
import { ALL_CATEGORIES, CLASSES, CLOSED_STATUSES, EVIDENCE_SEP, ID_PATTERN, STATUSES, type FollowupItem, type Status } from "./types";

export class PackageError extends Error {}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && s >= "2020-01-01" && s <= "2100-12-31";
const MAX_PACKAGES_PER_CREATE = 60;
const MAX_EVIDENCE_FILES = 3;

/** Satu operasi tulis paket pada satu waktu (kunci terdistribusi bila ada Upstash). */
async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const token = randomBytes(8).toString("hex");
  if (!(await setIfAbsent("paket-write", token, 120_000))) throw new PackageError("Ada proses paket lain yang sedang berjalan. Coba lagi sebentar.");
  try {
    return await fn();
  } finally {
    await release("paket-write", token);
  }
}

const itemMap = (items: FollowupItem[]) => new Map(items.map((i) => [i.id, i]));

export async function listSummaries(): Promise<PackageSummary[]> {
  const [{ packages, uploads }, snap] = await Promise.all([readPackages(), readTracker()]);
  const items = itemMap(snap.items);
  const today = todayWib();
  return packages
    .filter((p) => !p.deletedAt)
    .map((p) => summarize(p, items, uploads, today))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.station.localeCompare(b.station));
}

export async function findPackage(code: string): Promise<StoredPackage> {
  if (!PKG_PATTERN.test(code)) throw new PackageError("Kode paket tidak valid.");
  const { packages } = await readPackages({ fresh: true });
  const p = packages.find((x) => x.code === code && !x.deletedAt);
  if (!p) throw new PackageError("Paket tidak ditemukan.");
  return p;
}

/* ---------- buat paket ---------- */

export interface CreateInput {
  stations: string[];
  /** Kosong = semua kategori. */
  categories: string[];
  /** Kosong = semua klasifikasi. */
  klasses: string[];
  from: string;
  to: string;
}

export interface CreateOutcome {
  created: PackageSummary[];
  skipped: { station: string; category: string; reason: string }[];
}

export function validateCreate(input: unknown): CreateInput {
  if (typeof input !== "object" || input === null) throw new PackageError("Data tidak valid.");
  const i = input as Record<string, unknown>;
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);
  const stations = list(i.stations, 60).filter((s) => /^[A-Za-z0-9]{2,6}$/.test(s)).map((s) => s.toUpperCase());
  const rawCategories = list(i.categories, 20);
  const categories = rawCategories.filter((c) => ALL_CATEGORIES.includes(c));
  if (categories.length !== rawCategories.length) throw new PackageError("Kategori tidak dikenal.");
  const rawKlasses = list(i.klasses, 20);
  const klasses = rawKlasses.filter((k) => (CLASSES as readonly string[]).includes(k));
  if (klasses.length !== rawKlasses.length) throw new PackageError("Klasifikasi tidak dikenal.");
  const from = String(i.from ?? "");
  const to = String(i.to ?? "");
  if (!stations.length) throw new PackageError("Pilih minimal satu cabang.");
  if (!validDate(from) || !validDate(to) || from > to) throw new PackageError("Periode tidak valid.");
  return { stations, categories, klasses, from, to };
}

export async function createPackages(input: CreateInput, who: string, now = new Date()): Promise<CreateOutcome> {
  return withLock(async () => {
    const snap = await readTracker({ fresh: true });
    const groups = groupOpen(snap.items, input);
    if (!groups.length) throw new PackageError("Tidak ada case yang belum selesai pada pilihan ini.");
    if (groups.length > MAX_PACKAGES_PER_CREATE) throw new PackageError(`Terlalu banyak paket sekaligus (${groups.length}). Maksimal ${MAX_PACKAGES_PER_CREATE}; persempit pilihan cabang atau kategori.`);

    const { packages: existing } = await readPackages({ fresh: true });
    const records: PackageRecord[] = [];
    const skipped: CreateOutcome["skipped"] = [];
    for (const g of groups) {
      const ids = selectItems(snap.items, { station: g.station, category: g.category, from: input.from, to: input.to, klasses: input.klasses })
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
        .map((i) => i.id);
      const dup = existing.find((p) => !p.deletedAt && p.station === g.station && p.category === g.category && p.from === input.from && p.to === input.to && p.ids.length === ids.length && p.ids.every((x) => ids.includes(x)));
      if (dup) {
        skipped.push({ station: g.station, category: g.category, reason: `Sudah ada paket yang sama (${dup.code}).` });
        continue;
      }
      records.push({ code: codeFromBytes(randomBytes(6)), station: g.station, category: g.category, from: input.from, to: input.to, createdAt: now.toISOString(), createdBy: who, ids, deletedAt: "" });
    }
    if (records.length) await savePackages(records);
    const items = itemMap(snap.items);
    const today = todayWib();
    return { created: records.map((r) => summarize(r, items, [], today)), skipped };
  });
}

/* ---------- paket kolektif dari case yang dicentang ---------- */

export const COLLECTIVE_MAX = 500;
/** Judul kategori bila case yang dicentang berasal dari lebih dari satu kategori. */
export const COLLECTIVE_CATEGORY = "Kolektif";

export function validateCollective(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : null;
  if (!raw) throw new PackageError("Data tidak valid.");
  const ids = [...new Set(raw.filter((x): x is string => typeof x === "string"))];
  if (!ids.length) throw new PackageError("Centang minimal satu case.");
  if (ids.length > COLLECTIVE_MAX) throw new PackageError(`Terlalu banyak case (maksimal ${COLLECTIVE_MAX}).`);
  if (!ids.every((id) => ID_PATTERN.test(id))) throw new PackageError("ID case tidak valid.");
  return ids;
}

/**
 * Paket dari case yang dicentang pengguna. Wajib satu cabang; kategori boleh campur (judulnya "Kolektif").
 * Case yang sudah selesai ditolak. Bila paket yang persis sama sudah ada, dikembalikan sebagai `existing`.
 */
export async function createCollective(ids: string[], who: string, now = new Date()): Promise<{ created: PackageSummary | null; existing: string }> {
  return withLock(async () => {
    const snap = await readTracker({ fresh: true });
    const byId = itemMap(snap.items);
    const picked: FollowupItem[] = [];
    for (const id of ids) {
      const it = byId.get(id);
      if (!it) throw new PackageError(`Case ${id} tidak ditemukan. Muat ulang halaman.`);
      picked.push(it);
    }
    const stations = [...new Set(picked.map((i) => i.station))];
    if (stations.length > 1) throw new PackageError("Pilih cabang yang sama.");
    const closed = picked.filter((i) => isClosedStatus(i.status));
    if (closed.length) throw new PackageError(`${closed.length} case sudah selesai dan tidak bisa masuk paket.`);
    picked.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const categories = [...new Set(picked.map((i) => i.category))];
    const category = categories.length === 1 ? categories[0] : COLLECTIVE_CATEGORY;
    const from = picked[0].date;
    const to = picked[picked.length - 1].date;
    const sorted = picked.map((i) => i.id);

    const { packages: existing } = await readPackages({ fresh: true });
    const dup = existing.find((p) => !p.deletedAt && p.station === stations[0] && p.ids.length === sorted.length && p.ids.every((x) => sorted.includes(x)));
    if (dup) return { created: null, existing: dup.code };
    const rec: PackageRecord = { code: codeFromBytes(randomBytes(6)), station: stations[0], category, from, to, createdAt: now.toISOString(), createdBy: who, ids: sorted, deletedAt: "" };
    await savePackages([rec]);
    return { created: summarize(rec, byId, [], todayWib()), existing: "" };
  });
}

/* ---------- balasan cabang ---------- */

export type ReplySource =
  | { mode: "file"; name: string; bytes: Uint8Array }
  | { mode: "text"; text: string }
  | { mode: "all"; status: string; action: string; pic: string; ids?: string[] }
  /** Tindak lanjut hanya lewat remarks: satu status (On Progress / Closed) dan satu catatan untuk seluruh case di paket. */
  | { mode: "remarks"; status: string; remarks: string };

export const MODE_LABEL = { file: "Berkas", text: "Teks tempel", all: "Satu status untuk paket", remarks: "Remarks" } as const;
/** Status yang boleh dipilih di menu Remarks: On Progress dan Closed. */
export const REMARKS_STATUSES = ["Dalam proses", "Selesai"] as const;
export const REMARKS_MAX = 2000;

async function rowsOf(pkg: PackageRecord, src: ReplySource): Promise<{ rows: ReplyRow[]; label: string }> {
  if (src.mode === "file") {
    const parsed = await parseReplyFile(src.name, src.bytes);
    if (parsed.code && parsed.code !== pkg.code) throw new PackageError(`Berkas ini untuk paket ${parsed.code}, bukan ${pkg.code}. Pilih paket yang sesuai.`);
    if (!parsed.rows.length) throw new PackageError("Tidak ada ID case yang ditemukan di berkas. Pastikan kolom ID Case tidak diubah.");
    return { rows: parsed.rows, label: `${MODE_LABEL.file}: ${src.name.slice(0, 60)}` };
  }
  if (src.mode === "text") {
    const text = src.text.slice(0, 40_000);
    const rows = rowsFromText(text);
    if (!rows.length) throw new PackageError("Tidak ada ID case (contoh B2C-007) yang ditemukan di teks.");
    return { rows, label: MODE_LABEL.text };
  }
  if (src.mode === "remarks") {
    const status = src.status.trim();
    if (!(REMARKS_STATUSES as readonly string[]).includes(status)) throw new PackageError("Ubah status dulu: On Progress atau Closed.");
    const remarks = src.remarks.replace(/\r\n/g, "\n").trim().slice(0, REMARKS_MAX);
    if (!remarks) throw new PackageError("Isi remarks terlebih dulu.");
    if (!pkg.ids.length) throw new PackageError("Paket ini tidak memuat case.");
    return { rows: rowsForAll(pkg.ids, status, remarks, ""), label: MODE_LABEL.remarks };
  }
  const status = src.status.trim();
  if (!(STATUSES as readonly string[]).includes(status) || status === "Dalam pemantauan") throw new PackageError("Pilih status: Dalam proses, Selesai, atau Tidak perlu tindak lanjut.");
  const chosen = src.ids ?? pkg.ids;
  const ids = chosen.filter((id) => pkg.ids.includes(id));
  if (!ids.length) throw new PackageError("Pilih minimal satu case.");
  return { rows: rowsForAll(ids, status, src.action, src.pic), label: MODE_LABEL.all };
}

export interface PlanView {
  counts: Record<Status, number>;
  changed: number;
  same: number;
  blank: number;
  missing: number;
  outside: { count: number; sample: string[] };
  unrecognized: { count: number; sample: { id: string; text: string }[] };
  sample: { id: string; from: string; to: string }[];
  label: string;
}

const toView = (plan: ReplyPlan, label: string): PlanView => ({
  counts: plan.counts,
  changed: plan.changes.length,
  same: plan.same,
  blank: plan.blank,
  missing: plan.missing,
  outside: { count: plan.outside.length, sample: plan.outside.slice(0, 5) },
  unrecognized: { count: plan.unrecognized.length, sample: plan.unrecognized.slice(0, 8) },
  sample: plan.changes.slice(0, 8).map((c) => ({ id: c.id, from: c.from.status, to: c.to.status })),
  label,
});

export async function previewReply(code: string, src: ReplySource): Promise<PlanView> {
  const pkg = await findPackage(code);
  const snap = await readTracker({ fresh: true });
  const { rows, label } = await rowsOf(pkg, src);
  return toView(planReply(pkg, itemMap(snap.items), rows), label);
}

export interface EvidenceUpload {
  title: string;
  name: string;
  bytes: Uint8Array;
}

export interface ApplyOutcome {
  view: PlanView;
  uploadId: string;
  applied: number;
  evidence: number;
  skipped: { id: string; reason: string }[];
}

const oneLine = (s: string) => s.replace(/[\r\n|]+/g, " ").replace(/\s+/g, " ").trim();

export async function applyReply(
  code: string,
  src: ReplySource,
  who: string,
  evidence: EvidenceUpload[] = [],
  upload?: (name: string, bytes: Uint8Array) => Promise<{ url: string }>,
  now = new Date(),
  opts: { append?: boolean } = {},
): Promise<ApplyOutcome> {
  if (evidence.length > MAX_EVIDENCE_FILES) throw new PackageError(`Evidence maksimal ${MAX_EVIDENCE_FILES} berkas per unggahan.`);
  if (evidence.reduce((n, e) => n + e.bytes.byteLength, 0) > PACKAGE_EVIDENCE_TOTAL_BYTES) throw new PackageError(`Berkas evidence terlalu besar: total maksimal ${formatBytes(PACKAGE_EVIDENCE_TOTAL_BYTES)} per kirim.`);
  for (const e of evidence) {
    const title = oneLine(e.title).slice(0, EVIDENCE_TITLE_MAX);
    if (!title) throw new PackageError("Setiap evidence perlu keterangan.");
    if (e.bytes.byteLength > PACKAGE_EVIDENCE_FILE_BYTES) throw new PackageError(`Berkas ${e.name} terlalu besar: maksimal ${formatBytes(PACKAGE_EVIDENCE_FILE_BYTES)} per berkas.`);
    if (!PACKAGE_EVIDENCE_EXTS.includes(extOf(e.name))) throw new PackageError(`Berkas ${e.name}: jenis tidak didukung. Gunakan foto, PDF, Word (.docx), Excel (.xlsx), atau PowerPoint (.pptx).`);
    const problem = validateFile({ name: e.name, size: e.bytes.byteLength });
    if (problem) throw new PackageError(`${e.name}: ${problem}`);
    if (!(await contentOk(extOf(e.name), e.bytes))) throw new PackageError(`${e.name}: isi berkas tidak sesuai dengan jenisnya.`);
  }

  return withLock(async () => {
    const pkg = await findPackage(code);
    const snap = await readTracker({ fresh: true });
    const items = itemMap(snap.items);
    const { rows: allRows, label } = await rowsOf(pkg, src);
    // Mode tambah (akses cabang): remarks dilampirkan di bawah Tindakan yang ada, case yang sudah selesai dilewati,
    // dan case yang kolom Tindakannya akan melewati batas panjang dilewati (isi lama tidak pernah dipotong).
    let rows = allRows;
    const extraSkipped: { id: string; reason: string }[] = [];
    if (opts.append) {
      const day = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
      rows = [];
      for (const r of allRows) {
        const cur = items.get(r.id);
        if (!cur || !pkg.ids.includes(r.id)) {
          rows.push(r);
          continue;
        }
        if (CLOSED_STATUSES.includes(cur.status)) {
          extraSkipped.push({ id: r.id, reason: "Case sudah selesai." });
          continue;
        }
        const action = appendRemark(cur.action, who, r.action, day);
        if (action === null) {
          extraSkipped.push({ id: r.id, reason: "Kolom Tindakan sudah penuh." });
          continue;
        }
        rows.push({ ...r, action });
      }
      if (!rows.length) throw new PackageError("Semua case di paket ini sudah selesai atau kolom Tindakannya penuh.");
    }
    const plan = planReply(pkg, items, rows);
    if (!plan.changes.length && !(evidence.length && plan.touched.length)) throw new PackageError("Tidak ada yang perlu diubah dari balasan ini.");

    // Evidence disimpan lebih dulu (Drive lewat Apps Script): bila gagal, status belum ada yang diubah.
    const store = upload ?? ((n: string, b: Uint8Array) => storeEvidence({ name: n, bytes: b, uploader: who, station: pkg.station, item: pkg.code }));
    const lines: string[] = [];
    for (const e of evidence) {
      const title = oneLine(e.title).slice(0, EVIDENCE_TITLE_MAX);
      const ext = extOf(e.name);
      const name = evidenceFileName({ id: pkg.code, date: todayWib(), station: pkg.station, title, ext });
      const up = await store(name, e.bytes);
      lines.push(`${title}${EVIDENCE_SEP}${up.url}`);
    }

    const changeById = new Map(plan.changes.map((c) => [c.id, c]));
    const targets = new Set([...plan.changes.map((c) => c.id), ...(lines.length ? plan.touched : [])]);
    const bulk: BulkChange[] = [...targets].map((id) => {
      const c: PlannedChange | undefined = changeById.get(id);
      const ch: BulkChange = { id };
      if (c) {
        ch.status = c.to.status;
        ch.action = c.to.action;
        ch.pic = c.to.pic;
        // Menutup tanpa tanggal: biarkan sistem memberi tanggal hari ini. Membuka kembali: kosongkan.
        if (c.to.done !== c.from.done && (c.to.done || !["Selesai", "Tidak perlu tindak lanjut"].includes(c.to.status))) ch.done = c.to.done;
      }
      if (lines.length) ch.evidenceLines = lines;
      return ch;
    });

    const uploadId = `UNG-${randomBytes(4).toString("hex").toUpperCase()}`;
    const result = await bulkUpdate(bulk, who, `${pkg.code} ${uploadId}`);
    const changedIds = new Set(result.applied.map((a) => a.id));
    const undo = result.applied.filter((a) => changeById.has(a.id)).map((a) => ({ id: a.id, before: a.before }));
    const parts = (Object.entries(plan.counts) as [Status, number][]).filter(([, n]) => n > 0).map(([s, n]) => `${n} ${s}`);
    const summary = [parts.join(", ") || "tanpa perubahan status", lines.length ? `${lines.length} evidence` : ""].filter(Boolean).join(" · ");
    await saveUpload({ id: uploadId, code: pkg.code, at: now.toISOString(), by: who, mode: label, summary, changed: changedIds.size, undoneAt: "", version: result.version, undo });
    return { view: toView(plan, label), uploadId, applied: changedIds.size, evidence: lines.length, skipped: [...extraSkipped, ...result.skipped] };
  });
}

/* ---------- batalkan unggahan / hapus paket ---------- */

export async function undoUpload(uploadId: string, who: string, now = new Date()): Promise<{ restored: number; skipped: { id: string; reason: string }[] }> {
  if (!/^UNG-[A-F0-9]{8}$/.test(uploadId)) throw new PackageError("Unggahan tidak valid.");
  return withLock(async () => {
    const { uploads } = await readPackages({ fresh: true });
    const up: StoredUpload | undefined = uploads.find((u) => u.id === uploadId);
    if (!up) throw new PackageError("Unggahan tidak ditemukan.");
    if (up.undoneAt) throw new PackageError("Unggahan ini sudah dibatalkan.");
    if (!up.undo.length) throw new PackageError("Unggahan ini tidak bisa dibatalkan (tidak mengubah status).");
    // Hanya unggahan paling baru yang boleh dibatalkan, supaya urutan pembatalan tidak saling menimpa.
    const later = uploads.some((u) => u.code === up.code && !u.undoneAt && u.at > up.at);
    if (later) throw new PackageError("Batalkan unggahan yang lebih baru dulu.");
    const out = await bulkRestore(up.undo.map((e) => ({ id: e.id, before: e.before, version: up.version })), who, `${up.code} ${up.id}`);
    await markUploadUndone(up.row, now.toISOString());
    return out;
  });
}

export async function deletePackage(code: string, now = new Date()): Promise<void> {
  await withLock(async () => {
    const pkg = await findPackage(code);
    const { uploads } = await readPackages({ fresh: true });
    if (uploads.some((u) => u.code === pkg.code && !u.undoneAt)) throw new PackageError("Paket ini sudah menerima balasan. Batalkan unggahannya dulu.");
    await markPackageDeleted(pkg.row, now.toISOString());
  });
}

/** Item milik paket, urut sesuai daftar ID paket; ID yang hilang dari tracker dilewati. */
export async function itemsOfPackage(pkg: PackageRecord): Promise<FollowupItem[]> {
  const snap = await readTracker({ fresh: true });
  const m = itemMap(snap.items);
  return pkg.ids.map((id) => m.get(id)).filter((x): x is FollowupItem => Boolean(x));
}
