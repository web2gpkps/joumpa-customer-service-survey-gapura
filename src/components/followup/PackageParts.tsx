import type { PackageSummary } from "@/lib/followup/package-core";

/** Satu kotak per case, diwarnai menurut status. Satu pandangan menunjukkan case mana yang masih menggantung. */
export function ProgressStrip({ marks, tall = false }: { marks: string; tall?: boolean }) {
  const tone: Record<string, string> = {
    p: "bg-warn-mark/45",
    r: "bg-lk5",
    s: "bg-good-mark",
    t: "bg-line-strong",
    x: "bg-crit-wash ring-1 ring-crit-mark/40",
  };
  const label: Record<string, string> = { p: "dalam pemantauan", r: "dalam proses", s: "selesai", t: "tidak perlu tindak lanjut", x: "hilang dari tracker" };
  const count = (c: string) => [...marks].filter((m) => m === c).length;
  return (
    <div
      role="img"
      aria-label={`Kemajuan: ${(["s", "r", "p", "t"] as const).filter(count).map((c) => `${count(c)} ${label[c]}`).join(", ")}`}
      className="grid gap-px"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${tall ? 7 : 5}px, 1fr))` }}
    >
      {[...marks].map((m, i) => (
        <span key={i} className={`${tall ? "h-3.5" : "h-3"} rounded-[1px] ${tone[m] ?? tone.p}`} />
      ))}
    </div>
  );
}

export function packageState(p: PackageSummary): { label: string; cls: string } {
  if (p.total > 0 && p.closed === p.total) return { label: "Selesai", cls: "text-good" };
  if (p.lastUploadAt && p.closed + (p.marks.match(/r/g)?.length ?? 0) > 0) return { label: "Sebagian dibalas", cls: "text-lk5" };
  return { label: "Menunggu balasan", cls: "text-warn" };
}
