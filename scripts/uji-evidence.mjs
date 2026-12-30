// Uji tempel evidence (Ctrl+V) dengan berkas karangan. Tanpa jaringan, tanpa data asli: node scripts/uji-evidence.mjs
import assert from "node:assert/strict";
import "./ts-hook.mjs";

const { clipboardFiles, pastedName, takesPaste } = await import("../src/lib/followup/evidence-paste.ts");
const { ALL_EVIDENCE_EXTS, EVIDENCE_ACCEPT, EVIDENCE_RAW_MAX_BYTES, EVIDENCE_TYPES_TEXT, PACKAGE_EVIDENCE_EXTS, PACKAGE_EVIDENCE_TYPES_TEXT, evidenceRefusal, extOf, groupOfExt, unsupportedText } = await import("../src/lib/followup/evidence-shared.ts");

let pass = 0;
const fails = [];
const test = (name, fn) => {
  try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message.split("\n").join(" ")}`); }
};
const at = new Date(2026, 11, 30, 9, 4, 5);
const png = (name = "image.png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
const base = { onBox: true, typing: false, text: "", fileCount: 1 };

/** Ekstensi yang dijanjikan sebuah daftar jenis; nama program mewakili semua ekstensinya. */
const promised = (text) => {
  const groups = { word: ["doc", "docx"], excel: ["xls", "xlsx"], powerpoint: ["ppt", "pptx"], jpg: ["jpg", "jpeg"] };
  const only = [...text.matchAll(/\(\.(\w+)\)/g)].map((m) => m[1]);
  const words = text.replace(/\(\.\w+\)/g, "").toLowerCase().match(/\b(jpg|png|gif|webp|heic|pdf|word|excel|powerpoint|txt|rtf|odt|csv)\b/g);
  return words.flatMap((w) => (groups[w] ?? [w]).filter((e) => !only.length || !["word", "excel", "powerpoint"].includes(w) || only.includes(e))).sort();
};
test("pesan penolakan case menyebut persis jenis yang diterima", () => {
  assert.deepEqual(promised(EVIDENCE_TYPES_TEXT), [...ALL_EVIDENCE_EXTS].sort());
  assert.equal(evidenceRefusal({ name: "a.exe", size: 9 }), unsupportedText("a.exe", EVIDENCE_TYPES_TEXT));
});
test("pesan penolakan paket menyebut persis jenis yang diterima", () => assert.deepEqual(promised(PACKAGE_EVIDENCE_TYPES_TEXT), [...PACKAGE_EVIDENCE_EXTS].sort()));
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

// Satu kotak untuk semua jenis: jenis dikenali dari berkas, tanpa tombol pilihan.
const JENIS = { pdf: "dokumen", docx: "dokumen", jpg: "gambar", jpeg: "gambar", png: "gambar", gif: "gambar", webp: "gambar", heic: "gambar", pptx: "ppt", xlsx: "excel" };
test("semua jenis yang didukung diterima dan dikenali", () => {
  assert.deepEqual([...ALL_EVIDENCE_EXTS].sort(), Object.keys(JENIS).sort());
  assert.deepEqual(EVIDENCE_ACCEPT.split(",").sort(), Object.keys(JENIS).map((e) => `.${e}`).sort());
  for (const [ext, grup] of Object.entries(JENIS)) {
    for (const name of [`Bukti.${ext}`, `BUKTI.${ext.toUpperCase()}`]) {
      assert.equal(groupOfExt(extOf(name)), grup, name);
      assert.equal(evidenceRefusal({ name, size: 10 }), null, name);
    }
  }
});
test("jenis lain ditolak dengan nama berkas dan daftar yang boleh", () => {
  for (const name of ["a.exe", "b.zip", "c.docm", "d.svg", "foto.png.exe", "tanpa-ekstensi", ...["doc", "xls", "ppt", "txt", "csv", "rtf", "odt"].map((e) => `lama.${e}`)]) {
    const alasan = evidenceRefusal({ name, size: 10 });
    assert.ok(alasan?.startsWith(`${name}: jenis berkas tidak didukung. Gunakan foto`), `${name} -> ${alasan}`);
  }
});
test("berkas kosong dan terlalu besar ditolak", () => {
  assert.match(evidenceRefusal({ name: "a.pdf", size: 0 }), /berkas kosong/);
  assert.match(evidenceRefusal({ name: "a.pdf", size: EVIDENCE_RAW_MAX_BYTES + 1 }), /ukuran melebihi 25 MB/);
  assert.equal(evidenceRefusal({ name: "a.pdf", size: EVIDENCE_RAW_MAX_BYTES }), null);
});

for (const f of fails) console.error("GAGAL", f);
console.log(`${pass} lolos, ${fails.length} gagal`);
process.exit(fails.length ? 1 : 0);
