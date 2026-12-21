/**
 * Salinan data survei (tab Tally B2C dan B2B) di Supabase, sisi BACA.
 *
 * Dashboard membaca baris mentah dari sini lalu menjalankan parseSegment yang sama seperti saat membaca Google Sheet,
 * jadi perhitungan tidak berubah. Cepat dan hemat egress: tiap instance menyimpan salinan di memori; pembacaan hanya
 * bertanya "ada revisi baru sejak rev N?" (jawaban beberapa byte bila tidak ada) dan menerima hanya baris yang berubah.
 *
 * Sheet tetap tempat form menulis; penyalinannya ada di survey-sync.ts. Bila Supabase belum berisi tab ini atau gagal
 * dibaca, pemanggil kembali membaca Google Sheet seperti sebelumnya.
 */
import { rpc, supabaseConfigured } from "./followup/supabase-transport";

export const surveyDbEnabled = (): boolean => supabaseConfigured() && process.env.SURVEY_BACKEND?.trim().toLowerCase() !== "google";

type Row = string[];
type ReadResult = { rev: number; last?: number; synced?: number; rows?: [number, Row][]; delta?: [number, Row][] };

interface Copy {
  rev: number;
  last: number;
  synced: number;
  rows: Map<number, Row>;
  /** Larik siap pakai (baris 1 = judul), dibangun ulang hanya saat rev berubah. */
  built: Row[] | null;
  checkedAt: number;
}

const CHECK_EVERY_MS = 15_000;
const copies = new Map<string, Copy>();
const inflight = new Map<string, Promise<Result | null>>();

export interface Result {
  /** Baris 1 = judul kolom, seterusnya baris data (baris kosong di tengah tetap ada sebagai larik kosong). */
  rows: Row[];
  rev: number;
  /** Waktu (ms) sinkron terakhir yang sukses dari Sheet; 0 bila belum diketahui. */
  syncedAt: number;
}

function build(copy: Copy): Row[] {
  if (copy.built) return copy.built;
  const out: Row[] = [];
  for (let no = 1; no <= copy.last; no++) out.push(copy.rows.get(no) ?? []);
  copy.built = out;
  return out;
}

async function load(tab: string): Promise<Result | null> {
  const have = copies.get(tab);
  const res = await rpc<ReadResult>("sv_read", { p_tab: tab, p_since: have ? have.rev : null });
  if (!res || !res.rev) return null;
  let copy = have;
  if (copy && res.rev === copy.rev && !res.delta && !res.rows) {
    copy.synced = res.synced ?? copy.synced;
  } else if (copy && res.delta) {
    for (const [no, cells] of res.delta) {
      if (cells.length) copy.rows.set(no, cells);
      else copy.rows.delete(no);
    }
    copy.rev = res.rev;
    copy.last = res.last ?? copy.last;
    copy.synced = res.synced ?? copy.synced;
    // Baris di bawah batas terakhir sudah dibuang di server.
    for (const no of [...copy.rows.keys()]) if (no > copy.last) copy.rows.delete(no);
    copy.built = null;
  } else if (res.rows) {
    copy = {
      rev: res.rev,
      last: res.last ?? 0,
      synced: res.synced ?? 0,
      rows: new Map(res.rows.filter(([, cells]) => cells.length).map(([no, cells]) => [no, cells])),
      built: null,
      checkedAt: 0,
    };
    copies.set(tab, copy);
  } else {
    return null;
  }
  copy!.checkedAt = Date.now();
  if (!copy!.last || !copy!.rows.size) return null;
  return { rows: build(copy!), rev: copy!.rev, syncedAt: copy!.synced };
}

/**
 * Baris tab dari Supabase, atau null bila belum ada salinan (pemanggil membaca Google Sheet). Melempar bila Supabase
 * tidak bisa dihubungi; pemanggil menangkapnya dan kembali ke Google Sheet.
 */
export async function readSurveyRows(tab: string): Promise<Result | null> {
  const have = copies.get(tab);
  if (have && Date.now() - have.checkedAt < CHECK_EVERY_MS && have.built) return { rows: have.built, rev: have.rev, syncedAt: have.synced };
  const running = inflight.get(tab);
  if (running) return running;
  const p = load(tab).finally(() => inflight.delete(tab));
  inflight.set(tab, p);
  return p;
}

export const __clearSurveyCache = () => {
  copies.clear();
  inflight.clear();
};
