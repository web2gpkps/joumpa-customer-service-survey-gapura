// Uji email eskalasi dengan data karangan. Tidak ada jaringan dan tidak ada email: node scripts/uji-email.mjs
import assert from "node:assert/strict";
import "./ts-hook.mjs";

const m = await import("../src/lib/followup/email-eskalasi.ts");
const { kirimEskalasi } = await import("../src/lib/followup/email-kirim.ts");

/* ---------- aturan ---------- */
assert.equal(m.bacaAktifSejak(undefined), null);
assert.equal(m.bacaAktifSejak(""), null);
assert.equal(m.bacaAktifSejak("2027-01-02T08:00:00"), null, "tanpa zona ditolak");
const AKTIF = "2027-01-02T08:00:00+07:00"; // = 01:00 UTC
const aktif = m.bacaAktifSejak(AKTIF);

const jwb = (id, submittedAt, o = {}) => ({ id, submittedAt, rowIndex: 0, station: "CGK", institution: o.institution ?? "", services: ["Transfer"], scores: o.scores ?? [5, 5], comments: { best: o.best ?? "", improve: o.improve ?? "", suggestion: "" } });
const segmen = (responses) => ({ responses, rows: [["<script>alert(1)</script>", "08x", "XX 1"]], headers: ["1. Nama penumpang:", "2. Nomor HP penumpang (No. HP):", "5. Nomor penerbangan & Tanggal:"], sections: [{ title: "Keberangkatan", statements: [{ text: "Antrean" }, { text: "Petugas &amp; ramah" }] }] });
const data = (b2c, b2b = []) => ({ segments: { b2c: segmen(b2c), b2b: segmen(b2b) } });
const d = data(
  [
    jwb("baru2", "2027-01-02 03:00:00", { improve: "Toilet kotor" }),
    jwb("lama", "2027-01-02 00:59:59", { improve: "Toilet kotor" }),
    jwb("tanpaWaktu", "", { improve: "Toilet kotor" }),
    jwb("puji", "2027-01-02 02:00:00", { improve: "sudah bagus", scores: [1, 1] }),
    jwb("tanpaTeksRendah", "2027-01-02 02:00:00", { scores: [1, 2] }),
    jwb("tanpaTeks3", "2027-01-02 02:00:00", { scores: [3, 3] }),
    jwb("b2c-7", "2027-01-02 02:00:00", { improve: "Toilet kotor" }),
  ],
  [jwb("mitra", "2027-01-02 02:30:00", { improve: "Toilet kotor", institution: "PT Contoh" })],
);
assert.deepEqual(m.daftarEmail(d, aktif).map((x) => x.id), ["tanpaTeksRendah", "mitra", "baru2"], "layak, setelah aktivasi, paling lama dulu");
assert.deepEqual(m.daftarEmail(d, null), []);

/* ---------- templat ---------- */
const surat = m.susunEmail(m.jawabanEmail(d, { id: "tanpaTeksRendah", segmen: "b2c" }), "https://x.example/tindak-lanjut");
assert.equal(surat.judul, "[CSS JOUMPA] CGK - Eskalasi Feedback Penumpang");
for (const t of ["JOUMPA B2C", "Tidak ada komentar tertulis", "<b>1,50</b>", "1 / 5", "2 / 5", "Keberangkatan", "Penerbangan: XX 1", "https://x.example/tindak-lanjut"]) assert.ok(surat.html.includes(t), t);
assert.ok(!surat.html.includes("<script>"), "data responden di-escape");
assert.ok(!surat.html.includes("&amp;amp;"));
assert.ok(m.susunEmail(m.jawabanEmail(d, { id: "mitra", segmen: "b2b" })).html.includes("Instansi: PT Contoh"));

/* ---------- pengiriman ---------- */
function dunia(ids, o = {}) {
  const toko = new Map();
  const w = { toko, mail: [], status: 202, now: Date.parse("2027-01-02T05:00:00Z"), dibaca: 0 };
  const redis = async (c, k, v, ...rest) => {
    if (c === "GET") return toko.get(k) ?? null;
    if (c === "DEL") return void toko.delete(k);
    if (c === "SET") {
      if (rest.includes("NX") && toko.has(k)) return null;
      toko.set(k, v);
      return "OK";
    }
    if (c === "INCR" || c === "DECR") return toko.set(k, Number(toko.get(k) ?? 0) + (c === "INCR" ? 1 : -1)).get(k);
    return 1;
  };
  const env = { EMAIL_ESKALASI_AKTIF_SEJAK: AKTIF, EMAIL_WEBHOOK_URL: "https://hook.example", EMAIL_WEBHOOK_KODE: "k".repeat(32), ...o.env };
  const isi = data(ids.map((id, i) => jwb(id, `2027-01-02 02:${String(i % 60).padStart(2, "0")}:00`, { improve: `Toilet kotor ${id}` })));
  w.alat = {
    env, redis: "redis" in o ? o.redis : redis, now: () => w.now,
    data: async () => (w.dibaca++, isi),
    fetch: async (_u, init) => {
      if (w.status === 0) throw new Error("putus");
      if (w.status < 300) w.mail.push(JSON.parse(init.body));
      return { status: w.status };
    },
  };
  w.jalan = (berubah = 1) => kirimEskalasi(w.alat, berubah);
  return w;
}

// Sakelar mati: salah satu syarat kosong = tidak membaca data dan tidak mengirim.
for (const o of [{ env: { EMAIL_ESKALASI_AKTIF_SEJAK: "" } }, { env: { EMAIL_WEBHOOK_URL: "" } }, { env: { EMAIL_WEBHOOK_KODE: "" } }, { redis: null }]) {
  const w = dunia(["a"], o);
  assert.deepEqual(await w.jalan(), { aktif: false, terkirim: 0 });
  assert.equal(w.mail.length + w.dibaca + w.toko.size, 0);
}

let w = dunia(["a", "b"]);
await w.jalan();
await w.jalan();
assert.deepEqual(w.mail.map((e) => e.html.match(/Toilet kotor (\w+)/)[1]), ["a", "b"], "berurutan, tidak kirim ulang");
assert.equal(w.mail[0].kode, "k".repeat(32));
assert.equal(w.toko.get("joumpa:email:kirim:a"), "terkirim");

w = dunia(["a"]);
await w.jalan(0);
w.toko.delete("joumpa:email:kirim:a");
await w.jalan(0);
assert.equal(w.dibaca, 1, "tanpa baris baru tidak membaca data terus-menerus");

w = dunia(["a", "b"]);
w.status = 429;
await w.jalan();
assert.equal(w.toko.has("joumpa:email:kirim:a"), false, "ditolak jelas: boleh dicoba lagi");
w.status = 202;
await w.jalan();
assert.equal(w.mail.length, 2);

for (const status of [500, 0]) {
  w = dunia(["a", "b"]);
  w.status = status;
  await w.jalan();
  w.status = 202;
  await w.jalan();
  assert.deepEqual(w.mail.map((e) => e.html.match(/Toilet kotor (\w+)/)[1]), ["b"], "tidak pasti: tidak dikirim ulang");
  assert.equal(w.toko.get("joumpa:email:kirim:a"), "mengirim");
}

w = dunia(["a"]);
w.toko.set("joumpa:email:kunci", "1");
await w.jalan();
assert.equal(w.mail.length, 0, "tidak jalan ganda");

w = dunia(Array.from({ length: 130 }, (_, i) => `n${i}`));
await w.jalan();
await w.jalan();
assert.equal(w.mail.length, 100, "maksimal 100 per hari");
w.now += 86_400_000;
await w.jalan();
assert.equal(w.mail.length, 130, "sisanya besok");
assert.equal(new Set(w.mail.map((e) => e.html)).size, 130);

w = dunia(["a"]);
w.alat.redis = async () => { throw new Error("redis mati"); };
await assert.rejects(w.jalan());
assert.equal(w.mail.length, 0, "catatan gangguan: tidak mengirim");

console.log("uji email eskalasi JOUMPA lulus");
