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
const segmen = (responses) => ({ responses, rows: [["<script>alert(1)</script>", "08x", "GA 402 1 Januari 2027"]], headers: ["1. Nama penumpang:", "2. Nomor HP penumpang (No. HP):", "5. Nomor penerbangan & Tanggal:"], sections: [{ title: "Keberangkatan", statements: [{ text: "Antrean" }, { text: "Petugas &amp; ramah" }] }] });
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

// Sheet (FORMATTED_VALUE) menulis jam 07.00-16.59 WIB sebagai satu digit UTC.
for (const t of ["2026-12-18 3:28:28", "2026-12-18 03:28:28", "2026-12-18T3:28:28", " 2026-12-18 3:28:28 "]) assert.equal(m.waktuMasuk(t), Date.parse("2026-12-18T03:28:28Z"), t);
assert.equal(m.waktuMasuk("2026-12-18 23:17:51"), Date.parse("2026-12-18T23:17:51Z"));
for (const t of ["", "2026-12-18", "18/12/2026 3:28:28", "2026-12-18 25:00:00", "2026-12-18 123:00:00"]) assert.ok(Number.isNaN(m.waktuMasuk(t)), t);
const satuDigit = data([jwb("b2cPagi", "2027-01-02 3:28:28", { improve: "Toilet kotor" })], [jwb("b2bPagi", "2027-01-02 3:28:28", { improve: "Toilet kotor" })]);
assert.deepEqual(m.daftarEmail(satuDigit, aktif), [{ id: "b2cPagi", segmen: "b2c" }, { id: "b2bPagi", segmen: "b2b" }]);
assert.deepEqual(m.waktuTidakTerbaca(satuDigit), []);
assert.deepEqual(m.waktuTidakTerbaca(d), ["b2c baris 2"]);

/* ---------- templat ---------- */
const polos = (h) => h.replaceAll("<wbr>", "");
const surat = m.susunEmail(m.jawabanEmail(d, { id: "tanpaTeksRendah", segmen: "b2c" }));
assert.equal(surat.judul, "[CSS JOUMPA B2C] CGK — 1.50");
for (const t of [
  '<p style="margin:0;font-size:11px;text-align:left;">Kepada Yth.<br>Manajemen PT Gapura Angkasa</p>',
  "dari responden <b>CSS JOUMPA - B2C:</b></p>",
  "Tidak ada komentar tertulis",
  ">1,50</b></td>",
  "</table><p ",
  '>Layanan: Transfer | Flight : GA-402, <span style="white-space:nowrap">02-Jan-2027</span></p>',
  "<b>Rating rendah pada pelayanan:</b>",
  ">Keberangkatan</td>",
  ">1,50</td>",
  ">Akses Dashboard CSS JOUMPA - Akses Cabang</b>",
  '<a href="https://css-joumpa-station-access-gapura-oneclick.pages.dev"',
]) assert.ok(polos(surat.html).includes(t), t);
for (const t of ["Antrean", "ramah", "Pertanyaan", " / 5", "Instansi", "Mohon dapat", "Hormat kami", "tindak-lanjut"]) assert.ok(!surat.html.includes(t), "tanpa: " + t);
assert.ok(!surat.html.includes("<script>"), "data responden di-escape");
assert.ok(!surat.html.includes("&amp;amp;"));
assert.ok(surat.html.endsWith(".pages.dev</a>&nbsp;</p></div>"), "tidak ada apa pun setelah tautan");

// Sapaan baru: dua baris, rata kiri, paragraf pertama; sapaan lama tidak tersisa (B2C dan B2B).
for (const h of [surat.html, m.susunEmail(m.jawabanEmail(d, { id: "mitra", segmen: "b2b" })).html]) {
  assert.ok(h.replace(/^<div[^>]*>/, "").startsWith('<p style="margin:0;font-size:11px;text-align:left;">Kepada Yth.<br>Manajemen PT Gapura Angkasa</p>'), "sapaan");
  assert.ok(h.includes('<p style="margin:0;font-size:11px;text-align:left;">Berikut kami informasikan'), "kalimat pembuka rata kiri");
  assert.ok(!h.includes("di Tempat") && !h.includes("Yth. Manajemen"), "sapaan lama");
}
const b2b = m.susunEmail(m.jawabanEmail(d, { id: "mitra", segmen: "b2b" }));
assert.match(b2b.judul, /^\[CSS JOUMPA B2B\] CGK — 5\.00$/);
for (const t of ["CSS JOUMPA - B2B:", ">Instansi/Perusahaan</th>", ">PT Contoh</div></td>", '>Layanan: Transfer, <span style="white-space:nowrap">02-Jan-2027</span></p>', "Tidak ada penilaian area layanan bernilai rendah"]) assert.ok(polos(b2b.html).includes(t), t);
assert.ok(!polos(b2b.html).includes("Flight :"), "B2B tanpa penerbangan");

// Kontak = telepon + email; data kosong tidak meninggalkan label menggantung.
assert.match(polos(m.susunEmail(m.CONTOH).html), />0800-0000-0000<br><a href="mailto:contoh@example\.com"/);
assert.ok(polos(m.susunEmail(m.CONTOH).html).includes('Flight : GA-000, <span style="white-space:nowrap">28-Des-2026</span></p>'));
/* Tanggal yang diketik penumpang tidak pernah tampil; nomor penerbangan tetap. */
for (const [raw, hasil] of [
  ["XX 000 15 Januari 2027", "XX 000"], ["ga402/12/01/2027", "GA-402"], ["GA402 28/12", "GA-402"], ["2026-12-28 GA402", "GA-402"], ["GA-402, 28 Des 2026", "GA-402"], ["GA 402 Dec 28, 2026", "GA-402"],
  ["ID 6512 tgl 28", "ID-6512"], ["JT610 281226", "JT-610"], ["8B 123 28 12 2026", "8B-123"], ["JT 34 & JT 35 28/12/2026", "JT-34 & JT-35"], ["Qg955&Qg955", "QG-955"], ["GA402 delay 3 jam", "GA-402"], ["GA 402 at 10:30", "GA-402"],
  ["JT 80/30 november 2026", "JT-80"], ["JT81/04Dec", "JT-81"], ["JT80/14Dec", "JT-80"], ["JT34/28/12/2026", "JT-34"], ["QG 81.28.12.2026", "QG-81"], ["GA 611/Nov 7th 2026", "GA-611"], ["QG 965 th 2026", "QG-965"], ["IW 1937/11/11/2026", "IW-1937"],
  ["GA 5 november 2026", ""], ["GA 28/12/2026", ""], ["GA 12 Nobember 2026", ""], ["SM95WK", ""], ["CG21XZ", ""], ["Flight no 402", "no 402"], ["8B - 251", "8B-251"], ["3U-3986", "3U-3986"], ["3u6617", "3U-6617"], ["8v5256", "8v5256"], ["28 Des2026", ""], ["28-Okt2026", ""], ["th2026", ""], ["jam 1030", ""], ["GA 28 12 2026", ""], ["GA 28 Dsember 2026", ""], ["QH96RJ/SEQ#106", ""], ["SEQ#0157", ""], ["02 December 202)", ""], ["HT80 23 Nov 2026", "HT-80"], ["FS920 / 17 Desember 2026", "FS-920"], ["G607", "G607"], ["Q6333", "Q6333"], ["R1250 / 02 DESEMBER", "R1250"], ["Garuda 402, 28/12/2026", "402"],
  ["20,10,2026", ""], ["21ocr26", ""], ["23Nevember", ""], ["12 Nobember 2026", ""], ["28–12–2026", ""], ["2026 12 28", ""], ["28 Disember 2026", ""], ["28 desember tahun 2026", ""], ["28DEC26/28 Desember 2026", ""], ["di 28 Desmber 2026", ""], ["DES26", ""], ["besok pagi", ""], ["", ""],
]) assert.equal(m.nomorPenerbangan(raw), hasil, raw);
assert.match(m.susunEmail({ ...m.CONTOH, station: "", layanan: "", penerbangan: "-", csi: null, masuk: "" }).html, />-<\/div><\/td>.*<\/table><p [^>]*>&nbsp;<\/p>/);
assert.equal(m.susunEmail({ ...m.CONTOH, station: "", csi: null }).judul, "[CSS JOUMPA B2C]");
assert.ok(!m.susunEmail({ ...m.CONTOH, station: "A|B" }).judul.includes("|"));
// Teks panjang harus bisa patah; emoji tidak terbelah; huruf 10px di tabel, 11px di luar.
const panjang = m.susunEmail({ ...m.CONTOH, nama: "Namapanjangsekalitanpaspasi", komentar: ["Terimakasih🙏🙏🙏", "<b>x</b>"] }).html;
assert.ok(panjang.includes(">Namapanjangs<wbr>ekalitanpasp<wbr>asi</div>") && !panjang.includes("<b>x"));
assert.ok(panjang.isWellFormed() && polos(panjang).includes("Terimakasih🙏🙏🙏"));
assert.ok(!/<t[hd] (?![^>]*font-size:10px)/.test(panjang) && !/<p (?![^>]*font-size:11px)/.test(panjang));
assert.ok(!/<p (?![^>]*text-align:justify)(?![^>]*color:#4a5a53)(?![^>]*>(?:Berikut kami|Kepada Yth))/.test(panjang) && !/<t[hd] (?![^>]*text-align:left)/.test(panjang));
// Rating rendah: satu baris per area, rata-rata semua jawaban di area itu.
const dua = data([jwb("y", "2027-01-02 02:00:00", { scores: [2, 5, 4, 5, null, null] })]);
dua.segments.b2c.sections = ["Area A", "Area B", "Area C"].map((title) => ({ title, statements: [{ text: "soal satu" }, { text: "soal dua" }] }));
assert.deepEqual(m.jawabanEmail(dua, { id: "y", segmen: "b2c" }).rendah, [{ area: "Area A", nilai: 3.5 }]);

/* ---------- tanggal "Submitted at" (UTC di sheet, tampil tanggal WIB) ---------- */
assert.equal(m.tanggalWib("2026-12-28 13:47:47"), "28-Des-2026");
assert.equal(m.tanggalWib("2026-12-28 3:05:00"), "28-Des-2026", "jam satu digit");
assert.equal(m.tanggalWib("2026-12-28 17:00:00"), "29-Des-2026", "tanggal bergeser");
assert.equal(m.tanggalWib("2026-12-31 18:30:00"), "01-Jan-2027", "tahun bergeser");
for (const t of ["", "-", "besok", "28/12/2026 13:47", "2026-12-28"]) {
  assert.equal(m.tanggalWib(t), "", t);
  const h = m.susunEmail({ ...m.CONTOH, masuk: t }).html;
  assert.ok(!h.includes("<span") && !h.includes(", </p>") && !/\d{4}/.test(h.match(/<\/table><p [^>]*>(.*?)<\/p>/)[1]) && h.includes("Layanan: "), "tanpa tanggal, email tetap jadi: " + t);
}
for (const segmen of ["b2c", "b2b"])
  assert.match(m.susunEmail({ ...m.CONTOH, segmen, layanan: "", penerbangan: "" }).html, /<\/table><p [^>]*><span [^>]*>28-Des-2026<\/span><\/p>/, "tanpa info lain: tanggal tetap tampil " + segmen);
for (const o of [{}, { segmen: "b2b" }, { penerbangan: "" }, { layanan: "" }]) {
  const baris = m.susunEmail({ ...m.CONTOH, ...o }).html.match(/<\/table><p [^>]*>(.*?)<\/p>/)[1];
  assert.deepEqual(baris.match(/\d{2}-[A-Za-z]{3}-\d{4}/g), ["28-Des-2026"], "satu tanggal: " + baris);
}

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
