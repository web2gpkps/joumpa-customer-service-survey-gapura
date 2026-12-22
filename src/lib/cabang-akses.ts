/**
 * Sakelar sementara untuk link akses cabang (/cabang/<kode>).
 * false = cabang tidak boleh mengunduh data dari dashboard utama: tombol Export disembunyikan dan
 * rute /api/cabang-export/<kode> menolak permintaan (403). Ubah ke true untuk membukanya lagi.
 * Tidak memengaruhi menu Tindak Lanjut, paket, maupun export milik admin.
 */
export const CABANG_EXPORT_ENABLED = false;
