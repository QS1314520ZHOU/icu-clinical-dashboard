import AlertsBoard from "@/components/AlertsBoard";
import DataUnavailable from "@/components/DataUnavailable";
import { getAdapter } from "@/lib/adapters";
import { DatasourceUnavailableError } from "@/lib/datasource";

export const dynamic = "force-dynamic";

export default async function AlertsPage() {
  let alerts;
  try {
    alerts = await getAdapter().getAlerts({});
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  return (
    <div>
      <h1 className="mb-3 text-[18px] font-bold">预警中心</h1>
      <AlertsBoard initial={alerts} />
    </div>
  );
}
