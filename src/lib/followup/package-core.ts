/**
 * Paket laporan cabang: sekumpulan item tindak lanjut untuk satu cabang dan satu rentang tanggal survei, berisi satu
 * kategori atau gabungan (Semua kategori / Kolektif).
 * Satu paket memuat case B2C dan B2B sekaligus; dokumen dan tampilan memisahkannya menjadi daftar B2C dan daftar B2B.
 * Berkas ini murni (tanpa jaringan, tanpa impor server) sehingga aman dipakai browser dan server.
 */
import { ALL_CATEGORIES, CLOSED_STATUSES, STATUSES, TARGET_DAYS, type FollowupItem, type Priority, type Status } from "./types";

export const PKG_PREFIX = "PKT-";
export const PKG_PATTERN = /^PKT-[A-Z0-9]{6}$/;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // tanpa O/0/I/1 supaya mudah dibaca dari PDF

/** Kode paket dari byte acak (disuntik agar bisa diuji). */
export function codeFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return PKG_PREFIX + s;
}

/** Judul kategori paket yang dibuat tanpa memilih kategori: satu paket per cabang, tidak dipecah. */
export const ALL_CATEGORY = "Semua kategori";
/** Judul kategori bila case yang dicentang berasal dari lebih dari satu kategori. */
export const COLLECTIVE_CATEGORY = "Kolektif";

export interface PackageRecord {
  code: string;
  station: string;
  category: string;
  from: string; // YYYY-MM-DD, tanggal survei paling awal
  to: string; // YYYY-MM-DD, tanggal survei paling akhir
  createdAt: string; // ISO
  createdBy: string;
  ids: string[];
  deletedAt: string;
}

export interface UploadRecord {
  id: string;
  code: string;
  at: string; // ISO
  by: string;
  mode: string;
  summary: string;
  changed: number;
  undoneAt: string;
  /** Versi "Terakhir Diubah" yang ditulis unggahan ini ke setiap baris. */
  version: string;
  undo: { id: string; before: { status: string; pic: string; action: string; done: string } }[];
}

/** Ringkasan paket untuk tampilan: tanpa daftar ID mentah, dengan satu tanda per case untuk strip kemajuan. */
export interface PackageSummary {
  code: string;
  station: string;
  category: string;
  from: string;
  to: string;
  createdAt: string;
  createdBy: string;
  total: number;
  /** Satu karakter per case: p pemantauan, r proses, s selesai, t tidak perlu, x hilang dari tracker. */
  marks: string;
  closed: number;
  /** Case terbuka yang melewati batas tindak lanjut paket (tanggal kirim + 3/14/30 hari menurut prioritas). */
  overdue: number;
  high: number;
  lastUploadAt: string;
  lastUploadId: string;
  /** Unggahan terakhir yang masih bisa dibatalkan. */
  undoable: boolean;
  ids: string[];
}

/** Pisahkan item menjadi daftar per segmen (B2C dahulu), mempertahankan urutan masuk. */
export function bySegment(items: FollowupItem[]): { segment: "b2c" | "b2b"; items: FollowupItem[] }[] {
  return (["b2c", "b2b"] as const).map((segment) => ({ segment, items: items.filter((i) => i.segment === segment) })).filter((g) => g.items.length > 0);
}

export const isClosedStatus = (s: string): boolean => (CLOSED_STATUSES as readonly string[]).includes(s);

const MARK: Record<string, string> = { "Dalam pemantauan": "p", "Dalam proses": "r", Selesai: "s", "Tidak perlu tindak lanjut": "t" };
export const MARK_STATUS: Record<string, Status> = { p: "Dalam pemantauan", r: "Dalam proses", s: "Selesai", t: "Tidak perlu tindak lanjut" };

const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const wibDate = (iso: string): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(iso));

/** Batas tindak lanjut untuk cabang: tanggal kirim paket + 3 (Tinggi), 14 (Sedang), atau 30 hari (Rendah). Tidak menyentuh Target Selesai di sheet. */
export function packageDue(item: Pick<FollowupItem, "priority">, createdAt: string): string {
  const days = TARGET_DAYS[item.priority as Priority] ?? TARGET_DAYS.Sedang;
  return addDays(wibDate(createdAt), days);
}

/** Item yang masuk satu paket: bandara dan kategori sama, tanggal survei dalam rentang, dan belum selesai. */
export function selectItems(items: FollowupItem[], q: { station: string; category: string; from: string; to: string; klasses?: string[] }): FollowupItem[] {
  return items.filter(
    (i) =>
      i.station === q.station &&
      (q.category === ALL_CATEGORY || i.category === q.category) &&
      i.date >= q.from &&
      i.date <= q.to &&
      !isClosedStatus(i.status) &&
      (!q.klasses?.length || q.klasses.includes(i.klass)),
  );
}

/** Calon paket pada rentang tanggal (bandara, atau bandara x kategori bila kategori tertentu dipilih); dasar tabel "Buat paket". */
export interface GroupCount {
  station: string;
  category: string;
  count: number;
  high: number;
}
/** stations wajib dipilih oleh pemanggil; klasses kosong = semua. categories kosong atau lengkap = satu paket per cabang. */
export function groupOpen(items: FollowupItem[], q: { stations: string[]; categories: string[]; from: string; to: string; klasses?: string[] }): GroupCount[] {
  const map = new Map<string, GroupCount>();
  const whole = !q.categories.length || ALL_CATEGORIES.every((c) => q.categories.includes(c));
  for (const i of items) {
    if (isClosedStatus(i.status) || i.date < q.from || i.date > q.to) continue;
    if (q.stations.length && !q.stations.includes(i.station)) continue;
    if (!whole && !q.categories.includes(i.category)) continue;
    if (q.klasses?.length && !q.klasses.includes(i.klass)) continue;
    const category = whole ? ALL_CATEGORY : i.category;
    const key = `${i.station}\u0000${category}`;
    const g = map.get(key) ?? { station: i.station, category, count: 0, high: 0 };
    g.count++;
    if (i.priority === "Tinggi") g.high++;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => a.station.localeCompare(b.station) || a.category.localeCompare(b.category));
}

export function summarize(pkg: PackageRecord, items: Map<string, FollowupItem>, uploads: UploadRecord[], today: string): PackageSummary {
  let marks = "";
  let closed = 0;
  let overdue = 0;
  let high = 0;
  for (const id of pkg.ids) {
    const it = items.get(id);
    if (!it) {
      marks += "x";
      continue;
    }
    marks += MARK[it.status] ?? "p";
    if (isClosedStatus(it.status)) closed++;
    else if (packageDue(it, pkg.createdAt) < today) overdue++;
    if (it.priority === "Tinggi") high++;
  }
  const mine = uploads.filter((u) => u.code === pkg.code).sort((a, b) => a.at.localeCompare(b.at));
  const last = mine[mine.length - 1];
  const lastLive = [...mine].reverse().find((u) => !u.undoneAt);
  return {
    code: pkg.code,
    station: pkg.station,
    category: pkg.category,
    from: pkg.from,
    to: pkg.to,
    createdAt: pkg.createdAt,
    createdBy: pkg.createdBy,
    total: pkg.ids.length,
    marks,
    closed,
    overdue,
    high,
    lastUploadAt: last?.at ?? "",
    lastUploadId: lastLive?.id ?? "",
    undoable: Boolean(lastLive && lastLive.undo.length),
    ids: pkg.ids,
  };
}

/* ---------- membaca status dari balasan cabang ---------- */

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Terjemahkan kata bebas dari cabang ke empat status tracker.
 * null = tidak dikenali; "" = kosong (baris tidak diubah).
 */
export function normalizeStatus(raw: string): Status | null | "" {
  const t = norm(raw);
  if (!t) return "";
  if ((STATUSES as readonly string[]).map(norm).includes(t)) return STATUSES.find((s) => norm(s) === t)!;
  if (/\b(tidak perlu|ga perlu|gak perlu|tidak diperlukan|not required|no action|n a|na|tidak relevan|invalid)\b/.test(t)) return "Tidak perlu tindak lanjut";
  if (/\b(belum selesai|not done|not yet|belum)\b/.test(t) && !/\bproses\b/.test(t)) return "Dalam pemantauan";
  if (/\b(selesai|done|closed?|tuntas|beres|completed?|finish(ed)?|resolved|sudah)\b/.test(t)) return "Selesai";
  if (/\b(proses|progress|ongoing|on going|berjalan|dikerjakan|ditangani|sedang|wip|in progress)\b/.test(t)) return "Dalam proses";
  if (/\b(pemantauan|monitor\w*|open|baru|menunggu)\b/.test(t)) return "Dalam pemantauan";
  return null;
}

/** Tanggal dari sel balasan: serial Excel, Date, "2026-12-10", "10/12/2026", atau "10 Des 2026". */
export function parseReplyDate(v: unknown): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && v > 30_000 && v < 80_000) return new Date((Math.round(v) - 25569) * 86_400_000).toISOString().slice(0, 10);
  const t = String(v ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const dmy = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  const months: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", mei: "05", may: "05", jun: "06", jul: "07", agu: "08", ags: "08", aug: "08", sep: "09", okt: "10", oct: "10", nov: "11", des: "12", dec: "12" };
  const named = t.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (named && months[named[2].toLowerCase()]) return `${named[3]}-${months[named[2].toLowerCase()]}-${named[1].padStart(2, "0")}`;
  return "";
}

/* ---------- rencana perubahan dari balasan ---------- */

export interface ReplyRow {
  id: string;
  status: string; // teks mentah dari cabang
  action: string;
  done: string; // sudah dinormalkan YYYY-MM-DD atau ""
  pic: string;
}

export interface PlannedChange {
  id: string;
  from: { status: string; action: string; pic: string; done: string };
  to: { status: Status; action: string; pic: string; done: string };
}

export interface ReplyPlan {
  changes: PlannedChange[];
  /** Baris ada di balasan tetapi tidak membawa isian apa pun. */
  blank: number;
  /** Isian sama dengan yang sudah tercatat. */
  same: number;
  /** ID di balasan yang bukan bagian paket ini. */
  outside: string[];
  /** Status yang tidak bisa diterjemahkan; baris tidak diubah. */
  unrecognized: { id: string; text: string }[];
  /** ID paket yang tidak muncul di balasan (tidak diubah). */
  missing: number;
  counts: Record<Status, number>;
  /** ID yang membawa isian (berubah atau sama dengan yang tercatat); dasar pelampiran evidence. */
  touched: string[];
}

const ACTION_MAX = 2000;
const PIC_MAX = 80;
const clip = (s: string, n: number) => s.replace(/\r\n?/g, "\n").trim().slice(0, n);

/**
 * Susun rencana perubahan. Aturan:
 * - baris tanpa isian apa pun tidak diubah;
 * - status kosong tetapi ada tindakan: Dalam pemantauan menjadi Dalam proses, status lain dibiarkan;
 * - status tidak dikenali: baris dilewati dan dilaporkan;
 * - ID di luar paket tidak pernah disentuh.
 */
export function planReply(pkg: Pick<PackageRecord, "ids">, items: Map<string, FollowupItem>, rows: ReplyRow[]): ReplyPlan {
  const inPkg = new Set(pkg.ids);
  const plan: ReplyPlan = {
    changes: [],
    blank: 0,
    same: 0,
    outside: [],
    unrecognized: [],
    missing: 0,
    touched: [],
    counts: { "Dalam pemantauan": 0, "Dalam proses": 0, Selesai: 0, "Tidak perlu tindak lanjut": 0 },
  };
  const seen = new Set<string>();
  // ID dobel dalam satu balasan: baris terakhir yang menang.
  const last = new Map<string, ReplyRow>();
  for (const r of rows) last.set(r.id, r);

  for (const r of last.values()) {
    if (!inPkg.has(r.id)) {
      plan.outside.push(r.id);
      continue;
    }
    seen.add(r.id);
    const cur = items.get(r.id);
    if (!cur) continue;
    const action = clip(r.action, ACTION_MAX);
    const pic = clip(r.pic, PIC_MAX);
    const parsed = normalizeStatus(r.status);
    if (parsed === null) {
      plan.unrecognized.push({ id: r.id, text: r.status.slice(0, 60) });
      continue;
    }
    if (parsed === "" && !action && !pic && !r.done) {
      plan.blank++;
      continue;
    }
    let status: Status = cur.status;
    if (parsed) status = parsed;
    else if (action && cur.status === "Dalam pemantauan") status = "Dalam proses";

    const closed = isClosedStatus(status);
    let done = cur.done;
    if (r.done && closed) done = r.done;
    else if (status !== cur.status) done = closed ? cur.done || r.done || "" : "";
    const to = { status, action: action || cur.action, pic: pic || cur.pic, done };
    const same = to.status === cur.status && to.action === cur.action && to.pic === cur.pic && to.done === cur.done;
    plan.touched.push(r.id);
    if (same) {
      plan.same++;
      continue;
    }
    plan.changes.push({ id: r.id, from: { status: cur.status, action: cur.action, pic: cur.pic, done: cur.done }, to });
    plan.counts[status]++;
  }
  plan.missing = pkg.ids.filter((id) => !seen.has(id)).length;
  return plan;
}

/** Satu status dan satu catatan untuk seluruh paket (atau sebagian ID yang dicentang). */
export function rowsForAll(ids: string[], status: string, action: string, pic: string): ReplyRow[] {
  return ids.map((id) => ({ id, status, action, pic, done: "" }));
}

/** Cari pola ID case di teks bebas (mis. pesan WhatsApp) dan baca status per baris bila ada. */
export function rowsFromText(text: string, idPattern = /\bB2[CB]-\d{1,6}\b/g): ReplyRow[] {
  const rows: ReplyRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const ids = [...line.matchAll(idPattern)].map((m) => m[0]);
    if (!ids.length) continue;
    // Sisa baris setelah ID dibuang dibaca sebagai status/tindakan: kata status dikenali, sisanya jadi tindakan.
    const rest = line.replace(idPattern, " ").replace(/[,;:|\-–—]+/g, " ").replace(/\s+/g, " ").trim();
    const status = normalizeStatus(rest) ? rest : "";
    for (const id of ids) rows.push({ id, status, action: status ? "" : rest, done: "", pic: "" });
  }
  return rows;
}
