/** CSV aman dibuka di Excel: sel yang diawali =,+,-,@ tidak dijalankan sebagai rumus. */
export const toCsv = (rows) =>
  "\ufeff" + rows.map((r) => r.map((v) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
