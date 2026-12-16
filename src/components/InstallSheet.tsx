"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const SNOOZE_KEY = "joumpa.install-snoozed";
const WELCOME_KEY = "joumpa.install-welcomed";
const INSTALLED_KEY = "joumpa.install-installed";
const SNOOZE_MS = 14 * 24 * 3600_000;

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
declare global {
  interface Window {
    __installPrompt?: InstallEvent | null;
  }
}

const snoozed = () => {
  try {
    return Date.now() - Number(localStorage.getItem(SNOOZE_KEY) ?? 0) < SNOOZE_MS;
  } catch {
    return false;
  }
};
const welcomed = () => {
  try {
    return localStorage.getItem(WELCOME_KEY) !== null;
  } catch {
    return true;
  }
};
const markWelcomed = () => {
  try {
    localStorage.setItem(WELCOME_KEY, "1");
  } catch {
    /* mode privat: dialog muncul lagi di kunjungan berikut */
  }
};
const markInstalled = () => {
  try {
    localStorage.setItem(INSTALLED_KEY, "1");
    localStorage.removeItem(SNOOZE_KEY);
  } catch {
    /* mode privat: tidak ada yang perlu dipulihkan */
  }
};
/**
 * Browser hanya mengirim `beforeinstallprompt` bila aplikasi BELUM terpasang. Jadi bila event itu tiba padahal
 * dulu pernah terpasang, aplikasinya sudah dihapus: bersihkan semua penanda supaya ajakan tampil lagi seperti baru.
 */
const resetIfUninstalled = () => {
  try {
    if (localStorage.getItem(INSTALLED_KEY) === null) return;
    localStorage.removeItem(INSTALLED_KEY);
    localStorage.removeItem(SNOOZE_KEY);
    localStorage.removeItem(WELCOME_KEY);
  } catch {
    /* abaikan */
  }
};
const standalone = () => window.matchMedia("(display-mode: standalone)").matches;
/** Laptop/PC: penunjuk berupa mouse. HP dan tablet sengaja tidak diajak. */
const isDesktop = () => window.matchMedia("(pointer: fine)").matches && !/android|iphone|ipad|ipod/i.test(navigator.userAgent);

/** Halaman publik (link cabang dan laporan) dibuka orang luar: tidak perlu ajakan pasang. */
const hiddenOn = (path: string) => path.startsWith("/cabang/") || path.startsWith("/p/");

const LaptopIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="5" width="16" height="11" rx="1.5" />
    <path d="M2 20h20" />
  </svg>
);
const CloseIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

/**
 * Ajakan pasang pintasan di laptop (hanya Chrome/Edge di komputer; HP dan tablet tidak ditampilkan).
 * Pintasan JOUMPA CSS muncul di desktop dan menu Start, lalu membuka dashboard di jendela sendiri.
 *
 * Skrip di layout menyimpan dialog pasang bawaan browser (`beforeinstallprompt`) di `window.__installPrompt`.
 * Ajakan hanya tampil bila dialog itu ada. Pertama kali dibuka, dialog sambutan terbuka sendiri (browser melarang
 * dialog bawaan terbuka tanpa klik, jadi tombol Pasang di dalamnya yang memanggilnya). Sesudah ditutup yang tersisa
 * hanya tombol pil di pojok kanan bawah; tombol x menyembunyikannya 14 hari. Bila aplikasi dihapus lalu situs dibuka
 * lagi, ajakan (termasuk dialog sambutan) tampil lagi: lihat `resetIfUninstalled`.
 */
export function InstallSheet() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [welcome, setWelcome] = useState(false);

  useEffect(() => {
    if (!isDesktop() || standalone()) return;
    const show = () => {
      if (!window.__installPrompt) return;
      resetIfUninstalled();
      if (snoozed()) return;
      setOpen(true);
      if (!welcomed()) setWelcome(true);
    };
    // Browser kadang baru memberi dialog pasang beberapa detik setelah halaman dibuka.
    const id = setTimeout(show, 1500);
    const onReady = () => {
      clearTimeout(id);
      show();
    };
    const onDone = () => {
      markInstalled();
      setOpen(false);
      setWelcome(false);
    };
    window.addEventListener("ts:installable", onReady);
    window.addEventListener("appinstalled", onDone);
    return () => {
      clearTimeout(id);
      window.removeEventListener("ts:installable", onReady);
      window.removeEventListener("appinstalled", onDone);
    };
  }, []);

  if (!open || hiddenOn(pathname)) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now()));
    } catch {
      /* mode privat: muncul lagi di kunjungan berikut */
    }
    setOpen(false);
  };
  const closeWelcome = () => {
    markWelcomed();
    setWelcome(false);
  };
  const install = async () => {
    const ev = window.__installPrompt;
    if (!ev) {
      closeWelcome();
      return;
    }
    window.__installPrompt = null; // dialog bawaan hanya boleh dipanggil sekali per kejadian
    try {
      await ev.prompt();
      if ((await ev.userChoice).outcome === "accepted") {
        markInstalled();
        setOpen(false);
      }
    } catch {
      /* browser menolak menampilkan dialog: pintasan tetap bisa dipasang lewat menu browser */
    }
    closeWelcome();
  };

  if (welcome) {
    return (
      <div className="install-modal" onClick={closeWelcome}>
        <section
          className="install-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-title"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeWelcome();
          }}
        >
          <h2 id="install-title">Pasang aplikasi</h2>
          <div className="install-app">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="install-icon" src="/icons/icon-192.png" alt="" width={48} height={48} />
            <div>
              <b>JOUMPA CSS</b>
              <span>{window.location.host}</span>
            </div>
          </div>
          <p>Pasang di laptop supaya JOUMPA CSS terbuka dari ikon di desktop atau menu Start, dalam jendela sendiri.</p>
          <div className="install-dialog-actions">
            <button type="button" className="install-btn" onClick={closeWelcome}>
              Nanti
            </button>
            <button type="button" className="install-btn primary" autoFocus onClick={() => void install()}>
              Pasang
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="install-pill" role="group" aria-label="Pasang aplikasi di laptop">
      <button type="button" className="install-go" onClick={() => void install()}>
        <LaptopIcon />
        <span>Pasang di Desktop</span>
      </button>
      <button type="button" className="install-x" onClick={dismiss} aria-label="Sembunyikan ajakan pasang aplikasi">
        <CloseIcon />
      </button>
    </div>
  );
}
