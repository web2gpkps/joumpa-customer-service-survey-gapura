import { JWT } from "google-auth-library";
import { getServiceAccount, getSheetId } from "./credentials";
import { scrubPersonal } from "./privacy";
import type { Response, SectionDef } from "./scoring";
import { readSurveyRows, surveyDbEnabled } from "./survey-db";
import { OTHER_SECTION, SECTION_CATALOG, SEGMENT_IDS, SEGMENT_META, type Segment } from "./survey-config";
import { isIssueYes, issueAnswerOf } from "./followup/issue";

const AIRPORT_SHEET = "Helper_Kode_Cabang";
const CACHE_TTL_MS = 60_000;
// Dari Supabase pembacaan hanya cek revisi (murah), jadi data boleh lebih segar.
const DB_CACHE_TTL_MS = 15_000;
// Jaring pengaman: bila penjadwal (pg_cron) berhenti dan salinan sudah > 10 menit tidak disegarkan, pembaca ikut memicu satu putaran sinkron
// (dijaga kunci + jeda minimum di Supabase, jadi aman dipanggil dari banyak instance).
const DB_STALE_MS = 10 * 60_000;
const AIRPORT_TTL_MS = 30 * 60_000;
let lastKick = 0;

export interface SegmentData {
  sheet: string;
  sections: SectionDef[];
  responses: Response[];
  unmapped: string[]; // pernyataan di sheet yang belum punya bagian di katalog
}

/** Data lengkap di server: ditambah header dan baris mentah sheet untuk export Excel. */
export interface ServerSegmentData extends SegmentData {
  headers: string[];
  rows: string[][];
  statementCols: number[][]; // kolom sheet untuk tiap pernyataan, urut sama dengan scores
}

export interface DashboardData {
  fetchedAt: string;
  airports: Record<string, string>; // kode → nama bandara
  segments: Record<Segment, SegmentData>;
}

export interface ServerDashboardData extends DashboardData {
  segments: Record<Segment, ServerSegmentData>;
}

/** Buang baris mentah sebelum data dikirim ke browser. */
export function toClientData(data: ServerDashboardData): DashboardData {
  const strip = ({ headers: _h, rows: _r, statementCols: _c, ...rest }: ServerSegmentData): SegmentData => rest;
  return { ...data, segments: { b2c: strip(data.segments.b2c), b2b: strip(data.segments.b2b) } };
}

let cache: { at: number; ttl: number; data: ServerDashboardData } | null = null;

const MIN_REFRESH_INTERVAL_MS = 15_000;

/** Cache yang masih berumur < 15 detik dipertahankan agar muat ulang berulang tidak menghabiskan kuota API. */
export function clearSheetCache() {
  if (cache && Date.now() - cache.at < MIN_REFRESH_INTERVAL_MS) return;
  cache = null;
}

export async function getDashboardData(): Promise<ServerDashboardData> {
  if (cache && Date.now() - cache.at < cache.ttl) return cache.data;
  // Utama: salinan di Supabase (disalin dari Google Sheet oleh survey-sync). Bila belum ada atau gagal dibaca,
  // kembali membaca Google Sheet langsung seperti sebelumnya.
  if (surveyDbEnabled()) {
    try {
      const [b2c, b2b] = await Promise.all(SEGMENT_IDS.map((id) => readSurveyRows(SEGMENT_META[id].sheet)));
      if (b2c && b2b) {
        const syncedAt = Math.min(b2c.syncedAt || 0, b2b.syncedAt || 0);
        if (syncedAt && Date.now() - syncedAt > DB_STALE_MS && Date.now() - lastKick > 2 * 60_000) {
          lastKick = Date.now();
          void import("./survey-sync").then((m) => m.runSurveySync({ kind: "auto" })).catch(() => {});
        }
        const data: ServerDashboardData = {
          fetchedAt: new Date(syncedAt || Date.now()).toISOString(),
          airports: await loadAirports(),
          segments: { b2c: parseSegment("b2c", b2c.rows), b2b: parseSegment("b2b", b2b.rows) },
        };
        cache = { at: Date.now(), ttl: DB_CACHE_TTL_MS, data };
        return data;
      }
    } catch (err) {
      console.error("Gagal membaca data survei dari Database, memakai Google Sheet:", err);
    }
  }
  const data = await fetchDashboardData();
  cache = { at: Date.now(), ttl: CACHE_TTL_MS, data };
  return data;
}

// Token OAuth berlaku ±1 jam: dipakai ulang supaya tiap putaran sinkron tidak meminta token baru ke Google.
let tokenCache: { token: string; at: number } | null = null;
const TOKEN_TTL_MS = 45 * 60_000;

/** Akses baca-saja ke spreadsheet survei (dipakai juga oleh penyalin survei dan pembaca daftar bandara). */
export async function getSheetsAccess(): Promise<{ base: string; headers: { Authorization: string } }> {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${getSheetId()}`;
  if (tokenCache && Date.now() - tokenCache.at < TOKEN_TTL_MS) return { base, headers: { Authorization: `Bearer ${tokenCache.token}` } };
  const account = getServiceAccount();
  const client = new JWT({
    email: account.client_email,
    key: account.private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const { token } = await client.getAccessToken();
  if (token) tokenCache = { token, at: Date.now() };
  return { base, headers: { Authorization: `Bearer ${token}` } };
}

function parseAirports(rows: string[][]): Record<string, string> {
  const airports: Record<string, string> = {};
  for (const [name, code] of rows.slice(1)) {
    if (name && code) airports[code.trim().toUpperCase()] = name.trim();
  }
  return airports;
}

let airportCache: { at: number; data: Record<string, string> } | null = null;

/** Daftar bandara (kode → nama) dari sheet Helper_Kode_Cabang; jarang berubah, jadi disimpan 30 menit. Gagal = daftar lama atau kosong. */
async function loadAirports(): Promise<Record<string, string>> {
  if (airportCache && Date.now() - airportCache.at < AIRPORT_TTL_MS) return airportCache.data;
  try {
    const { base, headers } = await getSheetsAccess();
    const url = new URL(`${base}/values/${encodeURIComponent(`'${AIRPORT_SHEET}'`)}`);
    url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
    const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Google Sheets API ${res.status}`);
    const data = parseAirports(((await res.json()) as { values?: string[][] }).values ?? []);
    airportCache = { at: Date.now(), data };
    return data;
  } catch {
    return airportCache?.data ?? {};
  }
}

async function fetchDashboardData(): Promise<ServerDashboardData> {
  const { base, headers } = await getSheetsAccess();

  // Helper_Kode_Cabang hanya untuk nama bandara; dashboard tetap jalan tanpanya.
  const metaRes = await fetch(`${base}?fields=sheets.properties.title`, { headers, cache: "no-store" });
  if (!metaRes.ok) throw new Error(`Google Sheets API ${metaRes.status}`);
  const titles = new Set(
    ((await metaRes.json()) as { sheets: { properties: { title: string } }[] }).sheets.map((s) => s.properties.title),
  );
  for (const id of SEGMENT_IDS) {
    if (!titles.has(SEGMENT_META[id].sheet)) throw new Error(`Sheet "${SEGMENT_META[id].sheet}" tidak ditemukan.`);
  }

  const ranges = [...SEGMENT_IDS.map((id) => SEGMENT_META[id].sheet), ...(titles.has(AIRPORT_SHEET) ? [AIRPORT_SHEET] : [])];
  const url = new URL(`${base}/values:batchGet`);
  for (const sheet of ranges) url.searchParams.append("ranges", `'${sheet}'`);
  url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");

  const res = await fetch(url, { headers, cache: "no-store" });
  if (!res.ok) throw new Error(`Google Sheets API ${res.status}`);
  const json = (await res.json()) as { valueRanges: { values?: string[][] }[] };
  const [b2cRows, b2bRows, airportRows = []] = json.valueRanges.map((v) => v.values ?? []);

  const airports = parseAirports(airportRows);
  airportCache = { at: Date.now(), data: airports };

  return {
    fetchedAt: new Date().toISOString(),
    airports,
    segments: { b2c: parseSegment("b2c", b2cRows), b2b: parseSegment("b2b", b2bRows) },
  };
}

/* ------------------------------------------------------------------ */

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** "5 SP" → 5, "3" → 3; nilai di luar 1–5 diabaikan. */
function parseLikert(raw: string | undefined): number | null {
  const m = raw?.match(/^\s*([1-5])(?!\d)/);
  return m ? Number(m[1]) : null;
}

function findColumns(headers: string[], test: RegExp): number[] {
  return headers.flatMap((h, i) => (test.test(h) ? [i] : []));
}

function firstValue(row: string[], cols: number[]): string {
  for (const c of cols) {
    const v = row[c]?.trim();
    if (v) return v;
  }
  return "";
}

function parseStation(raw: string): string {
  const coded = raw.match(/\(\s*([A-Za-z]{3})\s*\)/);
  if (coded) return coded[1].toUpperCase();
  const bare = raw.trim().match(/^[A-Za-z]{3}$/);
  return bare ? bare[0].toUpperCase() : raw.trim();
}

function splitList(raw: string): string[] {
  return raw
    .split(/,\s*(?![^()]*\))/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const NOT_A_STATEMENT = /seberapa besar kemungkinan|merekomendasikan/i;

/**
 * Kolom pernyataan Likert dikenali dari sheet itu sendiri:
 * - header matriks Tally "… [teks pernyataan]", atau
 * - header bernomor "3. teks" yang ≥ 80% isinya berupa skor 1–5.
 * Form B2B pernah berubah versi sehingga satu pernyataan bisa punya dua kolom;
 * kolom dengan teks yang sama digabung.
 */
function discoverStatements(headers: string[], body: string[][]) {
  const found = new Map<string, { text: string; cols: number[] }>();
  headers.forEach((header, i) => {
    if (NOT_A_STATEMENT.test(header)) return;
    const bracket = header.match(/\[([\s\S]+)\]\s*$/);
    const numbered = header.match(/^\s*\d+\.\s*([\s\S]+)$/);
    let text: string;
    if (bracket) {
      text = bracket[1].trim();
    } else if (numbered) {
      const values = body.map((r) => r[i]?.trim()).filter(Boolean);
      const likert = values.filter((v) => parseLikert(v) !== null).length;
      if (!values.length || likert / values.length < 0.8) return;
      text = numbered[1].trim();
    } else {
      return;
    }
    const key = norm(text);
    const entry = found.get(key);
    if (entry) entry.cols.push(i);
    else found.set(key, { text, cols: [i] });
  });
  return [...found.values()];
}

function parseSegment(segment: Segment, rows: string[][]): ServerSegmentData {
  const [headers = [], ...body] = rows;
  const discovered = discoverStatements(headers, body);

  // Kelompokkan ke bagian sesuai katalog; urutan pernyataan mengikuti sheet.
  const catalog = SECTION_CATALOG[segment];
  const sectionOf = new Map<string, number>();
  catalog.forEach((sec, si) => sec.statements.forEach((t) => sectionOf.set(norm(t), si)));

  const buckets: { cols: number[]; text: string }[][] = catalog.map(() => []);
  const other: { cols: number[]; text: string }[] = [];
  for (const st of discovered) {
    const si = sectionOf.get(norm(st.text));
    if (si === undefined) other.push(st);
    else buckets[si].push(st);
  }

  let no = 0;
  const statementCols: number[][] = [];
  const sections: SectionDef[] = [];
  const addSection = (meta: { code: string; title: string; short: string }, items: typeof other) => {
    if (!items.length) return;
    sections.push({
      ...meta,
      statements: items.map((it) => {
        statementCols.push(it.cols);
        return { no: ++no, text: it.text };
      }),
    });
  };
  catalog.forEach((sec, si) => addSection(sec, buckets[si]));
  addSection(OTHER_SECTION, other);

  const col = {
    submittedAt: findColumns(headers, /^submitted at$|^timestamp$/i),
    id: findColumns(headers, /^submission id$/i),
    service: findColumns(headers, /jenis layanan joumpa[^()]*:\s*$/i),
    channel: findColumns(headers, /^\d+\.\s*kanal [^()]*:\s*$/i),
    station: findColumns(headers, /^\d+\.\s*(bandara|station)/i),
    institution: findColumns(headers, /nama instansi\/perusahaan/i),
    issue: findColumns(headers, /mengalami kendala/i),
    nps: findColumns(headers, /seberapa besar kemungkinan/i),
    best: findColumns(headers, /paling berkesan/i),
    improve: findColumns(headers, /perlu diperbaiki/i),
    suggestion: findColumns(headers, /saran atau masukan/i),
  };

  const responses: Response[] = [];
  for (const [rowIndex, row] of body.entries()) {
    const scores = statementCols.map((cols) => parseLikert(firstValue(row, cols)));
    if (scores.every((s) => s === null)) continue;

    const submittedAt = firstValue(row, col.submittedAt);
    const npsRaw = firstValue(row, col.nps).match(/^\s*(\d{1,2})/);
    const nps = npsRaw && Number(npsRaw[1]) <= 10 ? Number(npsRaw[1]) : null;
    const issue = issueAnswerOf(col.issue.map((i) => row[i]));

    responses.push({
      id: firstValue(row, col.id) || `${segment}-${responses.length + 1}`,
      rowIndex,
      submittedAt,
      date: submittedAt.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "",
      services: splitList(firstValue(row, col.service)),
      channels: splitList(firstValue(row, col.channel)),
      station: parseStation(firstValue(row, col.station)),
      institution: firstValue(row, col.institution),
      hadIssue: issue ? isIssueYes(issue) : null,
      nps,
      scores,
      comments: {
        best: scrubPersonal(firstValue(row, col.best)),
        improve: scrubPersonal(firstValue(row, col.improve)),
        suggestion: scrubPersonal(firstValue(row, col.suggestion)),
      },
    });
  }

  return {
    sheet: SEGMENT_META[segment].sheet,
    sections,
    responses,
    unmapped: other.map((o) => o.text),
    headers,
    rows: body,
    statementCols,
  };
}
