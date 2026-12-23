// Migrasi aturan baru untuk data lama: ubah kolom Klasifikasi case tracker, dan pindahkan item Apresiasi yang menurut
// aturan baru harus ditindaklanjuti (tenggat dihitung dari tanggal dipindah). Case yang menurut aturan baru
// Apresiasi dan belum dikerjakan dikeluarkan dari tracker; yang sudah dikerjakan tetap sebagai riwayat.
//   Pratinjau (hanya baca):  node --env-file=.env.local scripts/migrasi-kategori.mjs
//   Tulis (HANYA setelah kode baru terpasang di produksi, atas perintah):
//                            node --env-file=.env.local scripts/migrasi-kategori.mjs --tulis [--lewati-manual]
//                            (SCREENING_BEFORE kosong = 2026-12-23, sama dengan aplikasi)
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
if (!write && !undoFile) {
  const { installPreviewGuard } = await import("../src/lib/preview.ts");
  installPreviewGuard();
}

const { getDashboardData } = await import("../src/lib/sheets.ts");
const { buildCandidates } = await import("../src/lib/followup/candidates.ts");
const { readTracker, writeCells, appendRows, nextId, todayWib, usesSupabase, readMirrorSheet } = await import("../src/lib/followup/tracker.ts");
const { toNewRow } = await import("../src/lib/followup/sync.ts");
const { COLS, SCREENING_SET } = await import("../src/lib/followup/types.ts");
const { readPackages } = await import("../src/lib/followup/package-store.ts");
const { MOVED_NOTE, movedTarget, planMigration, planMoves, planRemoval, planUndo, removalWrites, restoreWrites, rowsToWrite, sameCells } = await import("../src/lib/followup/migration.ts");

if (!SCREENING_SET) throw new Error("SCREENING_BEFORE bukan tanggal sah. Isi YYYY-MM-DD yang benar-benar ada, atau kosongkan.");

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
const packagedIds = async () => new Set((await readPackages({ fresh: true })).packages.flatMap((p) => p.ids));
// Dengan TRACKER_BACKEND=google tracker adalah Sheet itu sendiri, jadi tidak ada yang perlu dibandingkan.
let sheetError = "";
const readSheet = async () => {
  if (!usesSupabase()) return undefined;
  try {
    return await readMirrorSheet();
  } catch (err) {
    if (write) throw new Error(`Google Sheet tidak terbaca (${err.message}). Tidak ada yang diubah.`);
    sheetError = err.message;
    return undefined;
  }
};
const keepDiff = (sheet, i) => !sameCells(snap.raw[i.segment].find((r) => r.row === i.row)?.cells ?? [], sheet[i.segment].get(i.row) ?? []);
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
  const record = JSON.parse(fs.readFileSync(undoFile, "utf8"));
  const { clear, restore, rows, skipped, already } = planUndo(record, snap.items, snap.removed);
  save("cadangan-tracker", JSON.stringify(snap.items, null, 2), "json");
  await inChunks(restore, 200, (part) => writeCells(part.map(({ item, value }) => ({ segment: item.segment, row: item.row, col: "Klasifikasi", value }))));
  await inChunks(clear, 10, (part) => writeCells(part.flatMap((i) => COLS.map((col) => ({ segment: i.segment, row: i.row, col, value: "" })))));
  await inChunks(rows, 10, (part) => writeCells(part.flatMap(restoreWrites)));
  console.log("Case dikembalikan ke tracker:", rows.length, "dari", (record.removed ?? []).length);
  console.log("Dikembalikan ke Apresiasi:", clear.length, "dari", record.moved.length);
  console.log("Label dipulihkan:", restore.length, "dari", record.changed.length, "| sudah seperti semula:", already);
  if (skipped.length) console.log(`TIDAK SEMUA dipulihkan. ${skipped.length} dilewati:`, skipped);
  else console.log("Semua yang tercatat sudah dipulihkan.");
  await mirror();
} else {
  const data = await getDashboardData();
  const candidates = ["b2c", "b2b"].flatMap((s) => buildCandidates(data, s));
  if (!candidates.length) throw new Error("Data survei kosong; dibatalkan.");
  const plan = planMigration(snap.items, candidates);
  const { move, check } = planMoves(snap.items, candidates);
  const sheet = await readSheet();
  const { remove, keep } = planRemoval(snap.items, snap.raw, plan, await packagedIds(), sheet);

  save("pratinjau-kategori", toCsv([["ID", "Label lama", "Usulan", "Keterangan", "Pernah diubah manual"], ...plan.map((p) => [p.id, p.old, p.proposed, p.status, p.manual ? "YA" : ""])]));
  const line = (c, note) => [c.responseId, c.segment, c.date, c.commentText, c.index?.toFixed(2), c.nps, c.classification.klass, note];
  save("screening-apresiasi", toCsv([["ID respons", "Segmen", "Tanggal", "Komentar", "Index", "Rekomendasi", "Usulan", "Tindakan"], ...move.map((c) => line(c, "dipindah")), ...check.map((c) => line(c, "perlu dicek, tidak dipindah"))]));

  const count = {};
  for (const p of plan) count[`${p.status}${p.manual ? " (manual)" : ""}`] = (count[`${p.status}${p.manual ? " (manual)" : ""}`] ?? 0) + 1;
  save("keluar-ke-apresiasi", toCsv([["ID", "Tindakan", "Alasan tetap"], ...remove.map((r) => [r.id, "dikeluarkan", ""]), ...keep.map((k) => [k.id, "tetap", k.reasons.join("; ")])]));
  console.log("Jadi Apresiasi:", remove.length + keep.length, "| dikeluarkan (belum dikerjakan):", remove.length, "| ditahan sebagai riwayat:", keep.length);
  const why = {};
  for (const r of keep.flatMap((k) => k.reasons)) why[r] = (why[r] ?? 0) + 1;
  if (keep.length) console.log("Alasan ditahan:", why);
  if (sheetError) console.log("Google Sheet TIDAK bisa diperiksa:", sheetError, "| angka di atas belum melihat ketikan di Sheet; --tulis akan ditolak.");
  else if (sheet) console.log("Google Sheet diperiksa. Baris yang isinya beda dari database:", snap.items.filter((i) => keepDiff(sheet, i)).length);
  console.log("Case di tracker:", plan.length, count, "| Apresiasi dipindah:", move.length, "| perlu dicek:", check.length);

  if (!write) {
    console.log("Pratinjau saja. Tidak ada data yang diubah.");
  } else {
    save("cadangan-tracker", JSON.stringify(snap.items, null, 2), "json");
    // Cermin menimpa baris Sheet yang ditulis, jadi isi Sheet sebelum migrasi ikut dicadangkan.
    if (sheet) save("cadangan-sheet", JSON.stringify({ b2c: [...sheet.b2c], b2b: [...sheet.b2b] }), "json");
    const changes = rowsToWrite(plan, args.includes("--lewati-manual"));
    const today = todayWib();
    const all = [...snap.items, ...snap.removed];
    const ids = { b2c: nextId("b2c", all), b2b: nextId("b2b", all) };
    const rows = move.map((c) => {
      const row = toNewRow(c.segment, ids[c.segment](), c);
      return { ...row, target: movedTarget(today, row.priority), note: MOVED_NOTE };
    });
    // Baca ulang tepat sebelum menulis: case yang baru saja disentuh tidak ikut dikeluarkan.
    const latest = await readTracker({ fresh: true });
    const still = planRemoval(latest.items, latest.raw, planMigration(latest.items, candidates), await packagedIds(), await readSheet()).remove;
    const same = new Set(still.map((r) => JSON.stringify(r)));
    const gone = remove.filter((r) => same.has(JSON.stringify(r)));
    // Daftar disimpan sebelum menulis, supaya bisa dibatalkan walau proses terputus di tengah.
    save("dipindah", JSON.stringify({
      moved: rows.map((r) => ({ segment: r.segment, id: r.id, responseId: r.responseId })),
      changed: changes.map((p) => ({ segment: p.segment, id: p.id, row: p.row, responseId: p.responseId, old: p.old, new: p.proposed })),
      removed: gone,
    }, null, 2), "json");
    await inChunks(changes, 200, (part) => writeCells(part.map((p) => ({ segment: p.segment, row: p.row, col: "Klasifikasi", value: p.proposed }))));
    for (const seg of ["b2c", "b2b"]) await inChunks(rows.filter((r) => r.segment === seg), 150, (part) => appendRows(seg, part));
    await inChunks(gone, 10, (part) => writeCells(part.flatMap(removalWrites)));
    console.log("Dikeluarkan ke Apresiasi:", gone.length);
    console.log("Klasifikasi diubah:", changes.length, "| dipindah dari Apresiasi:", rows.length);
    await mirror();
  }
}
