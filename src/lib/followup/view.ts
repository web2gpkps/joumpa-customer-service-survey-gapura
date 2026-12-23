import { getDashboardData } from "../sheets";
import { appreciationSummary, buildCandidates } from "./candidates";
import { lastSync } from "./sync";
import type { PackageSummary } from "./package-core";
import { listSummaries } from "./package-service";
import { previewOn } from "../preview";
import { readTracker } from "./tracker";
import { RULES_SINCE, type AppreciationItem, type FollowupItem, type Segment } from "./types";

export interface FollowupView {
  items: FollowupItem[];
  appreciation: AppreciationItem[];
  /** Paket laporan cabang yang sudah dibuat (tab Tindak Lanjut Per Cabang). */
  packages: PackageSummary[];
  /** Jawaban yang perlu ditindaklanjuti tetapi belum masuk sheet (menunggu sinkronisasi berikutnya). */
  pending: number;
  syncedAt: number | null;
  syncError: string | null;
  /** Mode pratinjau lokal aturan baru: tampilan saja, tidak ada yang disimpan. */
  preview: boolean;
  version: string;
  generatedAt: number;
}

/** Hash FNV-1a sederhana untuk ETag. */
function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * forCabang: akses cabang tidak menerima daftar apresiasi (jawaban yang tidak perlu tindak lanjut) maupun hitungan "pending".
 * station: akses cabang hanya menerima case stasiun yang dipilihnya (disaring di server, bukan di browser).
 */
export async function loadView(opts: { forCabang?: boolean; station?: string } = {}): Promise<FollowupView> {
  const [data, snap, allPackages] = await Promise.all([
    getDashboardData(),
    readTracker(),
    // Paket adalah fitur tambahan: gangguan membaca tab Paket tidak boleh menjatuhkan seluruh halaman.
    listSummaries().catch((err) => {
      console.error("Gagal membaca paket laporan:", err);
      return [] as PackageSummary[];
    }),
  ]);
  const tracked = new Set(snap.items.filter((i) => i.responseId).map((i) => `${i.segment}:${i.responseId}`));

  const appreciation: AppreciationItem[] = [];
  let pending = 0;
  for (const seg of ["b2c", "b2b"] as Segment[]) {
    for (const c of buildCandidates(data, seg)) {
      if (tracked.has(`${seg}:${c.responseId}`)) continue;
      if (c.classification.needsFollowup && c.date >= RULES_SINCE) {
        pending++;
        continue;
      }
      appreciation.push({
        segment: seg,
        responseId: c.responseId,
        date: c.date,
        station: c.station,
        summary: appreciationSummary(data, seg, c.responseId),
        nps: c.nps,
        index: c.index,
        suggested: c.classification.klass ?? undefined,
      });
    }
  }
  appreciation.sort((a, b) => b.date.localeCompare(a.date));
  if (opts.forCabang) {
    appreciation.length = 0;
    pending = 0;
  }

  // Riwayat perubahan hanya dimuat saat satu item dibuka, bukan di daftar.
  const items = snap.items.filter((i) => (opts.forCabang ? Boolean(opts.station) && i.station === opts.station : !opts.station || i.station === opts.station)).map((i) => ({ ...i, history: "" }));
  // Akses cabang hanya menerima paket stasiun pilihannya (kosong bila stasiun tidak ada: gagal tertutup).
  const packages = opts.forCabang ? allPackages.filter((p) => Boolean(opts.station) && p.station === opts.station) : opts.station ? allPackages.filter((p) => p.station === opts.station) : allPackages;
  const sync = lastSync();
  return {
    items,
    appreciation,
    packages,
    pending,
    syncedAt: sync?.ran ? sync.at : null,
    syncError: sync?.error ?? null,
    preview: previewOn(),
    version: fnv(items.map((i) => `${i.id}${i.updatedAt}${i.status}${i.pic}${i.action}${i.target}${i.done}${i.klass}${i.priority}${i.category}${i.evidence.length}`).join("|") + `|${appreciation.length}|${pending}|` + packages.map((p) => `${p.code}${p.marks}${p.lastUploadAt}`).join(",")),
    generatedAt: Date.now(),
  };
}
