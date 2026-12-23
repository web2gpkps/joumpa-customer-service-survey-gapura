/**
 * Mode pratinjau lokal aturan baru: PRATINJAU_ATURAN=1 pada `npm run dev`. Mati secara bawaan dan tidak pernah aktif di
 * produksi atau Vercel. Selama aktif tidak ada yang ditulis ke Supabase, Google Sheet, atau layanan lain.
 */
export const previewOn = (): boolean => process.env.PRATINJAU_ATURAN?.trim() === "1" && process.env.NODE_ENV === "development" && !process.env.VERCEL;

export const PREVIEW_MESSAGE = "Mode pratinjau: tidak menyimpan.";

/** Satu-satunya fungsi Supabase yang boleh dipanggil saat pratinjau (hanya membaca). */
export const PREVIEW_READ_RPC = new Set(["tk_read", "sv_read", "sl_get", "sl_codes", "ev_usage"]);

export function previewAllows(url: string, method: string): boolean {
  if (method === "GET" || method === "HEAD") return true;
  const u = new URL(url);
  if (method !== "POST") return false;
  if (u.href === "https://oauth2.googleapis.com/token" || u.href === "https://www.googleapis.com/oauth2/v4/token") return true;
  return u.pathname.startsWith("/rest/v1/rpc/") && PREVIEW_READ_RPC.has(u.pathname.slice("/rest/v1/rpc/".length));
}

/** Lapis terakhir: semua permintaan keluar server yang bisa menulis ditolak. */
export function installPreviewGuard(): void {
  // Penyimpanan sementara pindah ke memori; unggahan evidence lewat Apps Script dimatikan.
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "EVIDENCE_UPLOAD_URL"]) delete process.env[k];
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : null;
    const url = req ? req.url : String(input);
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    if (!previewAllows(url, method)) throw new Error(PREVIEW_MESSAGE);
    return real(input, init);
  };
}
