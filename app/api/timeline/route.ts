import { NextRequest, NextResponse } from "next/server";
import {
  badRequest, handleAdapterError, parseAsOf, parsePage, readGuard, scopeGuard,
  unknownParams,
} from "@/lib/api-helpers";
import { loadPatient } from "@/lib/platform-data";
import {
  TIMELINE_CATEGORY_LABEL, buildTimelineEvents, filterTimelineEvents,
  type TimelineCategory,
} from "@/lib/timeline-events";

export const dynamic = "force-dynamic";

const CATEGORIES = Object.keys(TIMELINE_CATEGORY_LABEL) as TimelineCategory[];

/**
 * GET /api/timeline?patient=p01&category=alert,infection
 *   &fromHour=0&toHour=47（演示）或 &from=ISO&to=ISO（真实）
 * 统一事件时间轴，保留原始时间与来源；参数不合法 400，患者不存在 404。
 * 受保护只读：宿主 page:read + 科室/患者/stay 范围，实际 stay 复核。
 */
export async function GET(request: NextRequest) {
  const guard = await readGuard(request, "page:read");
  if (guard instanceof NextResponse) return guard;
  const params = request.nextUrl.searchParams;
  const unknown = unknownParams(params,
    ["patient", "category", "fromHour", "toHour", "from", "to", "page", "size"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const page = parsePage(params.get("page"), 0);
  const size = parsePage(params.get("size"), 500);
  if (page === null || size === null || size < 1 || size > 2000) {
    return badRequest("page 必须是非负整数，size 必须是 1–2000");
  }
  const patientId = params.get("patient");
  if (!patientId || !/^[A-Za-z0-9_-]{1,64}$/.test(patientId)) {
    return badRequest("patient 参数必填且须为合法患者 id");
  }
  const categoryParam = params.get("category");
  const categories = categoryParam
    ? categoryParam.split(",").map((c) => c.trim()).filter(Boolean)
    : null;
  if (categories && categories.some((c) => !CATEGORIES.includes(c as TimelineCategory))) {
    return badRequest(`category 必须是 ${CATEGORIES.join(" / ")} 的逗号组合`);
  }
  const parseHour = (raw: string | null): number | null | "invalid" => {
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : "invalid";
  };
  const fromHour = parseHour(params.get("fromHour"));
  const toHour = parseHour(params.get("toHour"));
  if (fromHour === "invalid" || toHour === "invalid") {
    return badRequest("fromHour/toHour 必须是非负数");
  }
  if (fromHour !== null && toHour !== null && fromHour > toHour) {
    return badRequest("fromHour 不得大于 toHour");
  }
  const from = parseAsOf(params.get("from"));
  const to = parseAsOf(params.get("to"));
  if (from === "invalid" || to === "invalid") {
    return badRequest("from/to 必须是合法 ISO 时间");
  }
  if (from && to && from.getTime() > to.getTime()) {
    return badRequest("from 不得晚于 to");
  }
  const scope = scopeGuard(guard.context, patientId);
  if (scope) return scope;
  try {
    const bundle = await loadPatient(patientId, guard.context.stayId ?? undefined);
    if (!bundle) {
      return NextResponse.json({ error: "患者不存在", code: "not_found" }, { status: 404 });
    }
    const { detail, workspace, mode } = bundle;
    const actualScope = scopeGuard(guard.context, detail.patient.id, detail.stay.id);
    if (actualScope) return actualScope;
    const snapshotMs = new Date(detail.snapshot.time).getTime();
    const events = buildTimelineEvents({
      mode,
      admitTime: detail.stay.admitTime,
      bed: detail.stay.bed,
      diagnosis: detail.patient.diagnosis,
      snapshotHour: detail.snapshot.hour,
      snapshotTime: detail.snapshot.time,
      hourToTime: (hour) => Number.isFinite(snapshotMs)
        ? new Date(snapshotMs - (detail.snapshot.hour - hour) * 3600_000).toISOString()
        : null,
      series: detail.series,
      interventions: detail.interventions,
      medications: workspace.medications,
      exams: workspace.exams,
      alerts: detail.alerts,
      scoreHistory: detail.scoreHistory,
    });
    const visible = filterTimelineEvents(events, {
      categories: categories as TimelineCategory[] | null,
      fromHour, toHour, fromTime: from, toTime: to,
    });
    return NextResponse.json({
      mode,
      patient: {
        id: detail.patient.id, bed: detail.stay.bed, name: detail.patient.name,
      },
      snapshotHour: detail.snapshot.hour,
      snapshotTime: detail.snapshot.time,
      count: Math.min(size, Math.max(0, visible.length - page * size)),
      total: visible.length,
      totalEvents: events.length,
      page, size,
      events: visible.slice(page * size, page * size + size),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
