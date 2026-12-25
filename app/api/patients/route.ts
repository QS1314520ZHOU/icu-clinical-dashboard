import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, parseAsOf, parseHour, parsePage, unknownParams,
} from "@/lib/api-helpers";
import { METRICS, type RiskLevel } from "@/lib/types";

export const dynamic = "force-dynamic";

const RISKS: RiskLevel[] = ["high", "warn", "watch", "stable"];
const SORTS = ["risk", "sofa", "bed"];

/** GET /api/patients?risk=&sort=risk|sofa|bed&hour=47|asOf=ISO&page=0&size=20 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const unknown = unknownParams(params, ["risk", "sort", "hour", "asOf", "page", "size"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  if (params.has("hour") && params.has("asOf")) {
    return badRequest("hour 与 asOf 不能同时传，请只传其一");
  }
  const risk = params.get("risk");
  const sort = params.get("sort") ?? "risk";
  if (risk && !RISKS.includes(risk as RiskLevel)) {
    return badRequest(`risk 必须是 ${RISKS.join(" / ")} 之一`);
  }
  if (!SORTS.includes(sort)) return badRequest(`sort 必须是 ${SORTS.join(" / ")} 之一`);

  const asOf = parseAsOf(params.get("asOf"));
  if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
  const page = parsePage(params.get("page"), 0);
  const size = parsePage(params.get("size"), 100);
  if (page === null || size === null || size < 1 || size > 100) {
    return badRequest("page 必须是非负整数，size 必须是 1–100");
  }
  try {
    const adapter = getAdapter();
    const maxHour = await adapter.maxHour();
    const hour = parseHour(params.get("hour"), maxHour);
    if (hour === null) return badRequest("hour 必须是非负整数");
    const overview = await adapter.getOverview(
      asOf ? { asOf } : Math.min(hour, maxHour),
    );
    let items = overview.items;
    if (risk) items = items.filter((i) => i.snapshot.risk === risk);
    if (sort === "sofa") items = [...items].sort((a, b) => b.snapshot.sofa.total - a.snapshot.sofa.total || (a.stay.bed ?? "").localeCompare(b.stay.bed ?? "") || a.patient.id.localeCompare(b.patient.id));
    if (sort === "bed") items = [...items].sort((a, b) => (a.stay.bed ?? "").localeCompare(b.stay.bed ?? "") || a.patient.id.localeCompare(b.patient.id));

    const total = items.length;
    items = items.slice(page * size, page * size + size);
    return NextResponse.json({
      hour: overview.hour, maxHour, time: overview.time, asOf: overview.asOf,
      page, size, total,
      dataQuality: overview.dataQuality, modelStatus: overview.modelStatus,
      wardPriority: overview.wardPriority,
      totalBeds: overview.totalBeds, occupied: overview.occupied,
      highRisk: overview.highRisk, pendingAlerts: overview.pendingAlerts,
      datasource: overview.datasource,
      units: Object.fromEntries(Object.values(METRICS).map((m) => [m.code, m.unit])),
      patients: items.map((item) => ({
        id: item.patient.id, name: item.patient.name, age: item.patient.age,
        sex: item.patient.sex, diagnosis: item.patient.diagnosis,
        mrn: item.patient.mrn ?? null, bedDoctor: item.patient.bedDoctor ?? null,
        bed: item.stay.bed, admitTime: item.stay.admitTime, losDays: item.losDays,
        tags: item.tags,
        risk: item.snapshot.risk, riskUncertain: item.snapshot.riskDetail.uncertain,
        sofa: item.snapshot.sofa.total, sofaComplete: item.snapshot.sofa.complete,
        qsofa: item.snapshot.qsofa.total,
        sepsisTriggered: item.snapshot.sepsis.triggered,
        earlyWarning: item.snapshot.earlyWarning,
        staleMetrics: item.snapshot.staleMetrics,
        vitals: item.snapshot.latest, window: item.snapshot.window,
        latestAlert: item.latestAlert
          ? { id: item.latestAlert.id, title: item.latestAlert.title, level: item.latestAlert.level, hour: item.latestAlert.hour }
          : null,
      })),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
