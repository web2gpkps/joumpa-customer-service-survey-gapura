"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { unlockShare } from "@/app/actions";
import { Modal } from "./ScopePicker";

export type ShareTarget = "share" | "branch";

/** PIN untuk membuka Bagikan dan Share Akses Cabang. PIN diperiksa di server; sesudah benar, akses terbuka 30 menit. */
export function ShareLockDialog({
  target,
  onClose,
  onUnlocked,
}: {
  target: ShareTarget | null;
  onClose: () => void;
  onUnlocked: (target: ShareTarget) => void;
}) {
  const [pin, setPin] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target) {
      setPin("");
      setError("");
      setShow(false);
    }
  }, [target]);

  const submit = async () => {
    if (!target || !pin.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await unlockShare(pin);
      if (res.ok) onUnlocked(target);
      else setError(res.error ?? "PIN salah.");
    } catch {
      setError("Gagal memeriksa PIN. Coba lagi.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={target === "branch" ? "Share Akses Cabang terkunci" : "Bagikan terkunci"}
      description="Masukkan PIN admin untuk membuka. Setelah benar, akses terbuka selama 30 menit."
      footer={
        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-card px-4 text-sm font-semibold hover:border-ink-2"
          >
            Batal
          </button>
          <button
            onClick={submit}
            disabled={busy || !pin.trim()}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-ink px-4 text-sm font-semibold text-white hover:bg-ink-2 disabled:opacity-60"
          >
            <Lock aria-hidden className="size-4" /> {busy ? "Memeriksa…" : "Buka"}
          </button>
        </div>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="grid gap-2"
      >
        <label htmlFor="share-pin" className="eyebrow">
          PIN
        </label>
        <div className="flex gap-2">
          <input
            id="share-pin"
            autoFocus
            autoComplete="off"
            type={show ? "text" : "password"}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            maxLength={200}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line-strong bg-card px-3 text-sm"
          />
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Sembunyikan PIN" : "Lihat PIN"}
            className="inline-flex min-h-11 w-11 items-center justify-center rounded-lg border border-line-strong bg-card hover:border-ink-2"
          >
            {show ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-xs font-semibold text-crit">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
