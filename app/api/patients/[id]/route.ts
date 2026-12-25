import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, parseAsOf, parseHour, readGuard, scopeGuard,
  unknownParams,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/patients/[id]?hour=47
 * 受保护只读：宿主 page:read + 科室范围 + 患者/stay 范围；
 * stay 限定授权未传 stay 时强制落到授权 stay，实际 stay 复核不一致拒绝。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guard = await readGuard(request, "page:read", { patientId: id });
  if (guard instanceof NextResponse) return guard;
  try {
    const unknown = unknownParams(request.nextUrl.searchParams, ["hour", "asOf", "stay"]);
    if (unknown) return badRequest(`未知参数：${unknown}`);
    const requestedStay = request.nextUrl.searchParams.get("stay") ?? undefined;
    if (requestedStay !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedStay)) {
      return badRequest("stay 不合法");
    }
    const stayScope = scopeGuard(guard.context, id, requestedStay);
    if (stayScope) return stayScope;
    const stayId = requestedStay ?? guard.context.stayId ?? undefined;
    const adapter = getAdapter();
    const maxHour = await adapter.maxHour();
    const asOf = parseAsOf(request.nextUrl.searchParams.get("asOf"));
    if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
    const hour = parseHour(request.nextUrl.searchParams.get("hour"), maxHour);
    if (hour === null) return badRequest("hour 必须是非负整数");
    const detail = await adapter.getPatientDetail(
      id, asOf ? { asOf, stayId } : { hour: Math.min(hour, maxHour), stayId },
    );
    if (!detail) return NextResponse.json(
      { error: stayId ? "患者或住院记录不存在" : "患者不存在", code: "not_found" },
      { status: 404 },
    );
    const actualScope = scopeGuard(guard.context, detail.patient.id, detail.stay.id);
    if (actualScope) return actualScope;
    return NextResponse.json({
      patient: detail.patient, stay: detail.stay,
      // stay 限定授权不透出其他住院记录元数据
      stays: guard.context.stayId
        ? detail.stays.filter((s) => s.id === guard.context.stayId)
        : detail.stays,
      snapshot: detail.snapshot, asOf: detail.asOf,
      // 页面授权后加载用：时序与评分历史（与详情同一患者/stay 授权范围）
      series: detail.series, scoreHistory: detail.scoreHistory,
      isHistorical: detail.isHistorical,
      historyCapability: detail.historyCapability, maxHour,
      backendAssessment: detail.backendAssessment,
      modelStatus: detail.modelStatus, dataQuality: detail.dataQuality,
      interventions: detail.interventions, alerts: detail.alerts,
      datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
