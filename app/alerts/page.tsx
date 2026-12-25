import AlertsBoard from "@/components/AlertsBoard";
import DataUnavailable from "@/components/DataUnavailable";
import { getAdapter } from "@/lib/adapters";
import { dataMode, DatasourceUnavailableError } from "@/lib/datasource";

export const dynamic = "force-dynamic";

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ patientId?: string; alertId?: string; patient?: string }>;
}) {
  const params = await searchParams;
  let alerts;
  let asOfTime: string | null = null;
  try {
    const adapter = getAdapter();
    alerts = await adapter.getAlerts({});
    const overview = await adapter.getOverview();
    asOfTime = overview.asOf ?? overview.time;
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  return (
    <div>
      <h1 className="mb-3 text-[18px] font-bold">预警中心</h1>
      <AlertsBoard
        initial={alerts}
        initialPatientId={params.patientId ?? params.patient ?? null}
        initialAlertId={params.alertId ?? null}
        mode={dataMode() === "real" ? "real" : "demo"}
        asOfTime={asOfTime}
      />
    </div>
  );
}
