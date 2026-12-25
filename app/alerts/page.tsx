import AlertsBoard from "@/components/AlertsBoard";
import { getAlerts } from "@/lib/repository";

export const dynamic = "force-dynamic";

export default function AlertsPage() {
  return (
    <div>
      <h1 className="mb-3 text-[18px] font-bold">预警中心</h1>
      <AlertsBoard initial={getAlerts()} />
    </div>
  );
}
