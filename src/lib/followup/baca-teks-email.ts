/* Salinan aturan baca teks dari CSS Airline, dipakai HANYA oleh email eskalasi (kategori dashboard tidak berubah). */
/**
 * Baca teks komentar dan tentukan kategori tindak lanjut. Aturan kata saja: tanpa AI, tanpa jaringan.
 *
 * Berkas ini sengaja TANPA import supaya bisa disalin apa adanya (Airline dan JOUMPA harus identik) dan dijalankan
 * langsung dengan `node --experimental-strip-types`.
 *
 * Urutan baca:
 *  1. teks dipecah per klausa (tanda baca, "tapi", "namun", "but");
 *  2. tiap klausa dirapikan (singkatan, salah ketik umum, huruf diulang);
 *  3. keluhan = kata buruk yang tidak disangkal, atau kata baik yang disangkal ("tidak puas");
 *  4. saran = kata permintaan yang tidak disangkal;
 *  5. bila ragu (teks panjang atau tanpa pujian), dianggap perlu ditindaklanjuti.
 */

/* ---------- kategori ---------- */

export const KATEGORI = ["Keluhan & Kendala", "Skor Rendah ≤3", "Saran Perbaikan"] as const;
export type Kategori = (typeof KATEGORI)[number];
export type Prioritas = "Tinggi" | "Sedang" | "Rendah";

export const PRIORITAS_KATEGORI: Record<Kategori, Prioritas> = {
  "Keluhan & Kendala": "Tinggi",
  "Skor Rendah ≤3": "Sedang",
  "Saran Perbaikan": "Rendah",
};
export const HARI_PRIORITAS: Record<Prioritas, number> = { Tinggi: 3, Sedang: 14, Rendah: 30 };

/** Butir bernilai sampai angka ini dianggap skor rendah. */
export const SKOR_RENDAH_MAKS = 3;
/** Skor rekomendasi (0–10) sampai angka ini dianggap detraktor. */
export const REKOMENDASI_RENDAH_MAKS = 6;

/* ---------- kamus ---------- */

export const normText = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const words = (s: string) => s.split(" ").filter(Boolean);

/** Huruf berulang dilipat supaya salah ketik ("baikk", "kotorr") tetap dikenali. */
const fold = (t: string) => t.replace(/(.)\1+/g, "$1");
const set = (s: string) => new Set(words(s).map(fold));

/** Singkatan dan salah ketik umum. */
const ALIAS: Record<string, string> = {
  tdk: "tidak", tdak: "tidak", tak: "tidak", gak: "tidak", ga: "tidak", gk: "tidak", nggak: "tidak", ngga: "tidak",
  enggak: "tidak", engga: "tidak", nggk: "tidak", ndak: "tidak", nda: "tidak", kagak: "tidak", gx: "tidak", tidk: "tidak",
  gada: "tidak ada", gaada: "tidak ada", tdkada: "tidak ada", yg: "yang", bgt: "banget", sgt: "sangat", sngt: "sangat",
  krg: "kurang", kurg: "kurang", kurng: "kurang", krang: "kurang", kurag: "kurang", blm: "belum", blum: "belum",
  dgn: "dengan", sdh: "sudah", udah: "sudah", udh: "sudah", jgn: "jangan", hrs: "harus", tlg: "tolong", tlong: "tolong",
  mhon: "mohon", kendalah: "kendala", kendla: "kendala", kndala: "kendala", kedala: "kendala", kcewa: "kecewa",
  kecwa: "kecewa", telambat: "terlambat", trlambat: "terlambat", trlalu: "terlalu", brsih: "bersih", ramh: "ramah",
  koto: "kotor", lemot: "lambat", lelet: "lambat", kelamaan: "terlalu lama", sya: "saya", bs: "bisa", bsa: "bisa",
  lbh: "lebih", tmbh: "tambah", tmbah: "tambah", tida: "tidak", engk: "tidak", tidakada: "tidak ada",
  perly: "perlu", diingin: "dingin", memuasakan: "memuaskan", masukkan: "masukan", dperbaiki: "diperbaiki", utk: "untuk", smntra: "sementara", smentara: "sementara", semantra: "sementara",
  sementra: "sementara", ngak: "tidak", saranya: "saran", smga: "semoga", smoga: "semoga", smg: "semoga", semga: "semoga",
  semiga: "semoga", smakin: "semakin", smkin: "semakin", semkin: "semakin", bagis: "bagus", semog: "semoga", smeoga: "semoga", tidal: "tidak", mbk: "mbak", mbknya: "mbaknya", cakep: "cantik", cakepp: "cantik", sekses: "sukses",
  sujses: "sukses", manatap: "mantap", konsiten: "konsisten", baij: "baik", semangt: "semangat", bgus: "bagus", memuskan: "memuaskan", memuaskn: "memuaskan", perfecto: "perfect",
};

/** Tulisan ulang singkat: "cantik2" → "cantik", "di selesaikan" → "diselesaikan", "tidak ad" → "tidak ada". */
/** Salah ketik yang bentuknya banyak: "perthankan", "tingkatakan", "trimakasih". */
const EJAAN: [RegExp, string][] = [
  [/\bdi ?pertahanan\b/g, "dipertahankan"],
  [/\bd (?=pertahankan)/g, "di "],
  [/\b(di ?|mem ?)?(pertahan\w*|perthan\w*|perthakn|petrhankan|pertahkan|petahankan|mempetahankan)( kan\b)?/g, "pertahankan"],
  [/\b(di ?)?(tingkat kan|tingkatakan|tinggakatkan|tinggkatkan|tingkatka|dintingkatkan)\b/g, "tingkatkan"],
  [/\b(trimakasih|terimakasi|trimaksih|terimaksih|trima kasih)\b/g, "terimakasih"],
  [/\bdikonsisten( kan)?\b/g, "konsisten"],
];

const baku = (s: string): string =>
  EJAAN.reduce((t, [re, to]) => t.replace(re, to), alias(s));

const alias = (s: string): string =>
  words(s)
    .map((w) => w.replace(/^([a-z]{3,})2$/, "$1"))
    .map((w) => ALIAS[w] ?? w)
    .join(" ")
    .replace(/\b(tidak|belum) (ad a|ad|adq|adak|ade|ads|asa|da|de|qda|qdq)\b/g, "$1 ada")
    .replace(/\bdi (?=(tanggapi|tangani|selesaikan|bantu|atasi|pertahankan|tingkatkan|perbaiki|temukan|kembalikan)\w*\b)/g, "di");

/** Kata yang menandai hal buruk. "kurang" sengaja termasuk: "kurang ramah" adalah keluhan. */
const BURUK = set(
  "kurang kotor jorok bau kumuh panas gerah pengap sempit sesak lama lambat lamban telat terlambat molor delay delayed " +
    "rusak hilang kecewa mengecewakan marah kesal kesel kasar jutek cuek judes galak sombong buruk jelek parah payah " +
    "ribet rumit sulit susah bingung membingungkan berantakan semrawut kacau berisik bising mahal licin bocor mati macet " +
    "error gagal kendala masalah komplain keluhan overbook overbooking overbooked tertinggal ketinggalan insiden salah " +
    "bentak membentak dibentak abai diabaikan lalai dibanting penyok sobek basi mengecewakan menyebalkan " +
    "curi dicuri kecurian pencurian dicopet ditipu penipuan batal dibatalkan membatalkan pembatalan tunda ditunda menunda " +
    "penundaan diundur tolak ditolak menolak penolakan telantar terlantar ditelantarkan diterlantarkan menelantarkan " +
    "cancel canceled cancellation postponed stranded ignored denied refused rejected stolen theft missing " +
    "raib lenyap digondol maling kemalingan copet dirampas dipersulit mempersulit persulit diperlambat memperlambat " +
    "dipingpong dioper dipaksa pungli hina menghina dihina penghinaan leceh melecehkan dilecehkan pelecehan caci dicaci " +
    "maki memaki dimaki remeh meremehkan diremehkan marahi memarahi dimarahi ketus sinis amburadul ngaret " +
    "insulted insulting insult harassed yelled shouted mediocre " +
    "dirty smelly slow late rude unfriendly bad poor terrible worst awful horrible disappointed disappointing " +
    "unprofessional lost damaged broken crowded confusing messy noisy uncomfortable problem problems issue issues " +
    "complaint complaints waited filthy unhelpful chaotic " +
    "repot merepotkan menyulitkan mengantuk ngantuk menjebak nyamuk berdesakan berdesak mengganggu terganggu ganggu " +
    "monoton kepanjangan kekencangan kapok lag ngelag sampah basah minim terbatas bertele nyolot pemarah",
);

/** Kata yang baik; bila disangkal ("tidak puas", "belum rapi", "not good") berarti keluhan. */
const BAIK = set(
  "baik bagus puas memuaskan ramah nyaman bersih rapi cepat tepat jelas sigap sopan profesional professional membantu " +
    "dibantu lancar sesuai lengkap memadai dingin berfungsi informatif responsif tanggap maksimal optimal layak aman enak " +
    "datang dijemput dilayani direspon direspons cukup helpful good friendly clean clear comfortable satisfied happy " +
    "fast working responsive informative nice great enough polite satisfactory help helped tersenyum senyum memuaskan " +
    "cair dikembalikan diganti diterima ditanggapi istimewa spesial berkesan special senang",
);

/** Kata pujian lain (tidak dibalik oleh penyangkal). */
const PUJIAN = set(
  "mantap mantab pertahankan dipertahankan lanjutkan oke ok okay excellent perfect best thanks thank terima kasih " +
    "impressive commendable welcome welcoming keep semangat konsisten sukses top recommended sempurna hebat smooth " +
    "smoothly amazing wonderful appreciate appreciated unbelievably fantastic superb wow love loved friendly punctuality " +
    "hospitality star bintang jempol keren sip joss terimakasih makasih thankyou thx terbaik luar biasa mengesankan kagum " +
    "cantik ganteng tampan sehat prima efficient professionally fine seduai complete goodjob menyenangkan excellence exelnt",
);

/** Kata permintaan atau usulan perbaikan. */
const SARAN = set(
  "tolong mohon sebaiknya perlu harus hendaknya alangkah disarankan sarankan usul usulan harap harapan diharapkan " +
    "berharap tambah tambahan penambahan ditambah ditambahkan memperbanyak perbanyak diperbanyak tambahin tambahkan " +
    "perbaiki diperbaiki perbaikan memperbaiki tingkatkan ditingkatkan peningkatan meningkatkan sediakan disediakan " +
    "dipercepat percepat diperjelas dilengkapi lengkapi dibuat dibuatkan dibuka dilakukan diubah dibenahi benahi " +
    "evaluasi kurangi jangan should could please add need needs needed improve improved improvement better suggest " +
    "suggestion recommend consider maybe enhance enhanced faster more wish hopefully request utamakan diutamakan murahin " +
    "murahkan jelaskan inovasi",
);
const SARAN_TINGKAT = set("tingkatkan ditingkatkan peningkatan meningkatkan");

const PENYANGKAL = set("tidak bukan tanpa belum jarang nir no not never without nothing none didnt dont doesnt isnt wasnt werent arent");

/** Kata yang boleh berada di antara penyangkal dan kata yang disangkal ("tidak pernah ada kendala"). */
const SELA = set(
  "ada pernah mengalami yang sama sekali ditemukan terlalu begitu terjadi merasa saya kami pun satupun satu lagi " +
    "sangat any a an the at all have had has experience experienced there was is are were be been too that really very " +
    "so get got feel felt it we i did",
);
const SELA_SARAN = set("perlu need needs harus to yang");

/** Sesudah kata ini, hal buruk belum tentu terjadi ("jangan lama", "agar tidak delay"): dihitung saran. */
const ANDAIAN = set("jangan agar supaya biar avoid hindari mengurangi kurangi reduce mencegah antisipasi minimalisir meminimalisir");
/** "jika ada kendala": hanya untuk kata benda kendala. */
const BILA = set("jika kalau apabila bila if");
const BENDA_KENDALA = set("kendala masalah delay problem problems issue issues komplain keluhan pembatalan penundaan cancel cancellation");

const SAMBUNG = set("atau or maupun dan and");

/** Kata sambung dan pengisi: tidak membawa isi masukan. */
const PENGISI = set(
  "sudah sangat sekali yang dan selalu tetap untuk ini itu terus lagi semoga saja sih dengan dari di ke pada oleh kami " +
    "saya anda kita nya sejauh saat kedepannya kedepan masih sementara dulu buat seluruh far semua ada for your you the " +
    "and of to is are was were a an in with all so much very really my me i it this that be been has have had by at as we " +
    "our they their banget aja kok ya deh dong nih lah kak min admin",
);
/** Pengisi tambahan untuk menilai teks panjang: nama layanan yang lazim muncul di kalimat pujian. */
const UMUM = set(
  "layanan service pelayanan petugas staf staff team tim joumpa airline maskapai penerbangan flight bandara airport " +
    "indonesia semakin makin menjadi berjalan membantu para dikenal senang bangga bersyukur lebih tidak perjalanan " +
    "penumpang pelanggan proses",
);

/**
 * Harapan atau pujian umum tanpa hal yang disebut ("sudah bagus, tingkatkan lagi", "semoga lebih baik", "semakin
 * sukses") bukan saran. Kata "perlu", "harus", "mohon", "tolong", atau aspek apa pun ("lebih cepat") membuatnya saran.
 */
const HARAPAN = set(
  "semoga harapan harap berharap mudahan semakin makin lebih baik bagus amanah beramanah didepan membaik meningkat semangat giat " +
    "maju jaya sukses lagi terus tetap selalu kualitas mutu kinerja performa prestasi kedepan kedepannya depan hari agar " +
    "supaya biar kalau amin aamiin mbak mbaknya mas masnya mba petugasnya pelayanannya maskapainya lion garuda citilink " +
    "batik air super scoot pelita melayani sepenuh hati terbang berkembang berjaya jadi menjadi moga hidup gapura jauh tinggi",
);
function harapanUmum(tokens: string[]): boolean {
  const boleh = (t: string) =>
    [PENGISI, UMUM, PUJIAN, HARAPAN].some((s) => inSet(s, t)) || (t === "bisa" && tokens.some((x) => x === "semoga" || x === "sudah"));
  // Menyebut aspeknya ("tingkatkan hospitality") adalah saran, walau katanya juga dipakai untuk memuji.
  return tokens.every((t) => !/^(hospitality|punctuality)/.test(t) && !PENYANGKAL.has(fold(t)) && boleh(t));
}

/** Kata basa-basi yang diabaikan saat memeriksa jawaban "tidak ada saran". */
const BASA = set(
  "untuk saat ini sementara sekarang si sih kok dulu lagi saja aja ya sama sekali dari saya kami tambahan khusus apapun apa " +
    "terima kasih thanks thank you for this time so far now the kayaknya kayanya sepertinya menurut pikir sebenarnya untul juga",
);
const NIHIL =
  /^(tidak( perlu)?( ada)?|belum( ada)?|not yet|not applicable|no need|no|nothing|none|tanpa|n ?\/? ?a|nil|skip|pass|noted)( (saran|masukan|komentar|koment\w*|comment\w*|suggestions?|opinion|feedback|kritik\w*|dan))*$/;

/** Jawaban kosong makna: "-", "tidak ada", "nothing", dst. */
const KOSONG =
  /^(|[-/ ]+|tidak|tidak ada|tidak ad|tidak perlu|tidak ada lagi|sudah tidak ada|belum|belum ada|masih belum ada( sih)?|(untuk )?(saat ini |sementara )?(ini )?(belum|tidak) ada( saran| masukan| komentar)?|(belum|tidak) ada (saran|masukan|komentar)( (untuk )?(saat ini|sementara)( ini)?)?|nothing|nothing else|no|none|no (comments?|suggestions?|feedback|input)( so far| for now)?|nil|nill|nihil|n a|na|n\/a|nope)$/;

/** Ungkapan pujian yang memuat kata permintaan atau penyangkal. */
const UNGKAPAN_BAIK: [RegExp, string][] = [
  // "Tidak ada" sebagai jawaban, lalu pujian tanpa tanda baca: "tidak ada sangat baik".
  [/^(tidak ada|belum ada|nothing)( sih)?(?= (sangat|sudah|cukup|saya (sangat |sudah )?puas|semua|semuanya|all|bagus|good|baik|great|((tolong|mohon) )?((tetap|terus|selalu) )?(di ?)?pertahankan\w*|the best|puas|aman|memuaskan)\b)/g, " "],
  [/^no(?= (all|everything)\b)/g, " "],
  // "Tambah jaya" = semoga makin jaya, bukan permintaan.
  [/\b(tambah|nambah) (?=(jaya|berjaya\w*|sukses|bagus|baik|keren|cantik|maju|rameh?|ramai|lebih (baik|bagus))\b)/g, "makin "],
  // Penyemangat dan pujian yang memakai kata "jangan", "tetap", atau "harus".
  [/\bjangan( pernah)? (cepat puas|lupa (ter)?senyum|putus asa|bosan|sampai berubah)\b/g, " bagus "],
  [/\b(tetap|terus|selalu) (jaga|menjaga|maximalkan|maksimalkan|mengutamakan|menjalankan|junjung( tinggi)?|menerapkan|lakukan|jadi|menjadi)\b/g, " bagus "],
  [/\b(tetap )?harus berjalan sesuai sop\b/g, " bagus "],
  [/\b(layanilah|melayani)( \w+)?( dengan)? sepenuh hati\b/g, " bagus "],
  [/\b(nomor satu|no 1|full services?|very likely|please keep it|sudah pas)\b/g, " bagus "],
  [/\b(1000|100|10)\/10\b/g, " bagus "],
  [/\b(sangat|sudah|cukup) teratur\b|\bsemua(nya)? normal\b/g, " bagus "],
  [/^be (a )?better( again)?$/g, " bagus "],
  [/\bsemoga( \w+){0,12} (begitu seterusnya|berperilaku s(e)?perti itu)\b/g, " bagus "],
  [/\bberharap semoga( \w+){0,6} tulus\b/g, " bagus "],
  [/\b(improve|tingkatkan) dan pertahankan\b(?!( \w+){0,2} (kebersihan|kecepatan|keramahan|ketepatan|kenyamanan|jumlah|fasilitas))/g, " bagus "],
  [/^tidak cukup pertahankan\b/g, " bagus "],
  [/\btidak (pakai|pake) lama\b/g, " bagus "],
  // Doa supaya maju dan antrean yang disebut tidak panjang adalah pujian.
  [/\b(selalu|tetap|terus|makin|semakin) (ber)?jaya\w*\b/g, " bagus "],
  [/(?<!\b(semoga|agar|supaya|biar)( \w+){0,3} )\b((antri\w*|antrean)( yang| nya)? tidak( terlalu| begitu)? (panjang|lama)|tidak( ada)? (antri\w*|antrean)( yang)? (panjang|lama))\b/g, " bagus "],
  // "Tidak ada saran", "saran saya tidak ada", "no comment" di tengah kalimat.
  [/\b(tidak|belum) (ada|perlu)( lagi)? (saran|masukan|kritik\w*|komentar)( (dan )?(saran|masukan|kritik\w*|komentar))*( tambahan)?\b(?!.*\b(selain|kecuali|hanya)\b)/g, " bagus "],
  [/\b(saran|masukan|kritik\w*|komentar)( dari)?( saya)? (tidak ada|belum ada|nihil)\b/g, " bagus "],
  [/\b(no|tanpa) (saran|masukan|kritik\w*|komentar|koment\w*|comment\w*|suggestions?|opinion)\b/g, " bagus "],
  [/\btidak (bisa|dapat) (ber)?(ucap|berkata|diungkapkan)\w*( kata)?\b/g, " bagus "],
  [/(?<!\b(semoga|agar|supaya|biar)( \w+){0,3} )\b(tidak|tanpa|no) (perlu |harus |pakai |pake )?(meng)?(antri|antre|antrian|antrean|ribet|delay)\b(?!( yang| terlalu| begitu| sampai)? (lama|panjang|jelas|pasti))/g, " bagus "],
  [/\btidak( ada)?( proses)?( yang)? (bertele|berbelit)\w*( tele)?\b/g, " bagus "],
  [/\b(small|short) (queue|line)\b/g, " bagus "],
  [/\bjauh lebih\b/g, " lebih "],
  [/\btempat sampah\b/g, " tong "],
  [/\b(more|better) than (expected|enough|i expected)\b/g, " bagus "],
  // "Pertahankan yang sudah baik, kalau bisa ditingkatkan" tanpa rincian tetap pujian.
  [/\bpertahankan( yang)?( sudah)?( baik| bagus)? kalau bisa (di ?)?tingkatkan( lagi)?$/g, " bagus "],
  [/\b((perlu|harus|tolong|mohon|harap|diharapkan|berharap|agar|supaya|semoga|wajib) )?(untuk )?((tetap|terus|selalu) )?(di ?)?pertahankan\w*\b/g, " bagus "],
  [/\bkeep (it )?up( the)?( good)?( work| job)?\b/g, " bagus "],
  [/\btidak (kalah|mengecewakan)\b/g, " bagus "],
  [/\bkurang lebih\b/g, " "],
  [/\bmohon maaf\b/g, " "],
  // Keluhan yang disebut sudah ditangani dengan baik bukan keluhan baru.
  [/\b(keluhan|komplain|kendala|masalah)(nya)?( (saya|kami|penumpang|pelanggan))?( (sudah|telah|langsung|selalu|juga|bisa|dapat))*( (cepat|sigap))? (di|ter)(tanggapi|tangani|respon|respons|selesaikan|bantu|atasi|layani)( dengan)?( (sangat|cukup))? (baik|cepat|sigap|tuntas|memuaskan)\b/g, " bagus "],
  [/\b(keluhan|komplain|kendala|masalah)(nya)?( (saya|kami))?( (sudah|telah|langsung|segera|cepat|sigap|selalu|juga|akhirnya))+ (di|ter)(tanggapi|tangani|respon|respons|selesaikan|bantu|atasi|layani)\b/g, " bagus "],
  [/\b(hilang|tertinggal|ketinggalan|raib)(nya)?( (saya|kami))?( (sudah|telah|berhasil|akhirnya|langsung|segera|cepat|bisa))* (ditemukan|diketemukan|dikembalikan|kembali)\b/g, " bagus "],
  [/\b(lost|missing)( \w+){0,2}? (was|were|has been|have been)( (quickly|already|finally))? (found|returned)\b/g, " bagus "],
  [/\b(pelayanan|layanan|petugas|staf|staff|sambutan|sikap|service|respon|respons)(nya)?( (yang|sama sekali|is|was))* (tidak|not)( (terasa|terkesan))? (dingin|cold)\b/g, " bagus "],
  [/\b(complaints?|issues?|problems?)( (was|were|is|got|has been|have been))? (handled|resolved|solved|addressed|responded to)( very)? (well|quickly|properly|promptly)\b/g, " bagus "],
  // "Tidak ada yang perlu diperbaiki" / "Nothing to improve" bukan tindak lanjut, kecuali diikuti pengecualian.
  [/\b(tidak|belum) (ada|perlu)( lagi)?( ada)?( hal| sesuatu)?( sih| si)?( yang)?( perlu| harus)?( untuk)?( di ?)?(perbaiki|diperbaiki|tingkatkan|ditingkatkan|tambah|ditambah|ubah|diubah|disarankan|disaran kan|saran kan|sarankan)\b(?!.*\b(selain|kecuali)\b)/g, " bagus "],
  [/\b(nothing( else)?( (that )?needs?)?( to)?( be)? (improved?|fix(ed)?)|no (need for )?improvements?( needed| required)?)\b(?!.*\b(except|apart|other than)\b)/g, " bagus "],
  [/\b(sudah )?tidak ada (yang )?(perlu )?(di)?(komentari|keluhkan)\b/g, " bagus "],
];

/** Keluhan yang berbentuk ungkapan. */
const UNGKAPAN_KELUHAN = [
  /\bbelum (di)?buka\b/,
  /\b(sering|suka|selalu) (di|ber)?(pindah|ganti|berubah)\w*/,
  /\bpindah[ -]pindah\b/,
  /\bgaji buta\b/,
  /\b(tidak|kurang) (terdengar|kedengaran|terlihat)\b/,
  // "jauh" hanya keluhan bila soal jarak di bandara ("semoga terbang makin jauh" bukan).
  /\b(gate\w*|jarak\w*|ruang \w+|toilet\w*)( (?!tidak\b)\w+){0,3}? jauh\b/,
  /\b(on my behalf|asked (for )?my (phone )?number)\b/,
  /\b(tidak|belum) (bisa|dapat)\b/,
  /\b(cannot|cant|could not|couldnt|unable)\b/,
  /\bjauh dari (kata )?(baik|bagus|memuaskan|sempurna|harapan)\b/,
  /\b(naik|pakai|pilih|ganti( ke)?) (maskapai|pesawat) (lain|yang lain|sebelah)\b/,
  /\btidak ada (petugas|staf|staff|informasi(?! tambahan)|info(?! tambahan)|penjelasan|bantuan|pemberitahuan|kejelasan|konfirmasi|air|kursi|tempat duduk)\b/,
  /\bno (information|staff|help|explanation|announcement|assistance|one helped)\b/,
  /\b(no one|nobody) (helped|helps|there|informed|available)\b/,
  /\b(ke)?tidak(nyaman|puas|ramah|jelas|sesuai|bersih|sopan|profesional|tepat)\w*/,
  /\b(makanan|makan|nasi|lauk|sup|hidangan|menu)(nya)?( (yang|sudah|agak|sangat|terasa|disajikan|datang|juga|masih))* dingin\b/,
  /\b(cold (food|meal)s?|(food|meal) (was |is |were )?(served )?cold)\b/,
  /\b(antri|antre|antrian|antrean)(nya)?( (yang|sangat|terlalu|cukup|agak|sudah|masih|sekali))* (panjang|lama|menumpuk|numpuk|mengular|parah)\b/,
  /\b(queue|line)s?( (is|was|were|are))?( (very|so|too))? long\b/,
  /\btanpa (ada )?(pemberitahuan|pengumuman|informasi|info|konfirmasi|penjelasan|kejelasan|kabar)\b/,
  /\b(tidak|belum) (ada )?(di)?(beritahu|beritahukan|infokan|kabari|umumkan|jelaskan)\b/,
  /\bwithout (any )?(prior )?(notice|notification|information|announcement|explanation)\b/,
  /\b(pelayanan|layanan|petugas|staf|staff|sambutan|sikap|service|respon|respons)(nya)?( (yang|sangat|agak|terasa|terkesan|sudah|is|was|very))* (dingin|cold)\b/,
  /\b((?<!luar )biasa (saja|aja|banget)|nothing special|so so)\b/,
  /\b(long (queue|line|wait)|too long|terlalu (dingin|ramai|padat|penuh|panjang|jauh|kecil|sedikit)|antri(an)? (panjang|menumpuk|numpuk)|desak-desakan)\b/,
];

const UNGKAPAN_SARAN = /\b((?<!\bsemoga( \w+){0,3} )(bisa|akan) lebih|(bisa|akan) lebih(?! (baik|bagus|maju|sukses)\b)|lebih (cepat|lengkap|banyak|jelas|sering|awal)|kalau bisa|saran saya|would be|lebih (ramah|rapi|rapih|bersih|senyum|sigap|teliti|disiplin|tanggap|responsif|nyaman|tertib|informatif)|senyum\w* di?tambah\w*|lebih (tepat|maksimal|dulu di ?cetak|bagus pakai)|(timbangan|handling|koordinasi|boarding pas\w*)( \w+){0,3} lebih|mungkin (ke depan\w*|kedepan\w*) ada|semoga( \w+){0,3} tidak( \w+){0,3} (delay|keterlambatan|terlambat|salah|hilang|rusak)|semoga( \w+){0,8} (tepat waktu|on ?time)|semoga (petugas|staf|staff)( \w+){0,3} (memperhatikan|meperhatikan|menjaga)( \w+)? (area|kebersihan)|semoga bagasi( \w+){0,2} di handle|(ci|cek ?in|check ?in|checkin) online( \w+){0,2} langsung|bisa( sedikit)? (di ?)?(ganti|perlambat|percepat|perjelas)\w*|(di ?)?(kasih|jadikan|jadi) \d+ ?kg|belum terbiasa|pontang panting|konsisten terhadap (ketentuan|aturan)|agar( \w+){0,4} dingin|koordinasi ke|tingkatkan( lagi)? ketepatan waktu)\b|^(buat (event|acara)|urutan masuk|harga tiket)\b/;

/** Harapan yang menyebut hal nyata: tetap masukan walau katanya kata harapan. */
const HARAPAN_NYATA = /\bsemoga( \w+){0,8} (tepat waktu|on ?time)\b|\bsemoga( \w+){0,3} tidak( \w+){0,3} (delay|keterlambatan|terlambat|salah|hilang|rusak)\b/;

/** Hal nyata yang bisa ditingkatkan. "Pelayanan", "kualitas", "lagi" belum menyebut apa-apa. */
const HAL_NYATA = /\b(kebersihan|kecepatan|keramahan|kenyamanan|ketepatan|kejelasan|kesigapan|keamanan|kerapian|ketertiban|disiplin|jumlah|fasilitas|toilet|counter|konter|loket|timbangan|bagasi|baggage|gate|boarding|antri\w*|antrean|check ?in|checkin|cek ?in|ruang|kursi|ac|wifi|makanan|minuman|informasi|info|komunikasi|pengumuman|jadwal|harga|tiket|lounge|parkir|petugas|staf|staff|respon\w*|koordinasi|signage|mushol+a|troli|charger|hospitality)\b/;

/** "Pelayanan baik, tingkatkan kebersihan toilet": pujian tidak menghapus permintaan yang menyebut halnya. */
function tingkatkanHal(tokens: string[], i: number): boolean {
  const memuji = /\b(bagus|baik|memuaskan|puas|mantap|excellent|good)\b/.test(tokens.join(" "));
  // Di klausa yang juga memuji, halnya harus disebut sesudah "tingkatkan".
  return HAL_NYATA.test((memuji ? tokens.slice(i + 1) : tokens).join(" "));
}

/* ---------- topik ---------- */

const TOPIK: RegExp[] = [
  /\b(petugas|staf|staff|personel|personil|penjemput\w*|jemput\w*|pickup|pick up|porter|buddy|buggy|seragam|manning|pendamping\w*|driver|sopir|shift|shif|dedicated|ramah|sopan|sikap|attitude|welcom\w+|drop zone|paging)\b/,
  /\b(respon\w*|respons\w*|balas\w*|chat|komunikasi|update|informasi|info|notifikasi|jadwal|kecepatan|telepon|telfon|whatsapp|wa|hotline|real time|realtime|kabar|menghubungi|hubungi|sosialisasi|rincian|breakdown|steps?|communicat\w+|schedule)\b/,
  /\b(reservasi|booking|pesan\w*|pemesanan|konfirmasi|confirm\w*|website|aplikasi|app|form|formulir|h-1|24 jam|kuota|ketersediaan|availab\w+|jms|email)\b/,
  /\b(fast ?track|fasttrack|fastrack|imigrasi|immigration|antri\w*|antrean|queue|bea cukai|customs|x-?ray|security|screening|boarding|check-?in|counter|bagasi|baggage|gate|conveyor)\b/,
  /\b(invoice|tagihan|penagihan|laporan|report|administrasi|admin|sistem|system|integrasi|integrated|kontrak|sla|dokumen\w*|data|handling report|pic)\b/,
  /\b(harga|tarif|biaya|paket|diskon|price|pricing|cost|fee|murah)\b/,
  /\b(cabang|kota lain|bandara lain|perluas\w*|layanan baru|promosi|promo|iklan|marketing|jangkau\w*|coverage|diperluas|expand\w*|pendekatan|airlines?|maskapai)\b/,
  /\b(lounge|ruang tunggu|fasilitas|makanan|minuman|kursi|toilet|wifi|ac|mobil|kendaraan|limousine|limo|car|vehicle|transport\w*|signage|parkir|mushol+a|musala|charger|charging|colokan|stopkontak|merokok|smoking|troli|trolley|lift|eskalator|air)\b/,
];

/* ---------- pembacaan ---------- */

/** Bentuk dasar yang mungkin: "kendalanya" → kendala, "keterlambatan" → terlambat, "kepanasan" → panas. */
function forms(t: string): string[] {
  const out = [t];
  const noTail = t.replace(/(nya|ny|lah|kah|pun)$/, "");
  if (noTail !== t && noTail.length >= 3) out.push(noTail);
  for (const base of [...out]) {
    for (const cut of [base.replace(/^ke(.{3,})an$/, "$1"), base.replace(/^ter(.{3,})$/, "$1"), base.replace(/^(.{3,})an$/, "$1")]) {
      if (cut !== base) out.push(cut);
    }
  }
  return out;
}

const inSet = (s: Set<string>, t: string) => forms(t).some((f) => s.has(fold(f)));

function clauses(raw: string): string[][] {
  return raw
    .toLowerCase()
    .split(/[.!?;,\n\r()]+|\b(?:tapi|tetapi|namun|cuma|hanya saja|but|however)\b/)
    .map((part) => {
      let n = baku(normText(part).replace(/([a-z])\1{2,}/g, "$1"));
      for (const [re, to] of UNGKAPAN_BAIK) n = n.replace(re, to);
      return words(n);
    })
    .filter((c) => c.length);
}

/** Cari salah satu penanda di depan posisi i, melompati kata sela. */
function before(tokens: string[], i: number, target: Set<string>, extra?: Set<string>): boolean {
  for (let j = i - 1, step = 0; j >= 0 && step < 5; j--, step++) {
    if (inSet(target, tokens[j])) return true;
    if (!SELA.has(fold(tokens[j])) && !extra?.has(fold(tokens[j]))) return false;
  }
  return false;
}

/** "tidak ada barang yang hilang", "no bag was lost": yang disangkal adalah kejadiannya, walau diselingi nama benda. */
function tidakAda(tokens: string[], i: number): boolean {
  return /\b(tidak( pernah)? ada|tanpa ada|no)( (?!tapi\b)\w+){1,3} (yang|was|were|is|are)( (saya|kami|pernah|sampai|been))*$/.test(tokens.slice(0, i).join(" "));
}

/**
 * "tidak ada antrean panjang", "tidak pernah antri lama", "no long queue": ungkapannya disangkal.
 * Untuk "tanpa …" boleh diselingi nama benda: "tidak ada perubahan gate tanpa pemberitahuan".
 */
function ungkapanDisangkal(tokens: string[], at: number, ungkapan: string): boolean {
  if (before(tokens, at, PENYANGKAL, SELA_SARAN)) return true;
  return /^(tanpa|without)\b/.test(ungkapan) && /\b(tidak( pernah)? ada|no)( \w+){1,3}$/.test(tokens.slice(0, at).join(" "));
}

function readClause(tokens: string[], allowTingkat: boolean): { complaint: boolean; suggestion: boolean; praise: boolean } {
  const text = tokens.join(" ");
  let complaint = false;
  let suggestion = UNGKAPAN_SARAN.test(text);
  let praise = false;
  let negatedAt = -9;
  const disangkal = new Set<number>(); // posisi kata di dalam ungkapan keluhan yang disangkal
  for (const re of UNGKAPAN_KELUHAN) {
    for (const m of text.matchAll(new RegExp(re.source, "g"))) {
      const at = words(text.slice(0, m.index)).length;
      if (tokens.slice(Math.max(0, at - 3), at).some((t) => ANDAIAN.has(fold(t)))) suggestion = true;
      else if (ungkapanDisangkal(tokens, at, m[0])) {
        praise = true;
        words(m[0]).forEach((_, k) => disangkal.add(at + k));
      } else complaint = true;
    }
  }

  if (!complaint && !HARAPAN_NYATA.test(text) && harapanUmum(tokens)) return { complaint, suggestion: false, praise: true };

  tokens.forEach((t, i) => {
    const andai = tokens.slice(Math.max(0, i - 3), i).some((x) => ANDAIAN.has(fold(x)));
    if (inSet(BURUK, t)) {
      const after = tokens.slice(i + 1).join(" ").replace(/\bsama sekali\b/, "").trim();
      const negated =
        disangkal.has(i) ||
        before(tokens, i, PENYANGKAL) ||
        tidakAda(tokens, i) ||
        /^(itu |nya )?(tidak ada|nihil|tidak)$/.test(after) ||
        (i >= 2 && negatedAt === i - 2 && SAMBUNG.has(fold(tokens[i - 1])));
      if (andai || (inSet(BENDA_KENDALA, t) && before(tokens, i, BILA))) suggestion = true;
      else if (negated) {
        praise = true;
        negatedAt = i;
      } else complaint = true;
    } else if (inSet(BAIK, t)) {
      if (before(tokens, i, PENYANGKAL)) {
        if (andai) suggestion = true;
        else complaint = true;
        // "Kecepatan", "kerapian", "kejelasan" menyebut aspek, belum memuji.
      } else if (!/^ke\w+an(nya)?$/.test(t)) praise = true;
    } else if (inSet(PUJIAN, t)) praise = true;

    if (inSet(SARAN, t) && !before(tokens, i, PENYANGKAL, SELA_SARAN) && (allowTingkat || !inSet(SARAN_TINGKAT, t) || tingkatkanHal(tokens, i))) suggestion = true;
  });

  return { complaint, suggestion, praise };
}

/** "Kecepatan check in": hanya menyebut aspek mutu, tanpa pujian, berarti aspek itu yang dikeluhkan. */
const ASPEK = /^(kecepatan|kebersihan|keramahan|kenyamanan|ketepatan|kejelasan|kesigapan)(nya)?$/;
function aspekSaja(tokens: string[]): boolean {
  if (!tokens.length || tokens.length > 5 || !ASPEK.test(tokens[0])) return false;
  return !tokens.some((t) => !ASPEK.test(t) && [BAIK, PUJIAN, SARAN, PENYANGKAL].some((s) => inSet(s, t)));
}

/** Kode penerbangan, angka, atau nilai ("UA123", "GA 123", "10/10"): bukan masukan. */
const KODE = /^\s*([a-z]{2}[ -]?\d{2,4}[a-z]?|\d+([.,]\d+)?(\s*\/\s*\d+)?)\s*[.!]*\s*$/i;
/** Satu kata tak dikenal (mis. nama orang) bukan masukan, kecuali berimbuhan seperti kata kerja atau kata keadaan. */
const IMBUHAN = /^(di|me|ter|ke|ber|pe)/;

export type TextKind = "kosong" | "apresiasi" | "masukan";
export interface TextAnalysis {
  kind: TextKind;
  complaint: boolean;
}

/** Jawaban yang bukan jawaban: "entahlah", "belum ada ide", "lapar, ga bisa mikir". */
const BUKAN_JAWABAN =
  /^((h?m+ )?entah(lah)?|belum (ada ide|tahu|pernah menggunakan)|no have additional|iya sangat perlu|((tidak|belum) ada ?)+( juga)?|untuk saat saya check ?in tidak ada|.*\bdont have an opinion\b.*|.*\b(tanya saran yang lain|lapar)\b.*\btidak bisa (mikir|berpikir))$/;

/** Teks memuji keadaan sekarang; "tingkatkan" sesudahnya hanya penyemangat. "Lebih baik" belum memuji. */
const SUDAH_BAIK = /pertahankan|(?<!\b(lebih|makin|semakin|tambah|menjadi|jadi) )\b(bagus|baik|memuaskan|puas|mantap|excellent|good)\b/;

export function analyzeText(raw: string | undefined): TextAnalysis {
  const whole = baku(normText(raw ?? "").replace(/([a-z])\1{2,}/g, "$1"));
  const inti = words(whole).filter((w) => !BASA.has(fold(w)));
  if (KOSONG.test(whole) || BUKAN_JAWABAN.test(whole) || (inti.length > 0 && NIHIL.test(inti.join(" "))) || KODE.test(raw ?? "")) return { kind: "kosong", complaint: false };

  const parts = clauses(raw ?? "");
  if (aspekSaja(parts.flat())) return { kind: "masukan", complaint: true };
  // Yang sesudah "agar/supaya" adalah harapan ("agar penumpang puas"), bukan pujian.
  const allowTingkat = !SUDAH_BAIK.test(whole.replace(/\b(agar|supaya|biar)\b.*/, ""));
  const read = parts.map((c) => readClause(c, allowTingkat));
  const complaint = read.some((r) => r.complaint);
  if (complaint || read.some((r) => r.suggestion)) return { kind: "masukan", complaint };

  const all = parts.flat();
  const praised = read.some((r) => r.praise);
  // Teks panjang tanpa kata kunci tidak boleh langsung dianggap apresiasi.
  if (all.length > 14 && !(praised && /pertahankan/.test(whole))) {
    const isi = all.filter((t) => ![PENGISI, UMUM, BAIK, PUJIAN].some((s) => inSet(s, t)));
    if (!praised || isi.length >= 8) return { kind: "masukan", complaint: false };
  } else if (all.length <= 14 && !praised) {
    const text = all.join(" ");
    if (TOPIK.some((re) => re.test(text))) return { kind: "masukan", complaint: false };
    // Bila ragu (jawaban berisi tanpa pujian), di kolom mana pun dianggap perlu dilihat, bukan apresiasi.
    const isi = all.filter((t) => !PENGISI.has(fold(t)) && !/\d/.test(t));
    if (isi.length > 1 || (isi.length === 1 && IMBUHAN.test(isi[0]))) return { kind: "masukan", complaint: false };
  }
  return { kind: "apresiasi", complaint: false };
}

/* ---------- kolom "paling berkesan" ---------- */

/** Di kolom pujian hanya keluhan yang terang yang dihitung: "Lost and found" atau "Keramahan" di sana adalah pujian. */
const KERAS = set("kurang jutek judes kasar galak cuek sombong lambat lamban buruk jelek kecewa mengecewakan kotor bau jorok nyolot pemarah rude slow dirty");
const DITOLONG = /\b(bantu|membantu|dibantu|help|helped|helpful|kurang tahu)\b/;

export function keluhanDiBest(raw: string | undefined): boolean {
  if (DITOLONG.test(baku(normText(raw ?? "")))) return false;
  return clauses(raw ?? "").some((c) =>
    c.some((t, i) =>
      inSet(KERAS, t) ? !before(c, i, PENYANGKAL) && !tidakAda(c, i) : inSet(BAIK, t) && before(c, i, PENYANGKAL) && c[i - 1] === "tidak",
    ),
  );
}

/* ---------- layak email ---------- */

/** CSI di bawah angka ini layak diemail walau tanpa tulisan. */
export const CSI_EMAIL_MAKS = 3;

export interface MasukanEmail {
  improve?: string;
  suggestion?: string;
  best?: string;
  /** Rata-rata skor jawaban (1–5), atau null bila tak ada skor. */
  csi: number | null;
}

/**
 * Aturan yang disetujui pemilik: (a) ada keluhan, kritik, atau saran tertulis → ya, berapa pun CSI; (b) tanpa tulisan
 * dan CSI < 3,00 → ya; (c) CSI 3,00–4,49 tanpa tulisan → tidak; (d) hanya pujian → tidak pernah, berapa pun CSI.
 * Hanya keputusan; tidak mengirim apa pun.
 */
/**
 * Tulisan itu pujian (bukan sekadar kosong atau asal ketik). Di kolom "paling berkesan", menyebut layanan juga pujian.
 */
function pujian(raw: string | undefined, kolomBerkesan = false): boolean {
  if (/👍|👌|❤|♥|🥰|😍/u.test(raw ?? "")) return true;
  if (analyzeText(raw).kind === "kosong") return false;
  const tokens = clauses(raw ?? "").flat();
  if (tokens.some((t) => [BAIK, PUJIAN, HARAPAN].some((s) => inSet(s, t)))) return true;
  const text = tokens.join(" ");
  return kolomBerkesan && (tokens.some((t) => ASPEK.test(t)) || TOPIK.some((re) => re.test(text)));
}

export function layakEmail(i: MasukanEmail): { layak: boolean; alasan: "ada keluhan atau saran" | "CSI di bawah 3,00" | "tidak memenuhi" } {
  const tertulis = [i.improve, i.suggestion].some((t) => analyzeText(t).kind === "masukan") || keluhanDiBest(i.best);
  if (tertulis) return { layak: true, alasan: "ada keluhan atau saran" };
  if (pujian(i.improve) || pujian(i.suggestion) || pujian(i.best, true)) return { layak: false, alasan: "tidak memenuhi" };
  // Dibulatkan dua angka, sama seperti CSI yang ditampilkan.
  if (i.csi !== null && Math.round((i.csi + Number.EPSILON) * 100) / 100 < CSI_EMAIL_MAKS) return { layak: true, alasan: "CSI di bawah 3,00" };
  return { layak: false, alasan: "tidak memenuhi" };
}

/* ---------- kategori ---------- */

export interface MasukanKategori {
  /** Skor rekomendasi 0–10, atau null bila kosong. */
  nps: number | null;
  /** Menjawab "Ya, pernah mengalami kendala" (hanya formulir JOUMPA). */
  issueYes?: boolean;
  improve?: string;
  suggestion?: string;
  /** Jawaban "paling berkesan"; hanya keluhan terang di dalamnya yang dihitung. */
  best?: string;
  /** Jumlah butir bernilai 3 atau kurang. */
  lowCount: number;
}

export interface HasilKategori {
  /** null = Apresiasi (tidak masuk tindak lanjut). */
  kategori: Kategori | null;
  prioritas: Prioritas | null;
  tenggatHari: number | null;
  keluhan: boolean;
  adaMasukan: boolean;
  alasan: string[];
}

export function tentukanKategori(i: MasukanKategori): HasilKategori {
  const a = analyzeText(i.improve);
  const b = analyzeText(i.suggestion);
  const c = keluhanDiBest(i.best);
  const keluhan = a.complaint || b.complaint || c;
  const adaMasukan = a.kind === "masukan" || b.kind === "masukan" || c;
  const detraktor = i.nps !== null && i.nps <= REKOMENDASI_RENDAH_MAKS;

  const alasan: string[] = [];
  if (i.issueYes) alasan.push("mengalami kendala");
  if (keluhan) alasan.push("keluhan di teks");
  if (detraktor) alasan.push(`skor rekomendasi ${i.nps}`);
  if (i.lowCount > 0) alasan.push(`${i.lowCount} butir ≤ ${SKOR_RENDAH_MAKS}`);
  if (adaMasukan) alasan.push("ada kritik atau saran");

  const kategori: Kategori | null =
    i.issueYes || keluhan ? "Keluhan & Kendala" : i.lowCount > 0 || detraktor ? "Skor Rendah ≤3" : adaMasukan ? "Saran Perbaikan" : null;
  const prioritas = kategori ? PRIORITAS_KATEGORI[kategori] : null;
  return { kategori, prioritas, tenggatHari: prioritas ? HARI_PRIORITAS[prioritas] : null, keluhan, adaMasukan, alasan };
}
