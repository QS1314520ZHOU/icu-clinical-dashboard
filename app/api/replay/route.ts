import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError, parseAsOf, parseHour } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** GET /api/replay?hour=20 — 该时刻总览快照（评分按该时刻重算） */
export async function GET(request: NextRequest) {
  try {
    const adapter = getAdapter();
    const asOf = parseAsOf(request.nextUrl.searchParams.get("asOf"));
    if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
    const status = await adapter.status();
    if (status.mode === "real" && !asOf) {
      return badRequest("真实模式回放须传 asOf 绝对时间，禁止用相对小时跨患者截面");
    }
    const maxHour = await adapter.maxHour();
    const hour = parseHour(request.nextUrl.searchParams.get("hour"), 0);
    if (hour === null) return badRequest("hour 必须是非负整数");
    const h = Math.min(hour, maxHour);
    const overview = await adapter.getOverview(asOf ? { asOf } : h);
    const alerts = (await adapter.getAlerts({ asOf: asOf ?? undefined }))
      .filter((a) => asOf ? true : a.hour <= h);
    return NextResponse.json({
      hour: h, maxHour, time: overview.time, asOf: overview.asOf,
      highRisk: overview.highRisk, pendingAlerts: overview.pendingAlerts,
      datasource: overview.datasource,
      items: overview.items.map((item) => ({
        patientId: item.patient.id, bed: item.stay.bed, name: item.patient.name,
        risk: item.snapshot.risk, sofa: item.snapshot.sofa.total,
        sofaComplete: item.snapshot.sofa.complete, qsofa: item.snapshot.qsofa.total,
        hr: item.snapshot.latest.hr ?? null, map: item.snapshot.latest.map ?? null,
        spo2: item.snapshot.latest.spo2 ?? null,
        lactate: item.snapshot.latest.lactate ?? null,
        sepsisTriggered: item.snapshot.sepsis.triggered,
      })),
      alerts: alerts.map((a) => ({
        id: a.id, bed: a.bed, patientName: a.patientName,
        hour: a.hour, title: a.title, level: a.level,
      })),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
