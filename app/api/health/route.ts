import { NextResponse } from "next/server";
import { deploymentCheck } from "@/lib/deployment-check";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — 部署健康检查（公开状态接口）：
 * 只报模式与配置完整性，不含患者数据、不泄露地址与令牌、
 * 不探活上游（探活见 /api/datasource）。配置不完整返回 503，
 * 供内网部署编排/影子运行验收判断是否可启用。
 */
export async function GET() {
  const check = deploymentCheck();
  const ok = check.state === "ok" || check.state === "degraded";
  return NextResponse.json(
    { health: check },
    { status: ok ? 200 : 503 },
  );
}
