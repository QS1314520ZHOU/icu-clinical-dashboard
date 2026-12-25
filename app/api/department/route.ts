import { NextResponse } from "next/server";
import { handleAdapterError } from "@/lib/api-helpers";
import { loadDepartment } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

/**
 * GET /api/department — 科室分析聚合。
 * 演示流量指标为 DEMO 派生并注明口径；真实无接口指标为 null（未接通），
 * 不回退种子派生。
 */
export async function GET() {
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
