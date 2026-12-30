"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { FileImage, FileSpreadsheet, FileText, Presentation } from "lucide-react";
import { clipboardFiles, takesPaste } from "@/lib/followup/evidence-paste";
import { EVIDENCE_TITLE_MAX, extOf, formatBytes, groupOfExt, type EvidenceGroup } from "@/lib/followup/evidence-shared";

const GROUP_ICON: Record<EvidenceGroup, typeof FileText> = { dokumen: FileText, gambar: FileImage, ppt: Presentation, excel: FileSpreadsheet };

export const STILL_PREPARING = "Berkas sebelumnya masih disiapkan. Coba lagi sebentar.";

const NOT_TYPING = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);
const isTyping = (el: EventTarget | null): boolean =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NOT_TYPING.has(el.type)) || (el instanceof HTMLElement && el.isContentEditable);

/** Ctrl+V / Cmd+V berkas saat kursor di atas kotak `box` atau fokus ada di dalamnya. Tempelan lain dibiarkan ke browser. */
export function useEvidencePaste(box: RefObject<HTMLElement | null>, onFiles: (files: File[]) => void) {
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = box.current;
      if (!el || e.defaultPrevented) return;
      const files = clipboardFiles(e.clipboardData);
      const onBox = el.matches(":hover") || el.contains(document.activeElement);
      if (!takesPaste({ onBox, typing: isTyping(e.target), text: e.clipboardData?.getData("text/plain") ?? "", fileCount: files.length })) return;
      e.preventDefault();
      latest.current(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [box]);
}

/** Petunjuk singkat; bagian Ctrl+V hanya tampil di perangkat berkursor. */
export function EvidenceHint() {
  return (
    <>
      Klik untuk pilih berkas
      <span className="hidden [@media(hover:hover)]:inline">, atau arahkan kursor ke sini lalu tekan Ctrl+V (Mac: Cmd+V) untuk menempel gambar</span>
    </>
  );
}

function Thumb({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  const group = groupOfExt(extOf(file.name)) ?? "dokumen";
  useEffect(() => {
    if (group !== "gambar") return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl("");
    };
  }, [file, group]);
  const Icon = GROUP_ICON[group];
  return (
    <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-md border border-line bg-sunken text-ink-2">
      {url ? (
        // HEIC tidak bisa digambar kebanyakan browser: kembali ke ikon.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={`Pratinjau ${file.name}`} onError={() => setUrl("")} className="size-full object-cover" />
      ) : (
        <Icon aria-hidden className="size-5" />
      )}
    </span>
  );
}

const SMALL_BUTTON = "inline-flex min-h-10 items-center rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold hover:border-ink-2 disabled:opacity-50";

/** Satu berkas yang siap diunggah: pratinjau, nama, ukuran, Ganti, Hapus, dan judulnya. */
export function StagedEvidence({
  file,
  title,
  note,
  error,
  disabled,
  locked = disabled,
  accept,
  titleLabel,
  placeholder,
  onTitle,
  onReplace,
  onRemove,
}: {
  file: File;
  title: string;
  note?: string;
  error?: string;
  disabled: boolean;
  /** Kunci Ganti dan Hapus saja, mis. selama berkas disiapkan; judul tetap bisa diketik. */
  locked?: boolean;
  accept: string;
  titleLabel: string;
  placeholder: string;
  onTitle: (title: string) => void;
  onReplace: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <li className="rounded-lg border border-line bg-card p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Thumb file={file} />
        <span className="min-w-28 flex-1">
          <span className="block truncate text-sm font-semibold text-ink" title={file.name}>
            {file.name}
          </span>
          <span className="num block text-xs text-muted">{formatBytes(file.size)}</span>
        </span>
        <span className="flex gap-2">
          <input
            ref={input}
            type="file"
            accept={accept}
            className="sr-only"
            tabIndex={-1}
            aria-label={`Berkas pengganti ${file.name}`}
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) onReplace(picked);
            }}
          />
          <button type="button" disabled={locked} onClick={() => input.current?.click()} aria-label={`Ganti ${file.name}`} className={`${SMALL_BUTTON} text-ink`}>
            Ganti
          </button>
          <button type="button" disabled={locked} onClick={onRemove} aria-label={`Hapus ${file.name}`} className={`${SMALL_BUTTON} text-crit`}>
            Hapus
          </button>
        </span>
      </div>
      <input
        value={title}
        onChange={(e) => onTitle(e.target.value)}
        maxLength={EVIDENCE_TITLE_MAX}
        disabled={disabled}
        aria-label={titleLabel}
        placeholder={placeholder}
        className="mt-2 min-h-11 w-full rounded-lg border border-line-strong bg-card px-3 text-sm text-ink placeholder:text-muted/60"
      />
      {note && !error && <p className="mt-1.5 text-xs text-muted">{note}.</p>}
      {error && <p className="mt-1.5 text-xs font-semibold text-crit">{error}</p>}
    </li>
  );
}
