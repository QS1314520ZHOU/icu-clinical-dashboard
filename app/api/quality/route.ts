import { NextResponse } from "next/server";
import {
  badRequest, handleAdapterError, readGuard, unknownParams,
} from "@/lib/api-helpers";
import { K01_CONFLICT_NOTICE } from "@/lib/quality-adapter";
import { loadQuality } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

/**
 * GET /api/quality — ICU-05 质控汇总。
 * 正式统计只经服务端转发 quality 规则源，前端不重算分母；
 * K-01 未决时 rate=null（不展示冒充正式的完成率）。
 * 真实未配置返回 503 + 未接通说明，不回退演示数据。
 * 受保护只读：宿主 quality:read + 科室范围（聚合，患者限定授权拒绝）；
 * 无 deptCode 参数也校验，省略不能绕过。
 */
export async function GET(request: Request) {
  const guard = await readGuard(request, "quality:read", { aggregate: true });
  if (guard instanceof NextResponse) return guard;
  try {
    const url = new URL(request.url);
    const unknown = unknownParams(url.searchParams, ["period", "deptCode"]);
    if (unknown) return badRequest(`未知参数：${unknown}`);
    const period = url.searchParams.get("period") ?? undefined;
    if (period !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return badRequest("period 须为 YYYY-MM");
    }
    const result = await loadQuality(period);
    if (!result.summary) {
      return NextResponse.json(
        {
          mode: result.mode,
          connected: false,
          error: result.unavailableReason ?? "质控规则源未接通",
          conflictNotice: K01_CONFLICT_NOTICE,
        },
        // 未接通统一 503（上游 502 细节在 error 文案），前端按未接通态展示
        { status: 503 },
      );
    }
    return NextResponse.json({
      mode: result.mode,
      connected: result.mode === "real",
      demo: result.mode === "demo",
      conflictNotice: K01_CONFLICT_NOTICE,
      summary: result.summary,
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
