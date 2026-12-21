import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Foto evidence dialihkan ke tautan bertanda tangan Supabase Storage: hanya origin proyek ini yang diizinkan untuk gambar.
const supabaseOrigin = (() => {
  try {
    return process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL.trim()).origin : "";
  } catch {
    return "";
  }
})();

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // CSP dan HSTS hanya di produksi: dev server Next memakai eval dan HTTP.
  // 'unsafe-inline' dibutuhkan skrip inline Next.js (tanpa nonce).
  ...(isProd
    ? [
        {
          key: "Content-Security-Policy",
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            `img-src 'self' data: blob:${supabaseOrigin ? ` ${supabaseOrigin}` : ""}`,
            "font-src 'self' data:",
            "connect-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
          ].join("; "),
        },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
      ]
    : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Balasan paket membawa evidence (maks 3,5 MB) lewat server action; bawaan Next hanya 1 MB. Batas Vercel 4,5 MB.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  serverExternalPackages: ["google-auth-library", "exceljs", "jspdf", "jspdf-autotable"],
  // Logo PDF/Word dibaca dari public/ lewat fs. Di Vercel folder public tidak ikut paket fungsi kecuali dilacak di sini;
  // tanpa ini dokumen terbuat tanpa logo di production. Kunci berupa glob, jadi rute berkurung ditulis dengan **. JANGAN dihapus.
  outputFileTracingIncludes: {
    "/api/tindak-lanjut/case/**": ["./public/logo-gapura.png", "./public/logo-joumpa-header.png"],
    "/api/tindak-lanjut/paket/**": ["./public/logo-gapura.png", "./public/logo-joumpa-header.png"],
    "/api/export": ["./public/logo-gapura.png"],
    "/api/cabang-export/**": ["./public/logo-gapura.png"],
    "/api/laporan-export/**": ["./public/logo-gapura.png"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Token ada di URL: jangan bocor lewat Referer, jangan disimpan cache, jangan diindeks.
      {
        source: "/(cabang|p)/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/login",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
