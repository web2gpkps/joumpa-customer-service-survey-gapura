import { installPreviewGuard, previewOn } from "./lib/preview";

export function register(): void {
  if (!previewOn()) return;
  installPreviewGuard();
  console.log("MODE PRATINJAU ATURAN BARU: tidak ada data yang ditulis.");
}
