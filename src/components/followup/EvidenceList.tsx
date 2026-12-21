"use client";

import { useEffect, useState } from "react";
import { ExternalLink, FileImage, FileSpreadsheet, FileText, Presentation, X } from "lucide-react";
import { EVIDENCE_FILE_PATH, type EvidenceEntry } from "@/lib/followup/types";
import { groupOfExt } from "@/lib/followup/evidence-shared";

const DOC_ICON = { dokumen: FileText, gambar: FileImage, ppt: Presentation, excel: FileSpreadsheet } as const;

/**
 * Daftar evidence tersimpan. Foto tampil sebagai gambar (diambil dari berkas yang sudah dikecilkan di sisi unggah, bukan dikecilkan lagi
 * di sini, jadi tidak buram); klik membuka tampilan besar. Dokumen tampil sebagai kartu yang membuka berkas di tab baru.
 * Tautan lama (Google Drive) tetap tampil sebagai tautan biasa.
 */
export function EvidenceList({ items }: { items: EvidenceEntry[] }) {
  const [big, setBig] = useState<{ src: string; title: string } | null>(null);

  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setBig(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [big]);

  if (!items.length) return null;
  const parsed = items.map((e) => {
    const m = EVIDENCE_FILE_PATH.exec(e.url);
    // Selalu pakai alamat relatif: domain di sel Database bisa berbeda dengan domain yang sedang dibuka.
    return { ...e, local: m ? `/api/tindak-lanjut/evidence/f/${m[1]}.${m[2]}` : null, ext: m?.[2] ?? "" };
  });
  const photos = parsed.filter((e) => e.local && groupOfExt(e.ext) === "gambar");
  const others = parsed.filter((e) => !(e.local && groupOfExt(e.ext) === "gambar"));

  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="text-xs font-semibold text-ink-2">Evidence tersimpan ({items.length})</p>

      {photos.length > 0 && (
        <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {photos.map((e, i) => (
            <li key={`${e.local}-${i}`}>
              <button
                type="button"
                onClick={() => setBig({ src: e.local!, title: e.title })}
                className="group block w-full overflow-hidden rounded-lg border border-line bg-sunken text-left hover:border-ink-2"
                aria-label={`Buka foto ${e.title}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- gambar dialihkan ke Storage bertanda tangan; optimizer Next tidak dipakai (hemat kuota dan tidak mengaburkan) */}
                <img src={e.local!} alt={e.title} loading="lazy" decoding="async" className="h-28 w-full object-cover" />
                <span className="block truncate px-2 py-1.5 text-xs font-semibold text-ink group-hover:text-brand">{e.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {others.length > 0 && (
        <ul className="mt-2 space-y-1.5 text-sm">
          {others.map((e, i) => {
            const Icon = DOC_ICON[(e.local && groupOfExt(e.ext)) || "dokumen"];
            return (
              <li key={`${e.url}-${i}`}>
                <a href={e.local ?? e.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline">
                  {e.local ? <Icon aria-hidden className="size-3.5 shrink-0" /> : <ExternalLink aria-hidden className="size-3.5 shrink-0" />}
                  {e.title}
                  {e.local && <span className="font-normal uppercase text-muted">· {e.ext}</span>}
                </a>
              </li>
            );
          })}
        </ul>
      )}

      {big && (
        <div role="dialog" aria-modal="true" aria-label={`Foto ${big.title}`} className="fixed inset-0 z-[80] grid place-items-center bg-black/80 p-4" onClick={() => setBig(null)}>
          <button type="button" aria-label="Tutup foto" onClick={() => setBig(null)} className="absolute right-4 top-4 grid size-10 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25">
            <X aria-hidden className="size-5" />
          </button>
          <figure className="flex max-h-full max-w-full flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={big.src} alt={big.title} decoding="async" className="max-h-[85vh] max-w-full rounded-md object-contain" />
            <figcaption className="max-w-xl text-center text-sm font-semibold text-white">{big.title}</figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}
