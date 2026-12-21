"use client";

import { useMemo, useState } from "react";
import { ListChecks, Search } from "lucide-react";
import { masukTindakLanjut } from "@/app/cabang/[kode]/actions";
import { Modal } from "./ScopePicker";

/**
 * Pemilih cabang untuk menu Tindak Lanjut di halaman akses cabang: cari, pilih SATU cabang, lalu buka.
 * Sesi yang dibuat hanya menampilkan data cabang itu (dibatasi di server, bukan hanya di layar).
 */
export function StationPickDialog({
  open,
  onClose,
  branchCode,
  stations,
}: {
  open: boolean;
  onClose: () => void;
  branchCode: string;
  stations: { code: string; name: string }[];
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? stations.filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)) : stations;
  }, [stations, query]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Pilih cabang Tindak Lanjut"
      description="Pilih satu cabang. Menu Tindak Lanjut hanya menampilkan data cabang yang dipilih."
      footer={
        <form action={masukTindakLanjut.bind(null, branchCode)} className="flex justify-end gap-2">
          <input type="hidden" name="station" value={picked} />
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-card px-4 text-sm font-semibold hover:border-ink-2"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={!picked}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-crit px-4 text-sm font-semibold text-white hover:bg-crit/85 disabled:opacity-60"
          >
            <ListChecks aria-hidden className="size-4" /> {picked ? `Buka Tindak Lanjut ${picked}` : "Pilih cabang dulu"}
          </button>
        </form>
      }
    >
      <label className="relative block">
        <span className="sr-only">Cari cabang</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
        <input
          autoFocus
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ketik kode atau nama cabang, mis. DPS"
          className="min-h-11 w-full rounded-lg border border-line-strong bg-card pr-3 pl-9 text-sm"
        />
      </label>
      <div role="radiogroup" aria-label="Cabang" className="mt-3 grid max-h-[50vh] gap-1.5 overflow-y-auto pr-1">
        {shown.length === 0 && <p className="py-4 text-center text-sm text-muted">Cabang tidak ditemukan.</p>}
        {shown.map((s) => (
          <button
            key={s.code}
            type="button"
            role="radio"
            aria-checked={picked === s.code}
            onClick={() => setPicked(s.code)}
            className={`flex min-h-11 items-center gap-3 rounded-lg border px-3 text-left text-sm ${
              picked === s.code ? "border-crit bg-crit-wash font-semibold text-crit" : "border-line-strong bg-card hover:border-ink-2"
            }`}
          >
            <span className="num w-10 shrink-0 font-bold">{s.code}</span>
            <span className="min-w-0 truncate">{s.name}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
