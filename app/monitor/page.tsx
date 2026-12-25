import DataUnavailable from "@/components/DataUnavailable";
import MonitorBoard from "@/components/MonitorBoard";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { loadSelected } from "@/lib/platform-data";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: { searchParams: Promise<{ patient?: string }> }) {
  const { patient } = await searchParams;
  let bundle;
  try {
    bundle = await loadSelected(patient);
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  return <MonitorBoard bundle={bundle} />;
}
