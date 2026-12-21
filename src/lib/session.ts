/** Token sesi bertanda tangan HMAC-SHA256. Memakai Web Crypto supaya jalan di proxy (Edge) dan di server Node. */

export const ADMIN_COOKIE = "joumpa_admin";

/** Akun pribadi Bu Agatha (FOLLOWUP_AGATHA_PASSWORD): sesi 30 hari di dashboard dan menu Tindak Lanjut. */
export const AGATHA_NAME = "Bu Agatha";
export const AGATHA_SESSION_MS = 30 * 24 * 60 * 60 * 1000;

const enc = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const key = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

export function authSecret(): string | null {
  const s = process.env.AUTH_SECRET?.trim();
  return s && s.length >= 16 ? s : null;
}

/** Token = base64url(payload).base64url(tanda tangan). Payload memuat waktu kedaluwarsa `exp` (ms). */
export async function signSession(payload: { exp: number; [k: string]: unknown }, secret: string): Promise<string> {
  const body = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await key(secret, "sign"), enc.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

/** Mengembalikan isi token bila tanda tangan sah dan belum kedaluwarsa, selain itu null. */
export async function readSession<T extends { exp: number }>(token: string | undefined, secret: string): Promise<T | null> {
  if (!token) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const sigBytes = fromBase64Url(sig);
  if (!sigBytes) return null;
  // crypto.subtle.verify membandingkan tanda tangan dengan waktu konstan.
  const ok = await crypto.subtle.verify("HMAC", await key(secret, "verify"), sigBytes, enc.encode(body));
  if (!ok) return null;
  const bodyBytes = fromBase64Url(body);
  if (!bodyBytes) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(bodyBytes)) as T;
    return typeof payload.exp === "number" && payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

export async function verifySession(token: string | undefined, secret: string): Promise<boolean> {
  return (await readSession(token, secret)) !== null;
}

/** Bandingkan dua string tanpa bocor panjang kecocokan lewat waktu respons. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Password akun Bu Agatha, atau null bila belum diisi / tidak sah. Harus berbeda dari ADMIN_PASSWORD (dashboard) dan dari
 * ketiga password menu Tindak Lanjut, supaya satu password tidak bisa bermakna dua akun.
 */
export function agathaPassword(): string | null {
  const v = process.env.FOLLOWUP_AGATHA_PASSWORD;
  if (!v) return null;
  const others = [process.env.ADMIN_PASSWORD, process.env.FOLLOWUP_ADMIN_PASSWORD, process.env.FOLLOWUP_MANAGER_PASSWORD, process.env.FOLLOWUP_VIEWER_PASSWORD];
  return others.includes(v) ? null : v;
}

/**
 * PIN untuk membuka Bagikan dan Share Akses Cabang = FOLLOWUP_ADMIN_PASSWORD. Nilai yang sama dengan ADMIN_PASSWORD
 * (password dashboard) diabaikan; tanpa PIN yang sah, kedua fitur itu tetap terkunci.
 */
export function followupAdminPin(): string | null {
  const v = process.env.FOLLOWUP_ADMIN_PASSWORD;
  return v && v !== process.env.ADMIN_PASSWORD ? v : null;
}

/** Kunci terpisah untuk sesi dashboard Bu Agatha. Memuat password Agatha: mengganti password itu mengeluarkan sesinya. */
export function agathaDashboardSecret(): string | null {
  const s = authSecret();
  const pw = agathaPassword();
  return s && pw && process.env.ADMIN_PASSWORD ? `${s}|agatha-dashboard|${pw}` : null;
}

/** Kunci terpisah untuk sesi menu Tindak Lanjut Bu Agatha (juga memuat password Agatha). */
export function agathaMenuSecret(): string | null {
  const s = authSecret();
  const pw = agathaPassword();
  return s && pw ? `${s}|tindak-lanjut|agatha|${pw}` : null;
}

/** Token sesi Bu Agatha berawalan "a." (token admin/peran biasa tidak pernah berawalan itu) dan memakai kunci Agatha. */
export async function signAgathaToken(payload: { exp: number; [k: string]: unknown }, secret: string): Promise<string> {
  return `a.${await signSession(payload, secret)}`;
}

export async function readAgathaToken<T extends { exp: number }>(token: string | undefined, secret: string): Promise<T | null> {
  return token?.startsWith("a.") ? readSession<T>(token.slice(2), secret) : null;
}

/** Sesi dashboard sah bila token admin biasa (kunci AUTH_SECRET) atau token Bu Agatha (kunci Agatha). */
export async function verifyDashboardSession(token: string | undefined): Promise<boolean> {
  if (token?.startsWith("a.")) {
    const secret = agathaDashboardSecret();
    if (!secret) return false;
    return (await readAgathaToken<{ exp: number; name?: string }>(token, secret))?.name === AGATHA_NAME;
  }
  const secret = authSecret();
  return secret ? verifySession(token, secret) : false;
}
