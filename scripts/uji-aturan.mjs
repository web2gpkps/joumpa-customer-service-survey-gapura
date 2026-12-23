// Uji aturan tindak lanjut dengan data karangan. Tanpa jaringan, tanpa data asli: node scripts/uji-aturan.mjs
import assert from "node:assert/strict";
import "./ts-hook.mjs";

process.env.TRACKER_BACKEND = "google";
process.env.SCREENING_BEFORE = "2026-12-23";
const { classify, buildSummary } = await import("../src/lib/followup/classify.ts");
const { buildCandidates } = await import("../src/lib/followup/candidates.ts");
const { autoTarget } = await import("../src/lib/followup/supabase-transport.ts");
const { COL, COLS, REMOVED_MARK, TARGET_DAYS } = await import("../src/lib/followup/types.ts");
const { planMigration, rowsToWrite, planMoves, planUndo, movedTarget, planRemoval, removalWrites, restoreWrites } = await import("../src/lib/followup/migration.ts");
const { applyPreview } = await import("../src/lib/followup/preview-view.ts");
const { previewOn, previewAllows } = await import("../src/lib/preview.ts");
const { uploadToDrive } = await import("../src/lib/followup/evidence.ts");
const { rpc, __setSupabaseRpc } = await import("../src/lib/followup/supabase-transport.ts");
const { callGoogle, readTracker, nextId } = await import("../src/lib/followup/tracker.ts");

let pass = 0;
const fails = [];
const test = (group, name, fn) => {
  try { fn(); pass++; } catch (e) { fails.push(`[${group}] ${name}: ${e.message.split("\n").join(" ")}`); }
};

const base = { index: 5, nps: 9, issueYes: false, improve: "", suggestion: "", lowItems: [] };
const low = [{ no: 1, text: "x", score: 3 }];
const is = (input, klass, priority) => {
  const c = classify({ ...base, ...input });
  assert.equal(c.klass, klass);
  assert.equal(c.priority, priority);
};
const K = "Keluhan & Kendala", S = "Skor Rendah ≤3", P = "Saran Perbaikan";

test("aturan", "Ya kendala, nilai tinggi", () => is({ issueYes: true }, K, "Tinggi"));
test("aturan", "keluhan walau nilai tinggi", () => is({ improve: "Pelayanan sangat lambat dan saya kecewa" }, K, "Tinggi"));
test("aturan", "keluhan menang atas skor rendah", () => is({ improve: "Saya kecewa", lowItems: low }, K, "Tinggi"));
test("aturan", "butir 3", () => is({ lowItems: low }, S, "Sedang"));
test("aturan", "dua butir rendah tetap Sedang", () => is({ lowItems: [...low, ...low], index: 3 }, S, "Sedang"));
test("aturan", "rekomendasi 6", () => is({ nps: 6 }, S, "Sedang"));
test("aturan", "skor rendah dengan saran", () => is({ lowItems: low, suggestion: "Sebaiknya tambah kursi di lounge" }, S, "Sedang"));
test("aturan", "saran, nilai baik", () => is({ suggestion: "Sebaiknya tambah kursi di lounge" }, P, "Rendah"));
test("aturan", "saran, rekomendasi kosong", () => is({ nps: null, suggestion: "Sebaiknya tambah kursi di lounge" }, P, "Rendah"));
test("aturan", "index 4,2 tanpa butir rendah", () => is({ index: 4.2 }, null, null));
test("aturan", "apresiasi", () => is({ suggestion: "-" }, null, null));
test("aturan", "tenggat 3/14/30", () => assert.deepEqual(TARGET_DAYS, { Tinggi: 3, Sedang: 14, Rendah: 30 }));
test("aturan", "ringkasan tidak menyebut standar bila index 4,50", () => assert.doesNotMatch(buildSummary({ ...base, index: 4.5, nps: 5, klass: S }).summary, /di bawah standar/));
test("aturan", "ringkasan menyebut standar bila index 4,20", () => assert.match(buildSummary({ ...base, index: 4.2, nps: 5, klass: S }).summary, /di bawah standar 4,50/));
test("aturan", "target otomatis Rendah +30", () => {
  const row = [];
  row[COL["Tanggal Survei"]] = 100;
  row[COL.Prioritas] = "Rendah";
  assert.equal(autoTarget(row), 130);
});

// Contoh bacaan teks dari spesifikasi (bergantung pada kamus baca).
for (const t of ["Sangat kotor", "Tidak baik", "Saya tidak puas", "kendalanya lama sekali"]) {
  test("kamus", `keluhan: ${t}`, () => assert.equal(classify({ ...base, improve: t }).complaint, true));
}
for (const t of ["enggak ada kendala", "tidak pernah ada kendala", "not bad"]) {
  test("kamus", `bukan keluhan: ${t}`, () => assert.equal(classify({ ...base, improve: t }).complaint, false));
}
for (const field of ["improve", "suggestion"]) {
  test("kamus", `tanpa pujian = Saran Perbaikan (${field})`, () => is({ [field]: "Jumlah kursi lounge" }, P, "Rendah"));
}
test("kamus", "keluhan pendek di kolom saran: Makanan dingin", () => is({ suggestion: "Makanan dingin" }, K, "Tinggi"));
test("kamus", "tidak ada yang perlu diperbaiki = Apresiasi", () => is({ suggestion: "Tidak ada yang perlu diperbaiki" }, null, null));
test("kamus", "saran panjang tanpa kata kunci tidak jadi Apresiasi", () =>
  assert.notEqual(classify({ ...base, suggestion: "Kalau boleh di area kedatangan diberi papan nama besar supaya keluarga kami mudah menemukan orang yang menunggu di sana nanti" }).klass, null));

for (const t of ["kurang ramah", "kurang dingin"]) {
  test("kamus", `keluhan: ${t}`, () => is({ suggestion: t }, K, "Tinggi"));
}

// B2C (dua kolom kendala) dan B2B dari baris sheet karangan.
const headers = ["5. Apakah Anda mengalami kendala selama menggunakan layanan?", "Apakah Anda mengalami kendala selama menggunakan layanan?"];
const response = (id, rowIndex, over = {}) => ({ id, rowIndex, date: "2026-12-24", station: "CGK", services: [], channels: [], institution: "PT Contoh", nps: 9, scores: [5], comments: { best: "", improve: "", suggestion: "" }, ...over });
const segment = (rows, responses) => ({ headers, rows, responses, sections: [{ title: "Reservasi", short: "Reservasi", statements: [{ no: 1, text: "Butir contoh" }] }] });
const data = {
  segments: {
    b2c: segment([["", "A. Ya/Yes, pernah mengalami Kendala"], ["B. Tidak", ""], ["", ""]], [response("c1", 0), response("c2", 1), response("c3", 2, { scores: [3] })]),
    b2b: segment([["A. Ya", ""], ["", ""]], [response("b1", 0), response("b2", 1, { comments: { best: "", improve: "", suggestion: "Sebaiknya tambah kursi di lounge" } })]),
  },
};
const of = (s) => buildCandidates(data, s).map((c) => [c.classification.klass, c.classification.priority]);
test("B2C", "A. Ya di kolom kedua, Tidak, butir 3", () => assert.deepEqual(of("b2c"), [[K, "Tinggi"], [null, null], [S, "Sedang"]]));
test("B2B", "A. Ya dan saran", () => assert.deepEqual(of("b2b"), [[K, "Tinggi"], [P, "Rendah"]]));

test("migrasi", "semua dinilai ulang termasuk manual, Apresiasi tidak ditulis", () => {
  const item = (id, responseId, klass, systemClass = klass) => ({ segment: "b2c", id, row: 3, responseId, klass, systemClass, history: "" });
  const cands = buildCandidates(data, "b2c");
  const plan = planMigration([item("1", "c1", "Pengalaman Kendala"), item("2", "c2", "Skor Rendah"), item("3", "c3", "Indikasi Kendala", "Skor Rendah"), item("4", "", "Skor Rendah")], cands);
  assert.deepEqual(plan.map((p) => p.status), ["berubah", "jadi Apresiasi", "berubah", "tanpa jawaban survei"]);
  assert.deepEqual(rowsToWrite(plan).map((p) => p.id), ["1", "3"]);
  assert.deepEqual(rowsToWrite(plan, true).map((p) => p.id), ["1"]);
  assert.deepEqual(plan.map((p) => p.manual), [false, false, true, false]);
  assert.deepEqual(rowsToWrite(planMigration([item("5", "c3", "Saran Perbaikan")], cands)).map((p) => p.proposed), [S]);
});

// Pindah dari Apresiasi, pembatalan, dan mode pratinjau.
const old = (id, rowIndex, over = {}) => response(id, rowIndex, { date: "2026-12-01", ...over });
const moveData = { segments: { b2c: segment([["", ""], ["", ""], ["", ""]], [old("m1", 0, { scores: [3] }), old("m2", 1), old("m3", 2, { scores: [2], station: "DPS" })]), b2b: segment([], []) } };
const legacy = { segment: "b2c", id: "B2C-007", row: 3, responseId: "", klass: "Skor Rendah", systemClass: "Skor Rendah", history: "", date: "2026-12-01", station: "DPS" };
test("pindah", "hanya yang perlu ditindaklanjuti; yang mirip case lama dicek dulu", () => {
  const { move, check } = planMoves([legacy], buildCandidates(moveData, "b2c"));
  assert.deepEqual([move.map((c) => c.responseId), check.map((c) => c.responseId)], [["m1"], ["m3"]]);
});
test("pindah", "tenggat dari tanggal dipindah", () => assert.equal(movedTarget("2026-12-23", "Sedang"), "2027-01-06"));
test("pindah", "batalkan hanya yang belum disentuh", () => {
  const item = (id, over) => ({ segment: "b2c", id, row: id.charCodeAt(0), responseId: id, status: "Dalam pemantauan", updatedBy: "Sistem", action: "", evidence: "", done: "", klass: S, ...over });
  const u = planUndo({ moved: [{ segment: "b2c", id: "a", responseId: "a" }, { segment: "b2c", id: "b", responseId: "b" }], changed: [{ segment: "b2c", id: "c", row: 99, responseId: "c", old: "Skor Rendah", new: S }] },
    [item("a"), item("b", { action: "sudah dikerjakan" }), item("c")]);
  assert.deepEqual([u.clear.map((i) => i.id), u.restore.map((r) => r.value), u.skipped.length], [["a"], ["Skor Rendah"], 1]);
});
const snap = { items: [legacy], raw: { b2c: [], b2b: [] }, removed: [], schemaReady: true, nextRow: { b2c: 4, b2b: 3 }, fetchedAt: 0 };
const shown = await applyPreview(snap, moveData, new Set());
test("pratinjau", "item pindahan muncul tanpa mengubah salinan asli", () => {
  assert.deepEqual(shown.items.map((i) => [i.id, i.klass]), [["B2C-007", "Skor Rendah"], ["B2C-008", S]]);
  assert.equal(snap.items.length, 1);
});
process.env.PRATINJAU_ATURAN = "1 ";
process.env.NODE_ENV = "production";
test("pratinjau", "mati di produksi", () => assert.equal(previewOn(), false));
process.env.NODE_ENV = "development";
delete process.env.VERCEL;
test("pratinjau", "hanya permintaan baca yang lolos", () => {
  assert.equal(previewOn(), true);
  assert.equal(previewAllows("https://x.test/rest/v1/rpc/tk_read", "POST"), true);
  assert.equal(previewAllows("https://x.test/rest/v1/rpc/tk_apply", "POST"), false);
  assert.equal(previewAllows("https://x.test/rest/v1/sheet_tab", "GET"), true);
  assert.equal(previewAllows("https://sheets.googleapis.com/v4/spreadsheets/x/values/A1", "PUT"), false);
  assert.equal(previewAllows("https://x.test/storage/v1/object/a", "POST"), false);
});
for (const [name, call] of [["rpc tulis ditolak", () => rpc("tk_apply")], ["tulis Sheet ditolak", () => callGoogle("/values:batchUpdate", { method: "POST" })], ["unggah Drive ditolak", () => uploadToDrive("a.pdf", new Uint8Array())]]) {
  const error = await call().then(() => null, (e) => e);
  test("pratinjau", name, () => assert.match(String(error), /Mode pratinjau/));
}

// Case Apresiasi lama: hanya yang belum dikerjakan yang dikeluarkan dari tracker.
const plain = (row, id, extra = {}, over = {}) => {
  const cells = new Array(COLS.length).fill("");
  const all = { ID: id, Status: "Dalam pemantauan", PIC: "Cabang CGK", "Diubah Oleh": "Sistem", "Pelanggan Dihubungi": false, "Target Selesai": "", ...extra };
  for (const [k, v] of Object.entries(all)) cells[COL[k]] = v;
  return { item: { segment: "b2c", id, row, responseId: `r-${id}`, station: "CGK", klass: "Skor Rendah", systemClass: "Skor Rendah", history: extra["Riwayat Perubahan"] ?? "", ...over }, cells };
};
const cases = [
  plain(3, "B2C-001"),
  plain(4, "B2C-002", { Status: "Selesai" }),
  plain(5, "B2C-003", { "Tindakan Follow Up": "sudah dihubungi" }),
  plain(6, "B2C-004", { "Link Evidence": "Foto | x" }),
  plain(7, "B2C-005", { "Riwayat Perubahan": "a" }),
  plain(8, "B2C-006", {}, { klass: "Saran + Skor Rendah" }),
  plain(9, "B2C-007", { PIC: "Orang lain" }),
  plain(10, "B2C-008", { "Target Selesai": 46000 }),
  plain(11, "B2C-009"), // masuk paket
];
const plan = cases.map(({ item }) => ({ segment: "b2c", id: item.id, row: item.row, status: "jadi Apresiasi" }));
const raw = { b2c: cases.map((c) => ({ row: c.item.row, cells: c.cells })), b2b: [] };
const { remove, keep } = planRemoval(cases.map((c) => c.item), raw, plan, new Set(["B2C-009"]));
test("keluar", "hanya yang belum disentuh", () => assert.deepEqual([remove.map((r) => r.id), keep.length], [["B2C-001"], 8]));
test("keluar", "baris tinggal penanda", () => assert.deepEqual(removalWrites(remove[0]).filter((w) => w.value !== "").map((w) => [w.col, w.value]), [["Catatan Sinkron", `${REMOVED_MARK}|B2C-001|r-B2C-001`]]));
test("keluar", "batalkan menulis isi semula", () => assert.deepEqual(restoreWrites(remove[0]).map((w) => w.value), remove[0].cells));
const mark = { segment: "b2c", row: 3, id: "B2C-001", responseId: "r-B2C-001" };
test("keluar", "batalkan butuh penanda dan belum dilacak lagi", () => {
  const record = { moved: [], changed: [], removed: remove };
  assert.equal(planUndo(record, [], [mark]).rows.length, 1);
  assert.match(planUndo(record, [], []).skipped[0], /B2C-001.*penanda/);
  assert.match(planUndo(record, [{ segment: "b2c", id: "B2C-010", responseId: "r-B2C-001" }], [mark]).skipped[0], /B2C-001.*case lagi/);
});

// Dua baris ber-ID sama (satu Apresiasi, satu Keluhan): yang Keluhan tidak ikut, yang Apresiasi ditahan.
const twins = [plain(3, "B2C-001"), plain(4, "B2C-001", {}, { responseId: "r-lain" }), plain(5, "B2C-002")];
const twinPlan = twins.map(({ item }) => ({ segment: "b2c", id: item.id, row: item.row, status: item.row === 4 ? "berubah" : "jadi Apresiasi" }));
const twinRaw = { b2c: twins.map((c) => ({ row: c.item.row, cells: c.cells })), b2b: [] };
const dup = planRemoval(twins.map((c) => c.item), twinRaw, twinPlan, new Set());
test("keluar", "ID ganda ditahan, baris lain tidak terbawa", () => assert.deepEqual([dup.remove.map((r) => r.row), dup.keep.map((k) => k.reasons)], [[5], [["ID ganda"]]]));

// Isian yang diketik langsung di Google Sheet menahan barisnya; kosong di ujung baris bukan perbedaan.
const two = [plain(3, "B2C-001"), plain(4, "B2C-002")];
const twoPlan = two.map(({ item }) => ({ segment: "b2c", id: item.id, row: item.row, status: "jadi Apresiasi" }));
const twoRaw = { b2c: two.map((c) => ({ row: c.item.row, cells: c.cells })), b2b: [] };
const typed = two[1].cells.map((v, k) => (k === COL["Tindakan Follow Up"] ? "diketik di Sheet" : v));
const sheetNow = { b2c: new Map([[3, [...two[0].cells, "", ""]], [4, typed]]), b2b: new Map() };
const viaSheet = planRemoval(two.map((c) => c.item), twoRaw, twoPlan, new Set(), sheetNow);
test("keluar", "ketikan di Sheet ditahan", () => assert.deepEqual([viaSheet.remove.map((r) => r.id), viaSheet.keep.map((k) => k.reasons)], [["B2C-001"], [["isi Google Sheet beda dari database"]]]));
test("keluar", "baris yang tidak ada di Sheet ditahan", () => assert.equal(planRemoval(two.map((c) => c.item), twoRaw, twoPlan, new Set(), { b2c: new Map(), b2b: new Map() }).remove.length, 0));

// ID ganda: batalkan memulihkan tiap baris dengan labelnya sendiri, dan yang tidak bisa dipulihkan dilaporkan.
const twin = (row, responseId, klass, over = {}) => ({ segment: "b2c", id: "B2C-001", row, responseId, klass, status: "Dalam pemantauan", updatedBy: "Sistem", action: "", evidence: "", done: "", ...over });
const changed = [
  { segment: "b2c", id: "B2C-001", row: 3, responseId: "x", old: "Skor Rendah", new: S },
  { segment: "b2c", id: "B2C-001", row: 4, responseId: "y", old: "Keluhan", new: "Keluhan & Kendala" },
];
const back = planUndo({ moved: [], changed }, [twin(3, "x", S), twin(4, "y", "Keluhan & Kendala")]);
test("batal", "ID ganda: dua label pulih ke baris masing-masing", () => assert.deepEqual([back.restore.map((r) => [r.item.row, r.value]), back.skipped], [[[3, "Skor Rendah"], [4, "Keluhan"]], []]));
test("batal", "baris berisi jawaban lain tidak ditimpa", () => {
  const u = planUndo({ moved: [], changed }, [twin(3, "lain", S), twin(4, "y", "Saran Perbaikan")]);
  assert.deepEqual([u.restore.length, u.skipped.length], [0, 2]);
});
test("batal", "ID ganda: baris pindahan dipilih lewat ID Respons", () => {
  const moved = [{ segment: "b2c", id: "B2C-001", responseId: "x" }];
  assert.deepEqual(planUndo({ moved, changed: [] }, [twin(3, "x", S), twin(4, "y", S)]).clear.map((i) => i.row), [3]);
  assert.equal(planUndo({ moved, changed: [] }, [twin(3, "x", S), twin(4, "x", S)]).clear.length, 0);
});

// Penanda dibaca kembali: barisnya tidak dipakai ulang dan nomor case tidak terulang.
const before = { TRACKER_BACKEND: process.env.TRACKER_BACKEND, PRATINJAU_ATURAN: process.env.PRATINJAU_ATURAN };
Object.assign(process.env, { TRACKER_BACKEND: "", PRATINJAU_ATURAN: "", SUPABASE_URL: "http://uji.invalid", SUPABASE_SECRET_KEY: "dummy" });
const marked = COLS.map((c) => (c === "Catatan Sinkron" ? `${REMOVED_MARK}|B2C-001|r-B2C-001` : ""));
__setSupabaseRpc(async (name, args) => (name === "__tabs" ? ["B2C", "B2B"] : { rev: 1, rows: args.p_tab === "B2C" ? [[2, [...COLS]], [3, marked]] : [[2, [...COLS]]] }));
const read = await readTracker({ fresh: true });
__setSupabaseRpc(null);
Object.assign(process.env, before);
test("keluar", "penanda bukan case", () => assert.deepEqual([read.items.length, read.removed, read.nextRow.b2c], [0, [mark], 4]));
test("keluar", "nomor case tidak dipakai ulang", () => assert.equal(nextId("b2c", [...read.items, ...read.removed])(), "B2C-002"));

// Kosong memakai tanggal deploy, env terisi menang, tanggal tidak sah menahan semua.
const { spawnSync } = await import("node:child_process");
for (const [value, since] of [["", "2026-12-23"], ["  ", "2026-12-23"], ["2027-01-05", "2027-01-05"], ["23-12-2026", "9999-12-31"], ["2026-99-99", "9999-12-31"], ["2026-02-30", "9999-12-31"]]) {
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", 'await import("./scripts/ts-hook.mjs"); console.log((await import("./src/lib/followup/types.ts")).RULES_SINCE)'], { env: { ...process.env, SCREENING_BEFORE: value }, encoding: "utf8" });
  test("batas", `SCREENING_BEFORE "${value}" -> ${since}`, () => assert.equal(out.stdout.trim(), since, out.stderr));
}

// Urutan "Terbaru": tanggal survei terbaru dulu, seri menurut nomor case (angka, bukan teks), tanpa tanggal paling bawah.
const { byNewest } = await import("../src/components/followup/shared.ts");
const ordered = [["B2C-999", "2026-12-02"], ["B2C-005", ""], ["B2C-1000", "2026-12-02"], ["B2B-001", "2026-12-20"], ["B2C-002", "2026-12-01"]].map(([id, date], row) => ({ id, date, row }));
test("urut", "terbaru", () => assert.deepEqual([...ordered].sort(byNewest).map((i) => i.id), ["B2B-001", "B2C-1000", "B2C-999", "B2C-002", "B2C-005"]));

console.log(`Lolos ${pass}, gagal ${fails.length}`);
for (const f of fails) console.log(" -", f);
process.exitCode = fails.length ? 1 : 0;
