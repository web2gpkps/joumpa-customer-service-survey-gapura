/** Mode pratinjau: tracker ditampilkan seolah migrasi sudah dijalankan. Semua hanya di memori. */
import { getDashboardData } from "../sheets";
import type { ServerDashboardData } from "../sheets";
import { buildCandidates } from "./candidates";
import { MOVED_NOTE, movedTarget, planMigration, planMoves, rowsToWrite } from "./migration";
import { toNewRow } from "./sync";
import { itemFromNewRow, nextId, todayWib, type TrackerSnapshot } from "./tracker";
import { RULES_SINCE, type Segment } from "./types";

export async function applyPreview(snap: TrackerSnapshot, source?: ServerDashboardData): Promise<TrackerSnapshot> {
  const data = source ?? (await getDashboardData());
  const candidates = (["b2c", "b2b"] as Segment[]).flatMap((s) => buildCandidates(data, s));
  const changes = new Map(rowsToWrite(planMigration(snap.items, candidates)).map((p) => [`${p.segment}:${p.id}`, p.proposed]));
  const items = snap.items.map((i) => ({ ...i, klass: changes.get(`${i.segment}:${i.id}`) ?? i.klass }));

  // Perpindahan dari Apresiasi, plus jawaban baru yang di produksi akan ditambahkan sinkronisasi.
  const tracked = new Set(items.map((i) => `${i.segment}:${i.responseId}`));
  const fresh = candidates.filter((c) => c.classification.needsFollowup && c.date >= RULES_SINCE && !tracked.has(`${c.segment}:${c.responseId}`));
  const raw = { b2c: [...snap.raw.b2c], b2b: [...snap.raw.b2b] };
  const nextRow = { ...snap.nextRow };
  const ids = { b2c: nextId("b2c", items), b2b: nextId("b2b", items) };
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
  return { ...snap, items, raw, nextRow };
}
