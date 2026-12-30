// Uji aturan Tindakan: akun utama (Admin, Management, Bu Agatha) boleh kosong, akses cabang tetap wajib mengisi.
// Memanggil server action asli dengan sesi bertanda tangan dan database di memori (tanpa jaringan, tanpa data produksi).
// Jalankan: node scripts/uji-tindakan.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, registerHooks } from "node:module";
// Muat paket CommonJS lebih dulu: Node 22 gagal ("Unexpected module status") bila pertama kali dimuat lewat import dari modul yang di-hook.
const require = createRequire(import.meta.url);
for (const p of ["jszip", "exceljs"]) require(p);
await import("./ts-hook.mjs");

// Pengganti next/headers dan next/navigation: cookie disimpan di memori.
const jar = new Map();
globalThis.__uji = {
  cookies: async () => ({ get: (k) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), set: (k, v) => void jar.set(k, v), delete: (k) => void jar.delete(k) }),
  headers: async () => new Headers({ "x-forwarded-for": `10.0.0.${(globalThis.__uji.n = (globalThis.__uji.n ?? 0) + 1)}` }),
};
const STUB = {
  "next/headers": "export const cookies = () => globalThis.__uji.cookies(); export const headers = () => globalThis.__uji.headers();",
  "next/navigation": "export const redirect = (to) => { throw new Error('REDIRECT ' + to); }; export const notFound = () => { throw new Error('NOT_FOUND'); };",
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUB[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUB[spec])}`, shortCircuit: true };
    return next(spec, ctx);
  },
});

for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "VERCEL"]) delete process.env[k];
Object.assign(process.env, {
  TRACKER_BACKEND: "", PRATINJAU_ATURAN: "", SUPABASE_URL: "http://uji.invalid", SUPABASE_SECRET_KEY: "dummy", AUTH_SECRET: "u".repeat(40),
  ADMIN_PASSWORD: "uji-1", DASHBOARD_PASSWORD: "uji-1", FOLLOWUP_ADMIN_PASSWORD: "uji-2", FOLLOWUP_MANAGER_PASSWORD: "uji-3", FOLLOWUP_VIEWER_PASSWORD: "uji-4", FOLLOWUP_AGATHA_PASSWORD: "uji-5-agatha",
});
globalThis.fetch = async (url) => { throw new Error(`Uji tidak boleh memakai jaringan: ${url}`); };

// Link akses cabang disimpan di folder sementara, bukan di repo.
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uji-tindakan-"));
fs.mkdirSync(path.join(tmp, ".data"));
const KODE = "ujiCabang01";
fs.writeFileSync(path.join(tmp, ".data", "share-links.json"), JSON.stringify([{ code: KODE, search: "", kind: "cabang", createdAt: "2026-12-01T00:00:00Z" }]));
process.chdir(tmp);
process.on("exit", () => { process.chdir(root); fs.rmSync(tmp, { recursive: true, force: true }); });

const auth = await import("../src/lib/followup/auth.ts");
const { signSession } = await import("../src/lib/session.ts");
const { COLS, COL, CLASSES } = await import("../src/lib/followup/types.ts");
const { __setSupabaseRpc } = await import("../src/lib/followup/supabase-transport.ts");
const { readTracker, updateItem, ValidationError } = await import("../src/lib/followup/tracker.ts");
const actions = await import("../src/app/tindak-lanjut/actions.ts");
const paket = await import("../src/app/tindak-lanjut/paket-actions.ts");
const { createCollective, itemsOfPackage, findPackage } = await import("../src/lib/followup/package-service.ts");
const { buildCasePdf, buildCaseWord } = await import("../src/lib/followup/case-docs.ts");
const { buildPackagePdf, buildPackageWord, buildPackageExcel } = await import("../src/lib/followup/package-docs.ts");

const ID = "B2C-001", ID2 = "B2C-002", LAMA = "Sudah menghubungi pelanggan";
const update = (patch, v = "", ...extra) => actions.updateFollowupItem("b2c", ID, patch, v, ...extra);
const reply = (input) => actions.replyFollowupItem("b2c", ID, input);

// Database di memori: tk_read dan tk_apply seperti di Supabase.
let tabs, rev;
function isi({ action = "", status = "Dalam pemantauan" } = {}) {
  const row = (id, n) => {
    const v = new Array(COLS.length).fill("");
    const set = { "ID": id, "Tanggal Survei": 46357, Bandara: "DPS", Klasifikasi: CLASSES[0], Prioritas: "Tinggi", "Kategori Isu": "Fasilitas", "Ringkasan Feedback": "Data karangan uji", Status: status, "Tindakan Follow Up": action, "Target Selesai": 46360, "Diubah Oleh": "Sistem", "ID Respons": `r-${n}` };
    for (const [k, x] of Object.entries(set)) v[COL[k]] = x;
    return v;
  };
  tabs = new Map([["B2C", new Map([[2, [...COLS]], [3, row(ID, 1)], [4, row(ID2, 2)]])], ["B2B", new Map([[2, [...COLS]]])]]);
  rev = new Map([["B2C", 1], ["B2B", 1]]);
  __setSupabaseRpc(async (name, a) => {
    if (name === "__tabs") return [...tabs.keys()];
    if (name === "tk_read") return { rev: rev.get(a.p_tab) ?? 0, rows: [...(tabs.get(a.p_tab) ?? [])].map(([n, c]) => [n, [...c]]) };
    if (name !== "tk_apply") throw new Error(`rpc tidak dikenal: ${name}`);
    const kena = new Set();
    for (const op of a.p_ops) {
      if (!tabs.has(op.tab)) tabs.set(op.tab, new Map());
      const t = tabs.get(op.tab);
      const awal = op.op === "append" ? Math.max(0, ...t.keys()) + 1 : op.row;
      op.rows.forEach((vals, i) => {
        const cells = [...(t.get(awal + i) ?? [])];
        vals.forEach((x, k) => { const c = (op.op === "append" ? 0 : op.col - 1) + k; while (cells.length < c) cells.push(""); cells[c] = x; });
        t.set(awal + i, cells);
      });
      kena.add(op.tab);
    }
    for (const t of kena) rev.set(t, (rev.get(t) ?? 0) + 1);
    return Object.fromEntries([...kena].map((t) => [t, rev.get(t)]));
  });
}
const sel = (col, n = 3) => tabs.get("B2C").get(n)[COL[col]] ?? "";

const exp = () => Date.now() + 60_000;
const menu = async (role, secret = auth.followupSecret()) => { jar.clear(); jar.set(auth.FOLLOWUP_COOKIE, await signSession({ exp: exp(), role }, secret)); };
const MASUK = {
  Admin: () => menu("admin"),
  Management: () => menu("manager"),
  "Bu Agatha": async () => { jar.clear(); await auth.setAgathaMenuCookie(); },
  Viewer: () => menu("viewer"),
  Cabang: async (station = "DPS") => { jar.clear(); assert.equal(await auth.startCabangSession(KODE, station), true); },
  "tanpa sesi": async () => jar.clear(),
};

let pass = 0;
const fails = [];
async function test(name, fn) {
  try { await fn(); pass++; } catch (err) { fails.push(`${name}: ${err.message}`); }
}
const KOSONG = ["", "   ", "\n\t", "\u200b\u2060", "\u00a0\ufeff"];

/* ── Akun utama ── */
for (const akun of ["Admin", "Management", "Bu Agatha"]) {
  await test(`${akun}: Closed tanpa Tindakan`, async () => {
    isi(); await MASUK[akun]();
    const r = await update({ status: "Selesai" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([sel("Status"), sel("Tindakan Follow Up"), sel("Tanggal Selesai") > 0], ["Selesai", "", true]);
    assert.equal(sel("Diubah Oleh"), r.item.updatedBy ?? sel("Diubah Oleh"));
    if (akun === "Bu Agatha") assert.equal(sel("Diubah Oleh"), "Bu Agatha");
    assert.match(sel("Riwayat Perubahan"), /Status: Dalam pemantauan → Selesai/);
    assert.doesNotMatch(sel("Riwayat Perubahan"), /Tindakan:/);
  });
  await test(`${akun}: ubah klasifikasi tanpa Tindakan`, async () => {
    isi(); await MASUK[akun]();
    const r = await update({ klass: CLASSES[1] });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([sel("Klasifikasi"), sel("Status"), sel("Tindakan Follow Up")], [CLASSES[1], "Dalam pemantauan", ""]);
  });
  await test(`${akun}: klasifikasi + Closed sekaligus`, async () => {
    isi(); await MASUK[akun]();
    const r = await update({ klass: CLASSES[1], status: "Selesai", action: "" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([sel("Klasifikasi"), sel("Status")], [CLASSES[1], "Selesai"]);
  });
}
for (const k of KOSONG) {
  await test(`Tindakan tersimpan tidak terhapus oleh ${JSON.stringify(k)}`, async () => {
    isi({ action: LAMA }); await MASUK.Admin();
    const r = await update({ status: "Selesai", action: k });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([sel("Status"), sel("Tindakan Follow Up"), r.item.action], ["Selesai", LAMA, LAMA]);
    assert.doesNotMatch(sel("Riwayat Perubahan"), /Tindakan:/);
  });
}
await test("Tindakan yang diisi tetap tersimpan dan tercatat", async () => {
  isi({ action: LAMA }); await MASUK.Admin();
  assert.equal((await update({ status: "Selesai", action: "Kursi ditambah" })).ok, true);
  assert.equal(sel("Tindakan Follow Up"), "Kursi ditambah");
  assert.match(sel("Riwayat Perubahan"), /Tindakan: Sudah menghubungi pelanggan → Kursi ditambah/);
});
await test("tidak otomatis Closed: tanpa status, status tetap", async () => {
  isi(); await MASUK.Admin();
  assert.equal((await update({ pic: "Budi" })).ok, true);
  assert.equal(sel("Status"), "Dalam pemantauan");
});
await test("versi lama tetap ditolak sebagai konflik", async () => {
  isi(); await MASUK.Admin();
  assert.equal((await update({ status: "Dalam proses" })).ok, true);
  const r = await update({ status: "Selesai" }, "2020-01-01T00:00:00.000Z");
  assert.deepEqual([r.ok, r.conflict, sel("Status")], [false, true, "Dalam proses"]);
});
await test("status di luar On Progress/Closed tetap ditolak untuk akun utama", async () => {
  isi(); await MASUK.Admin();
  const r = await update({ status: "Tidak perlu tindak lanjut" });
  assert.deepEqual([r.ok, r.error, sel("Status")], [false, "Pilih status On Progress atau Closed.", "Dalam pemantauan"]);
});

/* ── Akses cabang ── */
for (const status of ["Selesai", "Dalam proses"]) for (const k of KOSONG) for (const action of ["", LAMA]) {
  await test(`Cabang ${status}, remarks ${JSON.stringify(k)}, Tindakan lama ${JSON.stringify(action)}: ditolak`, async () => {
    isi({ action }); await MASUK.Cabang();
    const r = await reply({ status, remarks: k });
    assert.deepEqual([r.ok, r.error, sel("Status"), sel("Tindakan Follow Up")], [false, "Isi remarks terlebih dulu.", "Dalam pemantauan", action]);
  });
}
await test("Cabang: kiriman klien yang mengaku admin diabaikan", async () => {
  isi(); await MASUK.Cabang();
  const tipu = { role: "admin", actionOptional: true, isCabang: false };
  const a = await reply({ status: "Selesai", remarks: "", ...tipu });
  const b = await update({ status: "Selesai", ...tipu }, "", tipu);
  assert.deepEqual([a.ok, b.ok, b.error, sel("Status")], [false, false, "Tidak berwenang mengubah data.", "Dalam pemantauan"]);
});
await test("Cabang: cookie menu admin palsu tidak menaikkan hak", async () => {
  isi(); await MASUK.Cabang();
  jar.set(auth.FOLLOWUP_COOKIE, await signSession({ exp: exp(), role: "admin" }, "kunci-palsu"));
  assert.equal((await update({ status: "Selesai" })).ok, false);
  jar.set(auth.FOLLOWUP_COOKIE, jar.get(auth.CABANG_COOKIE)); // token cabang dipasang sebagai token menu
  assert.equal((await update({ status: "Selesai" })).ok, false);
  assert.equal((await reply({ status: "Selesai", remarks: "" })).ok, false);
  assert.equal(sel("Status"), "Dalam pemantauan");
});
await test("Cabang: remarks terisi diterima dan ditambahkan", async () => {
  isi({ action: LAMA }); await MASUK.Cabang();
  const r = await reply({ status: "Selesai", remarks: "Sudah dibersihkan" });
  assert.equal(r.ok, true, r.error);
  assert.equal(sel("Status"), "Selesai");
  assert.ok(sel("Tindakan Follow Up").startsWith(`${LAMA}\n[`) && sel("Tindakan Follow Up").endsWith("Cabang DPS] Sudah dibersihkan"));
});
await test("Cabang: case stasiun lain ditolak", async () => {
  isi(); await MASUK.Cabang("CGK");
  assert.deepEqual([(await reply({ status: "Selesai", remarks: "ok" })).ok, sel("Status")], [false, "Dalam pemantauan"]);
});
for (const akun of ["Viewer", "tanpa sesi"]) {
  await test(`${akun}: tidak bisa mengubah`, async () => {
    isi(); await MASUK[akun]();
    assert.deepEqual([(await update({ status: "Selesai" })).ok, (await reply({ status: "Selesai", remarks: "ok" })).ok, sel("Status")], [false, false, "Dalam pemantauan"]);
  });
}
await test("bawaan updateItem tetap wajib Tindakan (pemanggil baru tidak bisa lupa)", async () => {
  for (const patch of [{ status: "Selesai" }, { status: "Selesai", action: "\u200b" }]) {
    isi();
    await assert.rejects(() => updateItem("b2c", ID, patch, "Uji", ""), ValidationError);
    assert.equal(sel("Status"), "Dalam pemantauan");
  }
  isi({ action: LAMA });
  await assert.rejects(() => updateItem("b2c", ID, { action: "" }, "Uji", ""), ValidationError);
  assert.equal(sel("Tindakan Follow Up"), LAMA);
});

/* ── Paket cabang dan laporan ── */
const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
await test("paket: Tindakan kosong tidak merusak, remarks cabang tetap wajib", async () => {
  isi(); await MASUK.Admin();
  const { created } = await createCollective([ID, ID2], "Admin");
  assert.equal((await update({ status: "Selesai" })).ok, true);
  await MASUK.Cabang();
  for (const k of KOSONG) {
    const r = await paket.applyReplyAction(created.code, form({ mode: "remarks", status: "Selesai", remarks: k }));
    assert.deepEqual([r.ok, r.error, sel("Status", 4)], [false, "Isi remarks terlebih dulu.", "Dalam pemantauan"]);
  }
  assert.equal((await paket.applyReplyAction(created.code, form({ mode: "all", status: "Selesai", action: "" }))).ok, false);
  const ok = await paket.applyReplyAction(created.code, form({ mode: "remarks", status: "Selesai", remarks: "Sudah ditangani" }));
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual([sel("Tindakan Follow Up", 3), sel("Status", 4)], ["", "Selesai"]);
  assert.match(sel("Tindakan Follow Up", 4), /Cabang DPS\] Sudah ditangani$/);

  const pkg = await findPackage(created.code);
  const items = await itemsOfPackage(pkg);
  assert.deepEqual(items.map((i) => i.action === ""), [true, false]);
  await cekBerkas(buildPackagePdf(pkg, items), await buildPackageWord(pkg, items), await buildPackageExcel(pkg, items));
});
await test("laporan case PDF dan Word saat Tindakan kosong", async () => {
  isi(); await MASUK.Admin();
  assert.equal((await update({ status: "Selesai" })).ok, true);
  const item = (await readTracker({ fresh: true })).items.find((i) => i.id === ID);
  assert.deepEqual([item.status, item.action], ["Selesai", ""]);
  await cekBerkas(buildCasePdf(item), await buildCaseWord(item));
});
async function cekBerkas(pdf, word, excel) {
  const { extractText } = await import("unpdf");
  const JSZip = (await import("jszip")).default;
  const teks = (await extractText(new Uint8Array(pdf), { mergePages: true })).text;
  const xml = await (await JSZip.loadAsync(word)).file("word/document.xml").async("string");
  for (const isiBerkas of [teks, xml]) {
    assert.ok(isiBerkas.includes(ID) && isiBerkas.includes("Tindakan"), "ID dan judul Tindakan ada");
    assert.doesNotMatch(isiBerkas, /undefined|\bnull\b|NaN/);
  }
  if (excel) assert.ok((await JSZip.loadAsync(excel)).file("xl/workbook.xml"));
}

__setSupabaseRpc(null);
console.log(`Lolos ${pass}, gagal ${fails.length}`);
for (const f of fails) console.log(" -", f);
process.exitCode = fails.length ? 1 : 0;
