// Migrasi aturan baru untuk data lama: ubah kolom Klasifikasi case tracker, dan pindahkan item Apresiasi yang menurut
// aturan baru harus ditindaklanjuti (tenggat dihitung dari tanggal dipindah).
//   Pratinjau (hanya baca):  node --env-file=.env.local scripts/migrasi-kategori.mjs
//   Tulis (HANYA setelah kode baru terpasang di produksi, atas perintah):
//                            node --env-file=.env.local scripts/migrasi-kategori.mjs --tulis [--lewati-manual]
//                            (wajib ada SCREENING_BEFORE=tanggal pasang di produksi)
//   Batalkan:                node --env-file=.env.local scripts/migrasi-kategori.mjs --batalkan .data/dipindah-<waktu>.json
// CSV, cadangan, dan daftar ID disimpan di .data/ (tidak ikut Git). Tidak menjalankan sinkronisasi survei.
import fs from "node:fs";
import "./ts-hook.mjs";
import { toCsv } from "./csv.mjs";

const args = process.argv.slice(2);
const undoAt = args.indexOf("--batalkan");
const undoFile = undoAt >= 0 ? args[undoAt + 1] : null;
if (undoAt >= 0) {
  if (!undoFile || args.length !== 2) throw new Error("Pakai: --batalkan <berkas dipindah-*.json>");
} else {
  const unknown = args.filter((a) => a !== "--tulis" && a !== "--lewati-manual");
  if (unknown.length) throw new Error(`Opsi tidak dikenal: ${unknown.join(" ")}`);
}
const write = args.includes("--tulis");

const { getDashboardData } = await import("../src/lib/sheets.ts");
const { buildCandidates } = await import("../src/lib/followup/candidates.ts");
const { readTracker, writeCells, appendRows, nextId, todayWib, usesSupabase } = await import("../src/lib/followup/tracker.ts");
const { toNewRow } = await import("../src/lib/followup/sync.ts");
const { COLS, SCREENING_INVALID, SCREENING_SET } = await import("../src/lib/followup/types.ts");
const { MOVED_NOTE, movedTarget, planMigration, planMoves, planUndo, rowsToWrite } = await import("../src/lib/followup/migration.ts");

if (SCREENING_INVALID) throw new Error("SCREENING_BEFORE bukan tanggal sah. Isi YYYY-MM-DD yang benar-benar ada.");
if (write && !SCREENING_SET) throw new Error("Set dulu SCREENING_BEFORE=YYYY-MM-DD (tanggal kode dipasang di produksi).");
if (!SCREENING_SET) console.log("SCREENING_BEFORE belum diset: semua jawaban di luar tracker dihitung sebagai jawaban lama.");

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
fs.mkdirSync(".data", { recursive: true });
const save = (name, text, ext = "csv") => {
  const path = `.data/${name}-${stamp}.${ext}`;
  fs.writeFileSync(path, text, { flag: "wx" });
  console.log("Disimpan:", path);
};
const inChunks = async (list, size, fn) => {
  for (let i = 0; i < list.length; i += size) await fn(list.slice(i, i + size));
};
const mirror = async () => {
  if (!usesSupabase()) return;
  try {
    const { runMirror } = await import("../src/lib/followup/mirror.ts");
    console.log("Cermin Sheet:", await runMirror("push"));
  } catch (err) {
    console.log("Cermin Sheet belum jalan (akan disusul jadwal otomatis):", err.message);
  }
};

const snap = await readTracker({ fresh: true });

if (undoFile) {
  const { clear, restore, skipped } = planUndo(JSON.parse(fs.readFileSync(undoFile, "utf8")), snap.items);
  save("cadangan-tracker", JSON.stringify(snap.items, null, 2), "json");
  await inChunks(restore, 200, (part) => writeCells(part.map(({ item, value }) => ({ segment: item.segment, row: item.row, col: "Klasifikasi", value }))));
  await inChunks(clear, 10, (part) => writeCells(part.flatMap((i) => COLS.map((col) => ({ segment: i.segment, row: i.row, col, value: "" })))));
  console.log("Dikembalikan ke Apresiasi:", clear.length, "| label dipulihkan:", restore.length, "| dilewati karena sudah diubah:", skipped);
  await mirror();
} else {
  const data = await getDashboardData();
  const candidates = ["b2c", "b2b"].flatMap((s) => buildCandidates(data, s));
  if (!candidates.length) throw new Error("Data survei kosong; dibatalkan.");
  const plan = planMigration(snap.items, candidates);
  const { move, check } = planMoves(snap.items, candidates);

  save("pratinjau-kategori", toCsv([["ID", "Label lama", "Usulan", "Keterangan", "Pernah diubah manual"], ...plan.map((p) => [p.id, p.old, p.proposed, p.status, p.manual ? "YA" : ""])]));
  const line = (c, note) => [c.responseId, c.segment, c.date, c.commentText, c.index?.toFixed(2), c.nps, c.classification.klass, note];
  save("screening-apresiasi", toCsv([["ID respons", "Segmen", "Tanggal", "Komentar", "Index", "Rekomendasi", "Usulan", "Tindakan"], ...move.map((c) => line(c, "dipindah")), ...check.map((c) => line(c, "perlu dicek, tidak dipindah"))]));

  const count = {};
  for (const p of plan) count[`${p.status}${p.manual ? " (manual)" : ""}`] = (count[`${p.status}${p.manual ? " (manual)" : ""}`] ?? 0) + 1;
  console.log("Case di tracker:", plan.length, count, "| Apresiasi dipindah:", move.length, "| perlu dicek:", check.length);

  if (!write) {
    console.log("Pratinjau saja. Tidak ada data yang diubah.");
  } else {
    save("cadangan-tracker", JSON.stringify(snap.items, null, 2), "json");
    const changes = rowsToWrite(plan, args.includes("--lewati-manual"));
    const today = todayWib();
    const ids = { b2c: nextId("b2c", snap.items), b2b: nextId("b2b", snap.items) };
    const rows = move.map((c) => {
      const row = toNewRow(c.segment, ids[c.segment](), c);
      return { ...row, target: movedTarget(today, row.priority), note: MOVED_NOTE };
    });
    // Daftar disimpan sebelum menulis, supaya bisa dibatalkan walau proses terputus di tengah.
    save("dipindah", JSON.stringify({
      moved: rows.map((r) => ({ segment: r.segment, id: r.id, responseId: r.responseId })),
      changed: changes.map((p) => ({ segment: p.segment, id: p.id, old: p.old, new: p.proposed })),
    }, null, 2), "json");
    await inChunks(changes, 200, (part) => writeCells(part.map((p) => ({ segment: p.segment, row: p.row, col: "Klasifikasi", value: p.proposed }))));
    for (const seg of ["b2c", "b2b"]) await inChunks(rows.filter((r) => r.segment === seg), 150, (part) => appendRows(seg, part));
    console.log("Klasifikasi diubah:", changes.length, "| dipindah dari Apresiasi:", rows.length);
    await mirror();
  }
}
