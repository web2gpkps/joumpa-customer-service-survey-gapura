/** Perhitungan murni migrasi aturan baru (tanpa jaringan, tanpa tulisan). Dipakai skrip migrasi dan mode pratinjau. */
import type { Candidate } from "./candidates";
import { autoTarget, isAutoTarget } from "./supabase-transport";
import type { CellWrite } from "./tracker";
import { COL, COLS, picFor, REMOVED_MARK, RULES_SINCE, TARGET_DAYS, targetFormula, type FollowupItem, type Priority, type RemovedCase, type Segment } from "./types";

export const MOVED_NOTE = "Dipindah dari Apresiasi (migrasi aturan 3 kategori)";

/** Case pernah diubah manual: klasifikasinya beda dari bacaan sistem, atau riwayatnya mencatat perubahan klasifikasi. */
export const isManual = (i: FollowupItem): boolean => Boolean(i.systemClass && i.systemClass !== i.klass) || /· Klasifikasi:/.test(i.history ?? "");

/** items = baris tracker; candidates = hasil buildCandidates kedua segmen. */
export function planMigration(items: FollowupItem[], candidates: Candidate[]) {
  const byResponse = new Map(candidates.map((c) => [`${c.segment}:${c.responseId}`, c]));
  return items.map((i) => {
    const c = i.responseId ? byResponse.get(`${i.segment}:${i.responseId}`) : undefined;
    const proposed: string = c ? (c.classification.klass ?? "Apresiasi") : "";
    const status = !c ? "tanpa jawaban survei" : proposed === "Apresiasi" ? "jadi Apresiasi" : proposed === i.klass ? "tetap" : "berubah";
    return { segment: i.segment, id: i.id, row: i.row, responseId: i.responseId, old: i.klass, proposed, status, manual: isManual(i) };
  });
}

/** Semua baris "berubah", termasuk yang pernah diubah manual (ditandai di pratinjau), kecuali diminta dilewati. */
export const rowsToWrite = (plan: ReturnType<typeof planMigration>, skipManual = false) => plan.filter((p) => p.status === "berubah" && !(skipManual && p.manual));

/**
 * Jawaban di Apresiasi (sebelum RULES_SINCE, di luar tracker) yang menurut aturan baru harus ditindaklanjuti.
 * `check`: tanpa tanggal, atau ada case lama tanpa ID Respons di bandara dan tanggal yang sama (bisa jadi orang yang sama).
 */
export function planMoves(items: FollowupItem[], candidates: Candidate[]) {
  const tracked = new Set(items.map((i) => `${i.segment}:${i.responseId}`));
  const unlinked = new Set(items.filter((i) => !i.responseId).map((i) => `${i.segment}:${i.date}:${i.station}`));
  const move: Candidate[] = [];
  const check: Candidate[] = [];
  for (const c of candidates) {
    if (!c.classification.needsFollowup || c.date >= RULES_SINCE || tracked.has(`${c.segment}:${c.responseId}`)) continue;
    (!c.date || unlinked.has(`${c.segment}:${c.date}:${c.station}`) ? check : move).push(c);
  }
  return { move, check };
}

type RawRows = Record<Segment, { row: number; cells: unknown[] }[]>;

/**
 * Bukti bahwa case sudah disentuh. Kosong = belum dikerjakan. Sengaja ketat: isian apa pun di luar buatan sistem
 * membuat case tetap di tracker.
 */
export function touchedReasons(i: FollowupItem, cells: unknown[], packaged: Set<string>): string[] {
  const at = (name: (typeof COLS)[number]) => String(cells[COL[name]] ?? "").trim();
  const target = cells[COL["Target Selesai"]];
  const checks: [boolean, string][] = [
    [!["", "Dalam pemantauan"].includes(at("Status")), "status sudah berubah"],
    [Boolean(at("Tindakan Follow Up")), "ada remarks"],
    [Boolean(at("Link Evidence")), "ada evidence"],
    [Boolean(at("Tanggal Selesai")), "ada tanggal selesai"],
    [!["", "false"].includes(at("Pelanggan Dihubungi").toLowerCase()), "pelanggan sudah dihubungi"],
    [Boolean(at("Riwayat Perubahan")), "ada riwayat perubahan"],
    [!["", "Sistem"].includes(at("Diubah Oleh")), "diubah pengguna"],
    [isManual(i), "klasifikasi diubah manual"],
    [!["", picFor(i.segment, i.station)].includes(at("PIC")), "PIC diganti"],
    [Boolean(at("Target Selesai")) && !isAutoTarget(cells as (string | number | boolean)[]) && target !== "", "target diisi tangan"],
    [Boolean(at("Catatan Sinkron")) && !at("Catatan Sinkron").startsWith("Dipetakan otomatis"), "ada catatan lain"],
    [cells.slice(COLS.length).some((v) => String(v ?? "").trim()), "ada isian di kolom tambahan"],
    [packaged.has(i.id), "masuk paket cabang"],
  ];
  return checks.filter(([hit]) => hit).map(([, why]) => why);
}

export interface RemovedRecord extends RemovedCase {
  cells: unknown[];
}

/** Sama persis sel demi sel; sel kosong di ujung baris diabaikan. */
export const sameCells = (a: unknown[], b: unknown[]) => Array.from({ length: Math.max(a.length, b.length) }, (_, k) => String(a[k] ?? "") === String(b[k] ?? "")).every(Boolean);

/**
 * Case yang menurut aturan baru Apresiasi: yang belum dikerjakan dikeluarkan, sisanya tetap sebagai riwayat.
 * Dicocokkan per segmen dan baris; ID ganda ditahan. `sheet` = isi Google Sheet cermin: baris yang isinya beda dari
 * database (diketik langsung di Sheet, atau belum tercermin) ditahan, karena cermin akan menimpanya.
 */
export function planRemoval(items: FollowupItem[], raw: RawRows, plan: ReturnType<typeof planMigration>, packaged: Set<string>, sheet?: Record<Segment, Map<number, unknown[]>>) {
  const appreciation = new Set(plan.filter((p) => p.status === "jadi Apresiasi").map((p) => `${p.segment}:${p.row}`));
  const seen = new Map<string, number>();
  for (const i of items) seen.set(i.id, (seen.get(i.id) ?? 0) + 1);
  const remove: RemovedRecord[] = [];
  const keep: { segment: Segment; id: string; reasons: string[] }[] = [];
  for (const i of items) {
    if (!appreciation.has(`${i.segment}:${i.row}`)) continue;
    const cells = raw[i.segment].find((r) => r.row === i.row)?.cells;
    const reasons = cells ? touchedReasons(i, cells, packaged) : ["baris tidak terbaca"];
    if ((seen.get(i.id) ?? 0) > 1) reasons.push("ID ganda");
    if (cells && sheet && !sameCells(cells, sheet[i.segment].get(i.row) ?? [])) reasons.push("isi Google Sheet beda dari database");
    if (reasons.length) keep.push({ segment: i.segment, id: i.id, reasons });
    else remove.push({ segment: i.segment, row: i.row, id: i.id, responseId: i.responseId, cells: cells! });
  }
  return { remove, keep };
}

const rowWrites = (r: RemovedRecord, values: unknown[]): CellWrite[] =>
  COLS.map((col, k) => ({ segment: r.segment, row: r.row, col, value: (values[k] ?? "") as CellWrite["value"] }));

/** Tulisan untuk mengeluarkan satu baris: semua kosong kecuali penanda. */
export const removalWrites = (r: RemovedRecord): CellWrite[] =>
  rowWrites(r, COLS.map((c) => (c === "Catatan Sinkron" ? `${REMOVED_MARK}|${r.id}|${r.responseId}` : "")));

/** Tulisan untuk mengembalikan baris persis seperti semula; target otomatis kembali sebagai rumus. */
export function restoreWrites(r: RemovedRecord): CellWrite[] {
  const writes = rowWrites(r, r.cells);
  const k = COL["Target Selesai"];
  if (writes[k].value !== "" && writes[k].value === autoTarget(r.cells as CellWrite["value"][])) writes[k] = { ...writes[k], value: targetFormula(r.row), formula: true };
  return writes;
}

export const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Tenggat item yang dipindah dihitung dari tanggal dipindah. */
export const movedTarget = (today: string, priority: Priority): string => addDays(today, TARGET_DAYS[priority]);

export interface MigrationRecord {
  moved: { segment: string; id: string; responseId: string }[];
  changed: { segment: string; id: string; row: number; responseId: string; old: string; new: string }[];
  /** Baris yang dikeluarkan ke Apresiasi, lengkap dengan isi aslinya. */
  removed?: RemovedRecord[];
}

/** Pembatalan: hanya yang belum disentuh siapa pun sejak migrasi. */
export function planUndo(record: MigrationRecord, items: FollowupItem[], removed: RemovedCase[] = []) {
  const clear: FollowupItem[] = [];
  const restore: { item: FollowupItem; value: string }[] = [];
  const rows: RemovedRecord[] = [];
  /** Yang tidak bisa dipulihkan, beserta alasannya. */
  const skipped: string[] = [];
  let already = 0;
  // ID bisa ganda: tidak pernah mencari lewat ID saja, dan bila cocok lebih dari satu baris tidak ditebak.
  const only = (list: FollowupItem[]) => (list.length === 1 ? list[0] : undefined);
  for (const m of record.moved) {
    const i = only(items.filter((x) => x.segment === m.segment && x.id === m.id && x.responseId === m.responseId));
    if (!i) skipped.push(`${m.id}: baris pindahan tidak ditemukan atau lebih dari satu`);
    else if (i.status !== "Dalam pemantauan" || i.updatedBy !== "Sistem" || i.action || i.evidence || i.done) skipped.push(`${m.id} (baris ${i.row}): sudah dikerjakan`);
    else clear.push(i);
  }
  for (const c of record.changed) {
    const i = only(items.filter((x) => x.segment === c.segment && x.row === c.row && x.id === c.id && x.responseId === c.responseId));
    if (!i) skipped.push(`${c.id} (baris ${c.row}): baris tidak ditemukan`);
    else if (i.klass === c.new) restore.push({ item: i, value: c.old });
    else if (i.klass === c.old) already++;
    else skipped.push(`${c.id} (baris ${c.row}): label sudah diubah lagi`);
  }
  // Baris dikembalikan hanya bila penandanya masih ada dan jawabannya belum dijadikan case lagi.
  for (const r of record.removed ?? []) {
    const mark = removed.some((x) => x.segment === r.segment && x.row === r.row && x.id === r.id && x.responseId === r.responseId);
    const retracked = items.some((i) => i.segment === r.segment && i.responseId === r.responseId);
    if (mark && !retracked) rows.push(r);
    else skipped.push(`${r.id} (baris ${r.row}): ${retracked ? "jawabannya sudah jadi case lagi" : "penanda tidak ada di baris itu"}`);
  }
  return { clear, restore, rows, skipped, already };
}
