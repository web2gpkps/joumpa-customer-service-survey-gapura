/** Perhitungan murni migrasi aturan baru (tanpa jaringan, tanpa tulisan). Dipakai skrip migrasi dan mode pratinjau. */
import type { Candidate } from "./candidates";
import { RULES_SINCE, TARGET_DAYS, type FollowupItem, type Priority } from "./types";

export const MOVED_NOTE = "Dipindah dari Apresiasi (migrasi aturan 3 kategori)";

/** Case pernah diubah manual: klasifikasinya beda dari bacaan sistem, atau riwayatnya mencatat perubahan klasifikasi. */
export const isManual = (i: FollowupItem): boolean => Boolean(i.systemClass && i.systemClass !== i.klass) || /· Klasifikasi:/.test(i.history ?? "");

/** items = baris tracker; candidates = hasil buildCandidates kedua segmen. */
export function planMigration(items: FollowupItem[], candidates: Candidate[]) {
  const byResponse = new Map(candidates.map((c) => [`${c.segment}:${c.responseId}`, c]));
  return items.map((i) => {
    const c = i.responseId ? byResponse.get(`${i.segment}:${i.responseId}`) : undefined;
    const proposed: string = c ? (c.classification.klass ?? "Apresiasi") : "";
    const status = !c ? "tanpa jawaban survei" : proposed === "Apresiasi" ? "jadi Apresiasi (putusan pemilik)" : proposed === i.klass ? "tetap" : "berubah";
    return { segment: i.segment, id: i.id, row: i.row, old: i.klass, proposed, status, manual: isManual(i) };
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

export const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Tenggat item yang dipindah dihitung dari tanggal dipindah. */
export const movedTarget = (today: string, priority: Priority): string => addDays(today, TARGET_DAYS[priority]);

export interface MigrationRecord {
  moved: { segment: string; id: string; responseId: string }[];
  changed: { segment: string; id: string; old: string; new: string }[];
}

/** Pembatalan: hanya yang belum disentuh siapa pun sejak migrasi. */
export function planUndo(record: MigrationRecord, items: FollowupItem[]) {
  const byId = new Map(items.map((i) => [`${i.segment}:${i.id}`, i]));
  const clear: FollowupItem[] = [];
  const restore: { item: FollowupItem; value: string }[] = [];
  const skipped: string[] = [];
  for (const m of record.moved) {
    const i = byId.get(`${m.segment}:${m.id}`);
    const untouched = i && i.responseId === m.responseId && i.status === "Dalam pemantauan" && i.updatedBy === "Sistem" && !i.action && !i.evidence && !i.done;
    if (untouched) clear.push(i);
    else skipped.push(m.id);
  }
  for (const c of record.changed) {
    const i = byId.get(`${c.segment}:${c.id}`);
    if (i && i.klass === c.new) restore.push({ item: i, value: c.old });
    else skipped.push(c.id);
  }
  return { clear, restore, skipped };
}
