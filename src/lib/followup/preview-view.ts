/** Mode pratinjau: tracker ditampilkan seolah migrasi sudah dijalankan. Semua hanya di memori. */
import { getDashboardData } from "../sheets";
import type { ServerDashboardData } from "../sheets";
import { buildCandidates } from "./candidates";
import { MOVED_NOTE, movedTarget, planMigration, planMoves, planRemoval, rowsToWrite } from "./migration";
import { toNewRow } from "./sync";
import { itemFromNewRow, nextId, todayWib, type TrackerSnapshot } from "./tracker";
import { RULES_SINCE, type Segment } from "./types";

export async function applyPreview(snap: TrackerSnapshot, source?: ServerDashboardData, packagedIds?: Set<string>): Promise<TrackerSnapshot> {
  const data = source ?? (await getDashboardData());
  const candidates = (["b2c", "b2b"] as Segment[]).flatMap((s) => buildCandidates(data, s));
  const packaged = packagedIds ?? new Set((await (await import("./package-store")).readPackages({ fresh: true })).packages.flatMap((p) => p.ids));
  const plan = planMigration(snap.items, candidates);
  const changes = new Map(rowsToWrite(plan).map((p) => [`${p.segment}:${p.id}`, p.proposed]));
  // Yang belum dikerjakan dan menurut aturan baru Apresiasi: hilang dari tracker, muncul di daftar Apresiasi.
  const gone = planRemoval(snap.items, snap.raw, plan, packaged).remove;
  const goneKeys = new Set(gone.map((r) => `${r.segment}:${r.id}`));
  const items = snap.items.filter((i) => !goneKeys.has(`${i.segment}:${i.id}`)).map((i) => ({ ...i, klass: changes.get(`${i.segment}:${i.id}`) ?? i.klass }));

  // Perpindahan dari Apresiasi, plus jawaban baru yang di produksi akan ditambahkan sinkronisasi.
  const tracked = new Set([...snap.items, ...snap.removed].map((i) => `${i.segment}:${i.responseId}`));
  const fresh = candidates.filter((c) => c.classification.needsFollowup && c.date >= RULES_SINCE && !tracked.has(`${c.segment}:${c.responseId}`));
  const goneRows = new Set(gone.map((r) => `${r.segment}:${r.row}`));
  const raw = { b2c: snap.raw.b2c.filter((r) => !goneRows.has(`b2c:${r.row}`)), b2b: snap.raw.b2b.filter((r) => !goneRows.has(`b2b:${r.row}`)) };
  const nextRow = { ...snap.nextRow };
  const all = [...snap.items, ...snap.removed];
  const ids = { b2c: nextId("b2c", all), b2b: nextId("b2b", all) };
  const today = todayWib();
  for (const c of [...planMoves(snap.items, candidates).move, ...fresh]) {
    const seg = c.segment;
    const row = toNewRow(seg, ids[seg](), c);
    const moved = c.date < RULES_SINCE;
    const target = moved ? movedTarget(today, row.priority) : movedTarget(c.date, row.priority);
    const made = itemFromNewRow({ ...row, target, note: moved ? `Pratinjau: ${MOVED_NOTE}` : "Pratinjau: jawaban baru" }, nextRow[seg]++);
    items.push(made.item);
    raw[seg].push({ row: made.item.row, cells: made.cells });
  }
  return { ...snap, items, removed: [...snap.removed, ...gone], raw, nextRow };
}
