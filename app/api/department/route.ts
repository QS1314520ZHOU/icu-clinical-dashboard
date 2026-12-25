import { NextResponse } from "next/server";
import { badRequest, handleAdapterError, unknownParams } from "@/lib/api-helpers";
import { authorizeHostRequest } from "@/lib/host-session";
import { loadDepartment } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

/**
 * GET /api/department — 科室分析聚合。
 * 演示流量指标为 DEMO 派生并注明口径；真实无接口指标为 null（未接通），
 * 不回退种子派生。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const unknown = unknownParams(params, ["deptCode"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  if (params.has("deptCode")) {
    const auth = await authorizeHostRequest(request, "page:read");
    if (auth.error) {
      return NextResponse.json(
        { error: auth.error.message, code: auth.error.code },
        { status: auth.error.status },
      );
    }
  }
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
