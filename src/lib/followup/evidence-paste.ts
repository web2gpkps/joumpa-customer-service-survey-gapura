/**
 * Berkas dari Ctrl+V / Cmd+V untuk kotak evidence (tangkapan layar, gambar dari halaman web, salinan dari File Explorer).
 * Di sini hanya keputusan dan pembacaan papan klip; jenis, ukuran, dan jumlah berkas diperiksa oleh jalur pilih berkas yang sama.
 */

export interface PasteContext {
  /** Kursor di atas kotak evidence, atau fokus ada di dalamnya. */
  onBox: boolean;
  /** Fokus sedang di kolom ketik (di dalam maupun di luar kotak). */
  typing: boolean;
  /** Teks biasa yang ikut di papan klip. */
  text: string;
  fileCount: number;
}

/** Salinan sel Excel/Word membawa teks DAN gambar: di kolom ketik itu tempelan teks biasa, jadi tidak diambil. */
export const takesPaste = ({ onBox, typing, text, fileCount }: PasteContext): boolean => onBox && fileCount > 0 && !(typing && text.trim() !== "");

const EXT_OF_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

/**
 * Tangkapan layar selalu bernama "image.png": diberi nama berisi waktu supaya beberapa tempelan bisa dibedakan.
 * Berkas yang sudah punya nama sendiri tidak diubah. Jenis yang tidak dikenal memakai nama jenisnya, lalu ditolak pemeriksaan biasa.
 */
export function pastedName(file: { name: string; type: string }, at: Date, index = 0): string {
  if (file.name && !/^image\.[a-z0-9]+$/i.test(file.name)) return file.name;
  const ext = EXT_OF_MIME[file.type] ?? (file.name.split(".")[1] || file.type.split("/")[1] || "bin").toLowerCase();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `tempelan-${stamp}${index ? `-${index + 1}` : ""}.${ext}`;
}

/** `files` kadang kosong padahal papan klip memuat berkas; daftar `items` dibaca juga. */
export function clipboardFiles(data: DataTransfer | null, at = new Date()): File[] {
  if (!data) return [];
  let files = Array.from(data.files ?? []);
  if (!files.length) {
    files = Array.from(data.items ?? [])
      .filter((i) => i.kind === "file")
      .flatMap((i) => i.getAsFile() ?? []);
  }
  return files.map((f, i) => {
    const name = pastedName(f, at, i);
    return name === f.name ? f : new File([f], name, { type: f.type, lastModified: f.lastModified });
  });
}
