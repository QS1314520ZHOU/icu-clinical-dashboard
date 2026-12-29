import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, parseAsOf, parseHour, parsePage, readGuard,
  scopeGuard, unknownParams,
} from "@/lib/api-helpers";
import { METRICS } from "@/lib/types";
import type { Granularity } from "@/lib/repository";

export const dynamic = "force-dynamic";

const GRANULARITIES: Granularity[] = ["hour", "2h", "6h"];

/**
 * GET /api/patients/[id]/observations?code=map&from=0&to=47&granularity=hour|2h|6h
 * 受保护只读：宿主 page:read + 科室/患者/stay 范围；
 * stay 限定授权未传 stay 时强制落到授权 stay。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guard = await readGuard(request, "page:read", { patientId: id });
  if (guard instanceof NextResponse) return guard;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return badRequest("患者 id 不合法");
  const query = request.nextUrl.searchParams;
  const unknown = unknownParams(query,
    ["code", "from", "to", "granularity", "fromTime", "toTime", "page", "size", "stay"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const page = parsePage(query.get("page"), 0);
  const size = parsePage(query.get("size"), 500);
  if (page === null || size === null || size < 1 || size > 2000) {
    return badRequest("page 必须是非负整数，size 必须是 1–2000");
  }
  const code = query.get("code") ?? undefined;
  const granularity = (query.get("granularity") ?? "hour") as Granularity;
  if (code && !(code in METRICS)) return badRequest(`code 不是已知指标：${code}`);
  if (!GRANULARITIES.includes(granularity)) {
    return badRequest(`granularity 必须是 ${GRANULARITIES.join(" / ")} 之一`);
  }
  try {
    const adapter = getAdapter();
    const maxHour = await adapter.maxHour();
    const from = parseHour(query.get("from"), 0);
    const to = parseHour(query.get("to"), maxHour);
    if (from === null || to === null) return badRequest("from/to 必须是非负整数");
    if (from > to) return badRequest("from 不能大于 to");
    const fromTime = parseAsOf(query.get("fromTime"));
    const toTime = parseAsOf(query.get("toTime"));
    if (fromTime === "invalid" || toTime === "invalid") {
      return badRequest("fromTime/toTime 必须是合法 ISO 时间");
    }
    if (fromTime && toTime && fromTime > toTime) {
      return badRequest("fromTime 不能晚于 toTime");
    }
    const requestedStay = query.get("stay") ?? undefined;
    if (requestedStay !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedStay)) {
      return badRequest("stay 不合法");
    }
    const stayScope = scopeGuard(guard.context, id, requestedStay);
    if (stayScope) return stayScope;
    const stayId = requestedStay ?? guard.context.stayId ?? undefined;
    const observations = await adapter.getObservations(id, {
      code, from, to: Math.min(to, maxHour), granularity, stayId,
      fromTime: fromTime ?? undefined, toTime: toTime ?? undefined,
    });
    if (!observations) {
      return NextResponse.json(
        {
          error: stayId ? "该住院记录不存在或不属于该患者" : "患者不存在",
          code: "not_found",
        },
        { status: 404 });
    }
    // stay 复核：返回行必须全部属于同一 stay；实际 stay 以数据为准
    // 回显，未指定 stay 时也不得回 null 冒充未知
    const actualStayIds = [...new Set(observations.map((o) => o.stayId))];
    if (actualStayIds.length > 1
      || (stayId && actualStayIds.length === 1 && actualStayIds[0] !== stayId)) {
      return NextResponse.json(
        { error: "观测数据住院记录不一致，已拒绝返回", code: "stay_mismatch" },
        { status: 502 });
    }
    const actualStayId = actualStayIds[0] ?? stayId ?? null;
    if (actualStayId) {
      const actualScope = scopeGuard(guard.context, id, actualStayId);
      if (actualScope) return actualScope;
    }
    const sorted = [...observations].sort((a, b) =>
      a.hour - b.hour || a.code.localeCompare(b.code));
    return NextResponse.json({
      patientId: id, stayId: actualStayId, count: Math.min(size, Math.max(0, sorted.length - page * size)),
      total: sorted.length, page, size, granularity,
      observations: sorted.slice(page * size, page * size + size),
      datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
