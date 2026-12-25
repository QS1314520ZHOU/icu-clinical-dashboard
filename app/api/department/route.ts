import { NextResponse } from "next/server";
import {
  badRequest, handleAdapterError, readGuard, unknownParams,
} from "@/lib/api-helpers";
import { loadDepartment } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

/**
 * GET /api/department — 科室分析聚合。
 * 演示流量指标为 DEMO 派生并注明口径；真实无接口指标为 null（未接通），
 * 不回退种子派生。受保护只读：宿主 page:read + 科室范围（聚合，
 * 患者限定授权拒绝）；无 deptCode 参数也校验，省略不能绕过。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const unknown = unknownParams(params, ["deptCode"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const guard = await readGuard(request, "page:read", { aggregate: true });
  if (guard instanceof NextResponse) return guard;
  try {
    const result = await loadDepartment();
    return NextResponse.json({
      stats: result.stats,
      qualityTrend: result.qualityTrend,
      qualityTrendLabel: result.qualityTrendLabel,
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
