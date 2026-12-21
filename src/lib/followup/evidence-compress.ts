/**
 * Pengecil evidence di BROWSER, sebelum berkas dikirim. Tujuan: unggahan muat dalam batas badan permintaan server (4 MB) dan ruang Drive tidak cepat habis, tanpa membuat tampilan buram.
 *
 * - Foto: sisi terpanjang dibatasi 2200 px (cukup tajam untuk layar penuh/lightbox dan cetak A4), dikodekan ulang JPEG kualitas 0,85
 *   (tidak terlihat bedanya, ukuran biasanya turun 70-90%). Foto kecil yang sudah ringan tidak disentuh. PNG transparan diberi latar putih.
 *   GIF (bisa beranimasi) dan HEIC (tidak bisa dibaca browser) dibiarkan.
 * - Word/Excel/PowerPoint modern (.docx .xlsx .pptx): hanya gambar di dalamnya (media/*.jpg|png) yang dikecilkan dengan format yang SAMA
 *   (jadi tautan di dalam dokumen tetap benar), lalu dikemas ulang. Bila hasilnya tidak lebih kecil, berkas asli dipakai.
 * - PDF dan format lama (.doc .xls .ppt): tidak dikecilkan. Tidak ada cara aman memampatkan PDF tanpa menurunkan mutu; hanya dijaga batas ukuran.
 *
 * Aturan emas: tidak pernah mengembalikan berkas yang lebih besar atau rusak; bila ada kegagalan apa pun, berkas asli dikembalikan.
 */
import { extOf } from "./evidence-shared";

export const MAX_SIDE = 2200;
export const JPEG_QUALITY = 0.85;
/** Berkas gambar di bawah ukuran ini dibiarkan apa adanya. */
export const SKIP_BELOW_BYTES = 300 * 1024;
const OFFICE_MIN_BYTES = 600 * 1024;
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);
const OFFICE_EXTS = new Set(["docx", "xlsx", "pptx"]);

export interface CompressResult {
  file: File;
  /** Ukuran asli sebelum dikecilkan. */
  originalSize: number;
  /** True bila berkas diganti dengan versi yang lebih kecil. */
  changed: boolean;
}

const unchanged = (file: File): CompressResult => ({ file, originalSize: file.size, changed: false });

async function decode(blob: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      /* jatuh ke <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

/** Skala dan kodekan ulang satu gambar. Mengembalikan null bila gagal. */
async function reencode(blob: Blob, type: "image/jpeg" | "image/png", quality: number): Promise<{ blob: Blob; scaled: boolean } | null> {
  const img = await decode(blob).catch(() => null);
  if (!img || !img.width || !img.height) return null;
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (type === "image/jpeg") {
      ctx.fillStyle = "#ffffff"; // JPEG tidak punya transparansi
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.source, 0, 0, w, h);
    const out = await toBlob(canvas, type, quality);
    return out && out.size > 0 ? { blob: out, scaled: scale < 1 } : null;
  } finally {
    img.close();
  }
}

async function compressPhoto(file: File): Promise<CompressResult> {
  // Foto yang sudah ringan tidak perlu disentuh (menghindari penurunan mutu sia-sia).
  if (file.size <= SKIP_BELOW_BYTES) return unchanged(file);
  const first = await reencode(file, "image/jpeg", JPEG_QUALITY);
  if (!first) return unchanged(file);
  let best = first.blob;
  // Masih besar (mis. 1,5 MB lebih)? Satu kali lagi dengan kualitas sedikit lebih rendah (masih tajam).
  if (best.size > 1.5 * 1024 * 1024) {
    const retry = await reencode(file, "image/jpeg", 0.75);
    if (retry && retry.blob.size < best.size) best = retry.blob;
  }
  if (best.size >= file.size * 0.95) return unchanged(file); // tidak ada untung berarti
  const base = file.name.replace(/\.[^.]+$/, "") || "foto";
  return { file: new File([best], `${base}.jpg`, { type: "image/jpeg", lastModified: file.lastModified }), originalSize: file.size, changed: true };
}

async function compressOffice(file: File): Promise<CompressResult> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await file.arrayBuffer()).catch(() => null);
  if (!zip) return unchanged(file);
  let touched = 0;
  const entries = Object.values(zip.files).filter((f) => !f.dir && /^(word|xl|ppt)\/media\/[^/]+\.(jpe?g|png)$/i.test(f.name));
  for (const entry of entries) {
    const raw = await entry.async("uint8array");
    if (raw.byteLength < SKIP_BELOW_BYTES) continue;
    const isPng = /\.png$/i.test(entry.name);
    const blob = new Blob([raw as BlobPart], { type: isPng ? "image/png" : "image/jpeg" });
    const out = await reencode(blob, isPng ? "image/png" : "image/jpeg", JPEG_QUALITY);
    if (out && out.blob.size < raw.byteLength * 0.9) {
      zip.file(entry.name, new Uint8Array(await out.blob.arrayBuffer()), { binary: true });
      touched++;
    }
  }
  if (!touched) return unchanged(file);
  const packed = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } });
  if (packed.byteLength >= file.size * 0.95) return unchanged(file);
  return { file: new File([packed as BlobPart], file.name, { type: file.type, lastModified: file.lastModified }), originalSize: file.size, changed: true };
}

/** Kecilkan satu berkas evidence (aman dipanggil untuk jenis apa pun; yang tidak didukung dikembalikan apa adanya). */
export async function compressEvidence(file: File): Promise<CompressResult> {
  try {
    const ext = extOf(file.name);
    if (IMAGE_EXTS.has(ext)) return await compressPhoto(file);
    if (OFFICE_EXTS.has(ext) && file.size >= OFFICE_MIN_BYTES) return await compressOffice(file);
  } catch {
    /* apa pun yang gagal: pakai berkas asli */
  }
  return unchanged(file);
}
