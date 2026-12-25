import DataUnavailable from "@/components/DataUnavailable";
import QualityBoard from "@/components/QualityBoard";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { loadQuality } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

export default async function Page() {
  let result;
  try {
    result = await loadQuality();
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  return (
    <QualityBoard
      mode={result.mode}
      summary={result.summary}
      unavailableReason={result.unavailableReason}
    />
  );
}
