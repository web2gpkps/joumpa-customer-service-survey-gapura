// Uji tempel evidence (Ctrl+V) dengan berkas karangan. Tanpa jaringan, tanpa data asli: node scripts/uji-evidence.mjs
import assert from "node:assert/strict";
import "./ts-hook.mjs";

const { clipboardFiles, pastedName, takesPaste } = await import("../src/lib/followup/evidence-paste.ts");
const { ALL_EVIDENCE_EXTS, extOf } = await import("../src/lib/followup/evidence-shared.ts");

let pass = 0;
const fails = [];
const test = (name, fn) => {
  try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message.split("\n").join(" ")}`); }
};
const at = new Date(2026, 11, 30, 9, 4, 5);
const png = (name = "image.png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
const base = { onBox: true, typing: false, text: "", fileCount: 1 };

test("gambar di atas kotak diambil", () => assert.equal(takesPaste(base), true));
test("di luar kotak tidak diambil", () => assert.equal(takesPaste({ ...base, onBox: false }), false));
test("teks saja tidak diambil", () => assert.equal(takesPaste({ ...base, text: "halo", fileCount: 0 }), false));
test("sel Excel (teks dan gambar) di kolom ketik tetap menjadi teks", () => assert.equal(takesPaste({ ...base, typing: true, text: "A\tB" }), false));
test("gambar murni saat kolom ketik fokus, kursor di atas kotak: diambil", () => assert.equal(takesPaste({ ...base, typing: true }), true));
test("teks dan gambar di atas kotak tanpa kolom ketik: gambarnya diambil", () => assert.equal(takesPaste({ ...base, text: "A\tB" }), true));
test("tangkapan layar diberi nama waktu", () => assert.equal(pastedName(png(), at), "tempelan-20261230-090405.png"));
test("tempelan kedua dibedakan", () => assert.equal(pastedName(png(), at, 1), "tempelan-20261230-090405-2.png"));
test("nama asli dipertahankan", () => assert.equal(pastedName(png("Briefing pagi.png"), at), "Briefing pagi.png"));
test("tanpa nama memakai jenis berkas", () => assert.equal(pastedName({ name: "", type: "image/jpeg" }, at), "tempelan-20261230-090405.jpg"));
test("jenis tidak didukung tetap ditolak pemeriksaan biasa", () => {
  for (const type of ["image/bmp", "image/svg+xml", "text/html", ""]) assert.equal(ALL_EVIDENCE_EXTS.includes(extOf(pastedName({ name: "", type }, at))), false, type);
});
test("papan klip kosong", () => assert.deepEqual(clipboardFiles(null), []));
test("files dibaca dan isinya utuh", () => {
  const [f] = clipboardFiles({ files: [png()], items: [] }, at);
  assert.deepEqual([f.name, f.type, f.size], ["tempelan-20261230-090405.png", "image/png", 4]);
});
test("items dipakai bila files kosong; teks dilewati", () => {
  const items = [{ kind: "string", getAsFile: () => null }, { kind: "file", getAsFile: () => png() }, { kind: "file", getAsFile: () => null }];
  assert.equal(clipboardFiles({ files: [], items }, at).length, 1);
});

for (const f of fails) console.error("GAGAL", f);
console.log(`${pass} lolos, ${fails.length} gagal`);
process.exit(fails.length ? 1 : 0);
