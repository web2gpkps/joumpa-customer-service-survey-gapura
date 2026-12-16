import type { MetadataRoute } from "next";

/** Manifest PWA: Chrome/Edge di laptop memakainya untuk memasang pintasan di desktop dan menu Start; terbuka di jendela sendiri. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "JOUMPA CSS Survey Dashboard",
    short_name: "JOUMPA CSS",
    description: "Index kepuasan pelanggan JOUMPA (B2C dan B2B), PT Gapura Angkasa",
    lang: "id",
    start_url: "/?source=pwa",
    scope: "/",
    display: "standalone",
    background_color: "#f4f3ee",
    theme_color: "#ffffff",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
