import DataUnavailable from "@/components/DataUnavailable";
import DepartmentBoard from "@/components/DepartmentBoard";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { loadDepartment } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

export default async function Page() {
  let result;
  try {
    result = await loadDepartment();
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  return (
    <DepartmentBoard
      stats={result.stats}
      qualityTrend={result.qualityTrend}
      qualityTrendLabel={result.qualityTrendLabel}
    />
  );
}
