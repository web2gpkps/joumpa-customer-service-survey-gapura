import { Dashboard } from "@/components/Dashboard";
import { LoadError } from "@/components/LoadError";
import { shareAccess } from "@/lib/admin";
import { getDashboardData, toClientData } from "@/lib/sheets";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  // Bagikan dan Share Akses Cabang: tersembunyi untuk Bu Agatha, terkunci PIN untuk admin dashboard.
  const share = await shareAccess();
  try {
    const data = await getDashboardData();
    return <Dashboard data={toClientData(data)} initialTab={tab === "b2b" ? "b2b" : "b2c"} shareAccess={share} />;
  } catch (err) {
    console.error("Gagal memuat data dashboard:", err);
    return <LoadError message={err instanceof Error ? err.message : String(err)} />;
  }
}
