"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Eye, EyeOff, FileDown, Paperclip, Undo2, X } from "lucide-react";
import { applyReplyAction, deletePackageAction, undoUploadAction } from "@/app/tindak-lanjut/paket-actions";
import type { PackageSummary } from "@/lib/followup/package-core";
import type { FollowupItem, Status } from "@/lib/followup/types";
import { compressEvidence } from "@/lib/followup/evidence-compress";
import { EVIDENCE_RAW_MAX_BYTES, EVIDENCE_TITLE_MAX, PACKAGE_EVIDENCE_EXTS, PACKAGE_EVIDENCE_FILE_BYTES, PACKAGE_EVIDENCE_MAX_FILES, PACKAGE_EVIDENCE_TOTAL_BYTES, PACKAGE_EVIDENCE_TYPES_TEXT, extOf, formatBytes, unsupportedText } from "@/lib/followup/evidence-shared";
import { formatDate } from "@/lib/format";
import { EvidenceHint, STILL_PREPARING, StagedEvidence, useEvidencePaste } from "./EvidenceStaged";
import { ProgressStrip, packageState } from "./PackageParts";
import { PRIORITY_TONE, STATUS_TONE } from "./shared";

/** Pilihan status di menu Remarks: nama di layar, nilai di tracker. */
const REMARK_STATUS: { value: Status; label: string }[] = [
  { value: "Dalam proses", label: "On Progress" },
  { value: "Selesai", label: "Closed" },
];
const EVIDENCE_ACCEPT = PACKAGE_EVIDENCE_EXTS.map((e) => `.${e}`).join(",");

export function PackageDrawer({
  pkg,
  items,
  editable,
  cabang = false,
  onClose,
  onChanged,
  onResult,
  onOpenItem,
}: {
  pkg: PackageSummary;
  items: FollowupItem[];
  editable: boolean;
  /** Akses cabang: boleh mengirim remarks + evidence, tidak boleh membatalkan unggahan atau menghapus paket. */
  cabang?: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  /** Dipanggil setelah Submit berhasil; panel menutup sendiri dan induknya menampilkan keterangan berhasil. */
  onResult: (text: string) => void;
  onOpenItem: (item: FollowupItem) => void;
}) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const cases = useMemo(() => pkg.ids.map((id) => byId.get(id)).filter((x): x is FollowupItem => Boolean(x)), [pkg.ids, byId]);
  const st = packageState(pkg);

  /** Menu Remarks: status sengaja kosong; harus diubah dulu sebelum Submit aktif. */
  const [remStatus, setRemStatus] = useState<"" | Status>("");
  const [remarks, setRemarks] = useState("");
  const [showCases, setShowCases] = useState(false);
  const [evidence, setEvidence] = useState<{ file: File; title: string; note?: string }[]>([]);
  const [compressing, setCompressing] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, start] = useTransition();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const evidenceBytes = evidence.reduce((n, e) => n + e.file.size, 0);
  const evidenceProblem = (() => {
    if (evidence.length > PACKAGE_EVIDENCE_MAX_FILES) return `Evidence maksimal ${PACKAGE_EVIDENCE_MAX_FILES} berkas. Buang yang berlebih.`;
    const bad = evidence.find((e) => !PACKAGE_EVIDENCE_EXTS.includes(extOf(e.file.name)));
    if (bad) return unsupportedText(bad.file.name, PACKAGE_EVIDENCE_TYPES_TEXT);
    const big = evidence.find((e) => e.file.size > PACKAGE_EVIDENCE_FILE_BYTES);
    if (big) return `${big.file.name} (${formatBytes(big.file.size)}) melebihi batas ${formatBytes(PACKAGE_EVIDENCE_FILE_BYTES)} per berkas.`;
    if (evidenceBytes > PACKAGE_EVIDENCE_TOTAL_BYTES) return `Total evidence ${formatBytes(evidenceBytes)} melebihi batas ${formatBytes(PACKAGE_EVIDENCE_TOTAL_BYTES)}.`;
    if (evidence.some((e) => !e.title.trim())) return "Isi keterangan untuk setiap evidence.";
    return "";
  })();

  /** Pilih, tempel, dan ganti berkas lewat satu jalur; jenis, ukuran akhir, dan jumlah diperiksa `evidenceProblem`. */
  const prepareFiles = async (files: File[]) => {
    setMsg(null);
    setCompressing(true);
    const picked: { file: File; title: string; note?: string }[] = [];
    const skipped: string[] = [];
    try {
      for (const f of files) {
        if (f.size > EVIDENCE_RAW_MAX_BYTES) {
          skipped.push(`${f.name} melebihi ${formatBytes(EVIDENCE_RAW_MAX_BYTES)}`);
          continue;
        }
        // Foto dan Word/Excel/PPT bergambar dikecilkan di browser sebelum dikirim (tetap tajam).
        const packed = await compressEvidence(f);
        picked.push({
          file: packed.file,
          title: packed.file.name.replace(/\.[^.]+$/, "").slice(0, EVIDENCE_TITLE_MAX),
          note: packed.changed ? `Dikecilkan dari ${formatBytes(packed.originalSize)}` : undefined,
        });
      }
    } finally {
      setCompressing(false);
    }
    if (skipped.length) setMsg({ tone: "err", text: `Dilewati: ${skipped.join("; ")}.` });
    return picked;
  };

  const addFiles = async (files: File[]) => {
    if (compressing) return setMsg({ tone: "err", text: STILL_PREPARING });
    const picked = await prepareFiles(files);
    setEvidence((cur) => [...cur, ...picked].slice(0, PACKAGE_EVIDENCE_MAX_FILES + 2));
  };

  /**
   * Berkas lama hanya tetap bila penggantinya melebihi batas ukuran awal. Pengganti yang jenis atau ukuran akhirnya salah
   * tetap masuk daftar, dengan alasan dari `evidenceProblem`, dan menahan Submit. Keterangan yang sudah diubah pengguna tetap
   * dipakai. Memakai nomor urut, jadi Ganti dan Hapus harus terkunci selama `compressing`.
   */
  const replaceFile = async (i: number, file: File) => {
    if (compressing) return setMsg({ tone: "err", text: STILL_PREPARING });
    const [next] = await prepareFiles([file]);
    if (!next) return;
    setEvidence((cur) => cur.map((x, k) => (k !== i ? x : { ...next, title: x.title === x.file.name.replace(/\.[^.]+$/, "").slice(0, EVIDENCE_TITLE_MAX) ? next.title : x.title })));
  };

  const evidenceBox = useRef<HTMLDivElement>(null);
  useEvidencePaste(evidenceBox, (files) => {
    if (busy) return;
    addFiles(files);
  });

  const inputReady = remStatus !== "" && remarks.trim().length > 0;

  const form = (withEvidence: boolean): FormData => {
    const f = new FormData();
    f.set("mode", "remarks");
    f.set("status", remStatus);
    f.set("remarks", remarks);
    if (withEvidence) {
      f.set("titles", JSON.stringify(evidence.map((e) => e.title)));
      evidence.forEach((e) => f.append("evidence", e.file));
    }
    return f;
  };

  const apply = () =>
    start(async () => {
      setMsg(null);
      if (!inputReady || evidenceProblem) return setMsg({ tone: "err", text: evidenceProblem || "Pilih status dan isi remarks dulu." });
      let res;
      try {
        res = await applyReplyAction(pkg.code, form(true));
      } catch {
        return setMsg({ tone: "err", text: "Gagal mengirim: koneksi terputus atau berkas terlalu besar untuk server. Periksa koneksi lalu coba lagi." });
      }
      if (!res.ok) return setMsg({ tone: "err", text: `Gagal mengirim: ${res.error}` });
      await onChanged();
      onResult(`Berhasil: ${res.applied} case di paket ${pkg.station} diperbarui${res.evidence ? `, ${res.evidence} evidence dilampirkan` : ""}${res.skipped ? `, ${res.skipped} dilewati` : ""}. ${cabang ? "Case yang sudah selesai dilewati." : "Bila ada yang keliru, buka Kelola lalu pilih Batalkan unggahan terakhir."}`);
      onClose();
    });

  const undo = () =>
    start(async () => {
      setConfirmUndo(false);
      const res = await undoUploadAction(pkg.lastUploadId);
      if (!res.ok) return setMsg({ tone: "err", text: res.error });
      setMsg({ tone: "ok", text: `${res.restored} case dikembalikan${res.skipped ? `; ${res.skipped} dilewati karena sudah diubah lagi sesudah unggahan` : ""}. Evidence yang sudah terlampir tetap ada.` });
      await onChanged();
    });

  const remove = () =>
    start(async () => {
      const res = await deletePackageAction(pkg.code);
      if (!res.ok) {
        setConfirmDelete(false);
        return setMsg({ tone: "err", text: res.error });
      }
      await onChanged();
      onClose();
    });

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Paket ${pkg.station} ${pkg.category}`}>
      <button aria-label="Tutup paket" onClick={onClose} className="absolute inset-0 bg-ink/40" tabIndex={-1} />
      <aside className="relative flex h-full w-full max-w-3xl flex-col bg-page shadow-2xl">
        <header className="border-b border-line bg-card px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="eyebrow">
                {pkg.code} · Survei {formatDate(pkg.from)} sampai {formatDate(pkg.to)}
              </p>
              <h2 className="mt-1 text-lg font-extrabold tracking-tight text-ink">
                Cabang {pkg.station} · {pkg.category}
              </h2>
              <p className="mt-1 text-sm text-ink-2">
                <span className={`font-semibold ${st.cls}`}>{st.label}</span> · <span className="num">{pkg.closed}</span> dari <span className="num">{pkg.total}</span> case selesai
                {pkg.overdue > 0 && <span className="font-semibold text-crit"> · {pkg.overdue} lewat batas tindak lanjut</span>}
              </p>
            </div>
            <button ref={closeRef} onClick={onClose} aria-label="Tutup" className="grid size-10 shrink-0 place-items-center rounded-lg border border-line-strong bg-card hover:border-ink-2">
              <X aria-hidden className="size-4" />
            </button>
          </div>
          <div className="mt-3">
            <ProgressStrip marks={pkg.marks} tall />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href={`/api/tindak-lanjut/paket/${pkg.code}/pdf`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2">
              <FileDown aria-hidden className="size-4" /> Laporan PDF
            </a>
            <a href={`/api/tindak-lanjut/paket/${pkg.code}/word`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2">
              <FileDown aria-hidden className="size-4" /> Form balasan Word
            </a>
            <a href={`/api/tindak-lanjut/paket/${pkg.code}/excel`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2">
              <FileDown aria-hidden className="size-4" /> Form balasan Excel
            </a>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <CasesCarousel cases={cases} open={showCases} onToggle={() => setShowCases((v) => !v)} onOpenItem={onOpenItem} />
          {(editable || cabang) && (
            <section aria-label="Unggah balasan cabang" className="card mt-5 p-5">
              <h3 className="text-base font-extrabold tracking-tight text-ink">Unggah balasan cabang</h3>
              <p className="mt-1 text-sm text-muted">Satu kali kirim memperbarui semua case di paket ini.</p>

              <p className="mt-2 text-xs text-muted">Tulis remarks, lampirkan evidence bila ada, lalu pilih status di bawah. Seluruh case di paket ini ikut berubah status dan tindakannya.</p>
              <div className="mt-3 grid gap-3">
                <label className="block">
                  <span className="text-xs font-semibold text-ink-2">Remarks (wajib)</span>
                  <textarea
                    value={remarks}
                    maxLength={2000}
                    rows={4}
                    onChange={(e) => {
                      setRemarks(e.target.value);
                      setMsg(null);
                    }}
                    placeholder="Tindakan yang dilakukan cabang untuk case di paket ini"
                    className="mt-1 w-full rounded-lg border border-line-strong bg-card p-3 text-sm"
                  />
                </label>
              </div>

              <div className="mt-4 border-t border-line pt-4">
                <div ref={evidenceBox} className="rounded-lg border border-line-strong bg-sunken px-4 pb-4 focus-within:border-brand hover:border-brand">
                  <label className="flex min-h-20 cursor-pointer items-center gap-3 py-3 text-ink-2">
                    <Paperclip aria-hidden className="size-5 shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">Lampirkan evidence (opsional)</span>
                      <span className="mt-0.5 block text-xs text-muted">
                        <EvidenceHint />
                      </span>
                    </span>
                    <input
                      type="file"
                      multiple
                      className="sr-only"
                      accept={EVIDENCE_ACCEPT}
                      disabled={busy}
                      onClick={(e) => {
                        // Tidak dimatikan (disabled) selama berkas disiapkan supaya fokus, dan tempel lewat papan ketik, tidak hilang.
                        if (compressing) e.preventDefault();
                      }}
                      onChange={(e) => {
                        const chosen = [...(e.target.files ?? [])];
                        e.target.value = "";
                        addFiles(chosen);
                      }}
                    />
                  </label>
                  <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                    <li>
                      Bisa {PACKAGE_EVIDENCE_TYPES_TEXT}. Foto dan dokumen bergambar dikecilkan otomatis (tetap tajam).
                    </li>
                    <li>
                      Maksimal <span className="num font-semibold text-ink-2">{PACKAGE_EVIDENCE_MAX_FILES}</span> berkas, tiap berkas maksimal <span className="num font-semibold text-ink-2">{formatBytes(PACKAGE_EVIDENCE_FILE_BYTES)}</span>, total maksimal <span className="num font-semibold text-ink-2">{formatBytes(PACKAGE_EVIDENCE_TOTAL_BYTES).replace(".", ",")}</span>.
                    </li>
                  </ul>
                  {evidence.length > 0 && (
                    <ul className="mt-3 space-y-3">
                      {evidence.map((e, i) => (
                        <StagedEvidence
                          key={`${e.file.name}${i}`}
                          file={e.file}
                          title={e.title}
                          note={e.note}
                          disabled={busy}
                          locked={busy || compressing}
                          accept={EVIDENCE_ACCEPT}
                          titleLabel={`Keterangan evidence ${e.file.name}`}
                          placeholder="Jelaskan evidence ini"
                          onTitle={(title) => setEvidence((cur) => cur.map((x, k) => (k === i ? { ...x, title } : x)))}
                          onReplace={(file) => replaceFile(i, file)}
                          onRemove={() => setEvidence((cur) => cur.filter((_, k) => k !== i))}
                        />
                      ))}
                    </ul>
                  )}
                  {compressing && <p role="status" className="mt-2 text-xs font-semibold text-ink-2">Menyiapkan berkas…</p>}
                  {evidenceProblem && <p role="alert" className="mt-2 text-xs font-semibold text-crit">{evidenceProblem}</p>}
                </div>
              </div>

              <div className="mt-4 border-t border-line pt-3">
                <label className="block sm:max-w-xs">
                  <span className="text-xs font-semibold text-ink-2">Update status (wajib dipilih)</span>
                  <select
                    value={remStatus}
                    onChange={(e) => {
                      setRemStatus(e.target.value as "" | Status);
                      setMsg(null);
                    }}
                    className="select mt-1"
                  >
                    <option value="">Pilih status…</option>
                    {REMARK_STATUS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="mt-2 text-xs text-muted">
                  Berlaku untuk <span className="num font-semibold text-ink-2">{pkg.ids.length}</span> case dalam paket ini. {cabang ? "Remarks ditambahkan di bawah tindakan yang sudah ada; case yang sudah selesai dilewati." : "Bila keliru, gunakan Batalkan unggahan."}
                </p>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button onClick={apply} disabled={!inputReady || busy || compressing || Boolean(evidenceProblem)} className="inline-flex min-h-10 items-center rounded-lg bg-brand px-5 text-sm font-semibold text-white hover:bg-brand-deep disabled:opacity-50">
                  {busy ? "Mengirim…" : "Submit"}
                </button>
                {!inputReady && <span className="text-xs text-muted">{remarks.trim() === "" && remStatus === "" ? "Isi remarks dan pilih status dulu." : remarks.trim() === "" ? "Isi remarks dulu." : "Pilih status dulu (On Progress atau Closed)."}</span>}
              </div>

              {msg && (
                <p role="status" className={`mt-3 rounded-lg px-4 py-2.5 text-sm ${msg.tone === "ok" ? "bg-good-wash text-good" : "bg-crit-wash text-crit"}`}>
                  {msg.text}
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                {!editable ? null : pkg.undoable ? (
                  confirmUndo ? (
                    <>
                      <span className="text-sm text-ink-2">Kembalikan semua case dari unggahan terakhir?</span>
                      <button onClick={undo} disabled={busy} className="min-h-9 rounded-lg bg-crit px-3 text-sm font-semibold text-white disabled:opacity-50">Ya, batalkan</button>
                      <button onClick={() => setConfirmUndo(false)} className="min-h-9 rounded-lg border border-line-strong px-3 text-sm font-semibold">Tidak</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirmUndo(true)} disabled={busy} className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2">
                      <Undo2 aria-hidden className="size-4" /> Batalkan unggahan terakhir
                    </button>
                  )
                ) : (
                  !pkg.lastUploadId &&
                  (confirmDelete ? (
                    <>
                      <span className="text-sm text-ink-2">Hapus paket ini? Case tidak ikut terhapus.</span>
                      <button onClick={remove} disabled={busy} className="min-h-9 rounded-lg bg-crit px-3 text-sm font-semibold text-white disabled:opacity-50">Ya, hapus paket</button>
                      <button onClick={() => setConfirmDelete(false)} className="min-h-9 rounded-lg border border-line-strong px-3 text-sm font-semibold">Tidak</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirmDelete(true)} className="min-h-9 rounded-lg px-3 text-sm font-semibold text-crit hover:bg-crit-wash">Hapus paket</button>
                  ))
                )}
                {pkg.lastUploadAt && <span className="ml-auto text-xs text-muted">Unggahan terakhir {formatDate(pkg.lastUploadAt.slice(0, 10))}</span>}
              </div>
            </section>
          )}

        </div>
      </aside>
    </div>
  );
}

/** "Case dalam paket": bawaan tersembunyi; saat dibuka, daftar B2C dan B2B dipisah dan masing-masing digeser ke kanan dengan tombol Sebelumnya/Berikutnya. */
function CasesCarousel({ cases, open, onToggle, onOpenItem }: { cases: FollowupItem[]; open: boolean; onToggle: () => void; onOpenItem: (item: FollowupItem) => void }) {
  const groups = [
    { key: "B2C", label: "B2C", list: cases.filter((c) => c.segment === "b2c") },
    { key: "B2B", label: "B2B", list: cases.filter((c) => c.segment === "b2b") },
  ].filter((g) => g.list.length > 0);
  return (
    <section aria-label="Daftar case dalam paket" className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-extrabold tracking-tight text-ink">
          Case dalam paket <span className="num text-sm font-semibold text-muted">({cases.length})</span>
        </h3>
        <button onClick={onToggle} aria-expanded={open} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 text-sm font-semibold text-ink hover:border-ink-2">
          {open ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
          {open ? "Sembunyikan" : "Lihat"}
        </button>
      </div>
      {!open ? (
        <p className="mt-1 text-sm text-muted">Disembunyikan. Klik Lihat untuk melihat {cases.length} case yang ada di paket ini.</p>
      ) : cases.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Tidak ada case di paket ini.</p>
      ) : (
        groups.map((g) => <CaseTrack key={g.key} label={g.label} list={g.list} onOpenItem={onOpenItem} />)
      )}
    </section>
  );
}

function CaseTrack({ label, list, onOpenItem }: { label: string; list: FollowupItem[]; onOpenItem: (item: FollowupItem) => void }) {
  const track = useRef<HTMLUListElement>(null);
  const scroll = (dir: 1 | -1) => {
    const el = track.current;
    if (el) el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.85), behavior: "smooth" });
  };
  return (
    <div className="mt-4 border-t border-line pt-3 first-of-type:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-ink">
          {label} <span className="num font-semibold text-muted">({list.length})</span>
        </h4>
        {list.length > 1 && (
          <div className="flex items-center gap-2">
            <button onClick={() => scroll(-1)} aria-label={`Case ${label} sebelumnya`} className="grid size-10 place-items-center rounded-lg border border-line-strong bg-card hover:border-ink-2">
              <ChevronLeft aria-hidden className="size-4" />
            </button>
            <button onClick={() => scroll(1)} aria-label={`Case ${label} berikutnya`} className="grid size-10 place-items-center rounded-lg border border-line-strong bg-card hover:border-ink-2">
              <ChevronRight aria-hidden className="size-4" />
            </button>
          </div>
        )}
      </div>
      <ul ref={track} className="mt-2 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth pb-2">
        {list.map((c, n) => (
          <li key={c.id} className="w-72 shrink-0 snap-start">
            <button onClick={() => onOpenItem(c)} className="flex h-full w-full flex-col rounded-lg border border-line bg-card p-3 text-left transition-colors hover:border-ink-2">
              <span className="flex items-center gap-2">
                <span className="num font-mono text-[11px] font-semibold text-muted">{n + 1}</span>
                <span className={`h-4 w-1.5 shrink-0 rounded-full ${PRIORITY_TONE[c.priority]?.mark ?? "bg-line-strong"}`} aria-hidden />
                <span className="min-w-0 truncate font-mono text-[13px] font-semibold text-ink">{c.id}</span>
                <span className="ml-auto shrink-0 text-xs text-muted">{formatDate(c.date)}</span>
              </span>
              <span className="mt-2 line-clamp-3 text-sm leading-snug text-ink-2">{c.summary || c.quote || "Tanpa ringkasan"}</span>
              {c.action.trim() && (
                <span className="mt-2 line-clamp-2 border-t border-line pt-2 text-xs text-muted">
                  <span className="font-semibold text-ink-2">Tindakan:</span> {c.action}
                </span>
              )}
              <span className={`mt-auto flex items-center gap-2 pt-2 text-xs font-semibold ${STATUS_TONE[c.status].text}`}>
                <span className={`size-2 rounded-full ${STATUS_TONE[c.status].dot}`} aria-hidden />
                {c.status}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
