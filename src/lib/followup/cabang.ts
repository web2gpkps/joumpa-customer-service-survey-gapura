/**
 * Aturan akses Cabang (pemegang link akses cabang) di menu Tindak Lanjut.
 * Cabang hanya boleh MENAMBAH: remarks (ditambahkan ke kolom Tindakan, tidak menimpa), status On Progress / Closed, dan evidence.
 * Berkas ini murni (tanpa impor server) supaya mudah diuji.
 */

export const CABANG_REMARK_MAX = 1000;
const ACTION_MAX = 2000;

/** True bila ada isi yang terlihat. Spasi, karakter kontrol, dan karakter tak terlihat (mis. zero-width) dianggap kosong. */
export const hasText = (v: unknown): boolean => /[^\s\p{C}]/u.test(String(v ?? ""));

/**
 * Tambahkan remarks cabang ke Tindakan yang sudah ada tanpa menghapus isi lama.
 * Mengembalikan null bila hasilnya melewati batas kolom (isi lama tidak boleh dipotong).
 */
export function appendRemark(existing: string, who: string, remark: string, dateIso: string): string | null {
  const text = remark.replace(/\s+/g, " ").trim().slice(0, CABANG_REMARK_MAX);
  if (!hasText(text)) return null;
  const entry = `[${dateIso} · ${who}] ${text}`;
  const base = existing.replace(/\r\n?/g, "\n").trim();
  const next = base ? `${base}\n${entry}` : entry;
  return next.length > ACTION_MAX ? null : next;
}

/* Pembatas tulis cabang: satu link dipegang banyak orang, jadi dibatasi per IP (per instance). */
const WINDOW_MS = 10 * 60_000;
const MAX_WRITES = 60;
const store = globalThis as unknown as { __cabangWrites?: Map<string, number[]> };
const writes = (store.__cabangWrites ??= new Map<string, number[]>());

/** True bila IP ini sudah melewati batas tulis; selain itu mencatat satu tulisan dan mengembalikan false. */
export function cabangWriteBlocked(ip: string, now = Date.now()): boolean {
  const list = (writes.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_WRITES) {
    writes.set(ip, list);
    return true;
  }
  list.push(now);
  writes.set(ip, list);
  if (writes.size > 5_000) for (const [k, v] of writes) if (!v.some((t) => now - t < WINDOW_MS)) writes.delete(k);
  return false;
}
