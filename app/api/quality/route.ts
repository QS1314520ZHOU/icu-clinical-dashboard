import { NextResponse } from "next/server";
import { handleAdapterError } from "@/lib/api-helpers";
import { K01_CONFLICT_NOTICE } from "@/lib/quality-adapter";
import { loadQuality } from "@/lib/platform-services";

export const dynamic = "force-dynamic";

/**
 * GET /api/quality — ICU-05 质控汇总。
 * 正式统计只经服务端转发 quality 规则源，前端不重算分母；
 * K-01 未决时 rate=null（不展示冒充正式的完成率）。
 * 真实未配置返回 503 + 未接通说明，不回退演示数据。
 */
export async function GET() {
  try {
    const result = await loadQuality();
    if (!result.summary) {
      return NextResponse.json(
        {
          mode: result.mode,
          connected: false,
          error: result.unavailableReason ?? "质控规则源未接通",
          conflictNotice: K01_CONFLICT_NOTICE,
        },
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
