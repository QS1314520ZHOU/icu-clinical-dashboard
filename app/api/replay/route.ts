import { NextRequest, NextResponse } from "next/server";
import { getAlerts, getOverview, LATEST_HOUR } from "@/lib/repository";

export const dynamic = "force-dynamic";

/** GET /api/replay?hour=20 — 该时刻总览快照（评分按该时刻重算） */
export async function GET(request: NextRequest) {
  const hour = Math.max(
    0,
    Math.min(LATEST_HOUR, Number(request.nextUrl.searchParams.get("hour") ?? 0) || 0),
  );
  const overview = getOverview(hour);
  const alerts = getAlerts().filter((a) => a.hour <= hour);
  return NextResponse.json({
    hour,
    maxHour: LATEST_HOUR,
    time: overview.time,
    highRisk: overview.highRisk,
    pendingAlerts: overview.pendingAlerts,
    items: overview.items.map((item) => ({
      patientId: item.patient.id,
      bed: item.stay.bed,
      name: item.patient.name,
      risk: item.snapshot.risk,
      sofa: item.snapshot.sofa.total,
      sofaComplete: item.snapshot.sofa.complete,
      qsofa: item.snapshot.qsofa.total,
      hr: item.snapshot.latest.hr ?? null,
      map: item.snapshot.latest.map ?? null,
      spo2: item.snapshot.latest.spo2 ?? null,
      lactate: item.snapshot.latest.lactate ?? null,
      sepsisTriggered: item.snapshot.sepsis.triggered,
    })),
    alerts: alerts.map((a) => ({
      id: a.id, bed: a.bed, patientName: a.patientName,
      hour: a.hour, title: a.title, level: a.level,
    })),
  });
}
