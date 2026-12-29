import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, parseAsOf, parsePage, readGuard, unknownParams,
} from "@/lib/api-helpers";
import { inPatientScope } from "@/lib/host-session";
import type { AlertStatus, RiskLevel } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUSES: AlertStatus[] = ["pending", "acknowledged", "ignored", "resolved"];
const LEVELS: RiskLevel[] = ["high", "warn", "watch", "stable"];

/**
 * GET /api/alerts?status=pending&level=high
 * 受保护只读：宿主 alert:read + 科室范围；患者/stay 限定授权只返回范围内预警。
 */
export async function GET(request: NextRequest) {
  const guard = await readGuard(request, "alert:read");
  if (guard instanceof NextResponse) return guard;
  const params = request.nextUrl.searchParams;
  const unknown = unknownParams(params, ["status", "level", "asOf", "page", "size", "sort", "alertId", "patientId"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const sort = params.get("sort") ?? "level";
  if (!["level", "time", "bed"].includes(sort)) {
    return badRequest("sort 必须是 level / time / bed 之一");
  }
  const alertId = params.get("alertId") ?? undefined;
  if (alertId !== undefined && !/^[A-Za-z0-9_.:-]{1,160}$/.test(alertId)) {
    return badRequest("alertId 格式不合法");
  }
  const patientId = params.get("patientId") ?? undefined;
  if (patientId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(patientId)) {
    return badRequest("patientId 格式不合法");
  }
  const status = params.get("status") ?? undefined;
  const level = params.get("level") ?? undefined;
  if (status && !STATUSES.includes(status as AlertStatus)) {
    return badRequest(`status 必须是 ${STATUSES.join(" / ")} 之一`);
  }
  if (level && !LEVELS.includes(level as RiskLevel)) {
    return badRequest(`level 必须是 ${LEVELS.join(" / ")} 之一`);
  }
  const asOf = parseAsOf(params.get("asOf"));
  if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
  const page = parsePage(params.get("page"), 0);
  const size = parsePage(params.get("size"), 100);
  if (page === null || size === null || size < 1 || size > 100) {
    return badRequest("page 必须是非负整数，size 必须是 1–100");
  }
  try {
    const adapter = getAdapter();
    // alertId 直查：深链预警不在首屏分页/筛选内也能定位；
    // 范围过滤仍在服务端执行，范围外与不存在同为未找到
    const fetched = (await adapter.getAlerts({ status, level, asOf: asOf ?? undefined }))
      .filter((a) => inPatientScope(guard.context, a.patientId, a.stayId))
      .filter((a) => !alertId || a.id === alertId)
      .filter((a) => !patientId || a.patientId === patientId);
    const rank = { high: 3, warn: 2, watch: 1, stable: 0 } as const;
    const all = [...fetched].sort((a, b) =>
      sort === "time"
        ? (b.time ?? "").localeCompare(a.time ?? "") || a.id.localeCompare(b.id)
        : sort === "bed"
          ? (a.bed ?? "").localeCompare(b.bed ?? "") || a.id.localeCompare(b.id)
          : rank[b.level] - rank[a.level]
            || (b.time ?? "").localeCompare(a.time ?? "") || a.id.localeCompare(b.id));
    const alerts = all.slice(page * size, page * size + size);
    return NextResponse.json({
      count: alerts.length, total: all.length, page, size, sort,
      asOf: asOf?.toISOString() ?? null,
      alerts, datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
