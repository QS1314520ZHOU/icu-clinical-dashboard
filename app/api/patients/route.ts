import { NextRequest, NextResponse } from "next/server";
import { getOverview, LATEST_HOUR } from "@/lib/repository";
import { METRICS } from "@/lib/types";

export const dynamic = "force-dynamic";

/** GET /api/patients?risk=high&sort=risk|sofa|bed&hour=47 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const hour = Math.max(0, Math.min(LATEST_HOUR, Number(params.get("hour") ?? LATEST_HOUR) || 0));
  const risk = params.get("risk");
  const sort = params.get("sort") ?? "risk";

  const overview = getOverview(hour);
  let items = overview.items;
  if (risk) items = items.filter((i) => i.snapshot.risk === risk);
  if (sort === "sofa") items = [...items].sort((a, b) => b.snapshot.sofa.total - a.snapshot.sofa.total);
  if (sort === "bed") items = [...items].sort((a, b) => a.stay.bed.localeCompare(b.stay.bed));

  return NextResponse.json({
    hour: overview.hour,
    time: overview.time,
    totalBeds: overview.totalBeds,
    occupied: overview.occupied,
    highRisk: overview.highRisk,
    pendingAlerts: overview.pendingAlerts,
    dataSource: "seed（模拟演示数据）",
    units: Object.fromEntries(Object.values(METRICS).map((m) => [m.code, m.unit])),
    patients: items.map((item) => ({
      id: item.patient.id,
      name: item.patient.name,
      age: item.patient.age,
      sex: item.patient.sex,
      diagnosis: item.patient.diagnosis,
      bed: item.stay.bed,
      losDays: item.losDays,
      risk: item.snapshot.risk,
      sofa: item.snapshot.sofa.total,
      sofaComplete: item.snapshot.sofa.complete,
      qsofa: item.snapshot.qsofa.total,
      sepsisTriggered: item.snapshot.sepsis.triggered,
      vitals: item.snapshot.latest,
      window: item.snapshot.window,
      latestAlert: item.latestAlert
        ? { id: item.latestAlert.id, title: item.latestAlert.title, level: item.latestAlert.level, hour: item.latestAlert.hour }
        : null,
    })),
  });
}
