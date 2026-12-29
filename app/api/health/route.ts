import { NextResponse } from "next/server";
import { deploymentCheck } from "@/lib/deployment-check";
import { probeJavaBackend } from "@/lib/backend-probe";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — 部署健康检查（公开状态接口）：
 * 配置完整性 + 单包两进程状态（dashboard 本进程能响应即存活；
 * Java 后端实际探活）。不含患者数据、不泄露地址与令牌。
 * real 模式 Java 连不上返回 503，不以配置齐全冒充可用；
 * demo 模式不依赖 Java，探活结果只如实标注、不阻断。
 */
export async function GET() {
  const check = deploymentCheck();
  const java = await probeJavaBackend();
  const javaDown = check.mode === "real" && java.state !== "reachable";
  const ok = (check.state === "ok" || check.state === "degraded") && !javaDown;
  return NextResponse.json(
    {
      health: {
        ...check,
        ...(javaDown
          ? { state: "unavailable", label: "真实模式 Java 后端不可达，禁止启用" }
          : {}),
        processes: {
          dashboard: { state: "reachable", detail: "dashboard 进程可达" },
          java,
        },
      },
    },
    { status: ok ? 200 : 503 },
  );
}
