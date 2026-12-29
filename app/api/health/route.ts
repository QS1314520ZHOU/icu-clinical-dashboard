import { NextResponse } from "next/server";
import { deploymentCheck } from "@/lib/deployment-check";
import { probeJavaBackend } from "@/lib/backend-probe";
import { publicRateLimit, NO_STORE_HEADERS } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — 部署健康检查（公开状态接口）：
 * 配置完整性 + 单包两进程状态（dashboard 本进程能响应即存活；
 * Java 后端实际探活并验身份）。不含患者数据、不泄露地址与令牌。
 * real 模式 Java 不可达/鉴权失败返回 503，不以配置齐全冒充可用；
 * demo 模式不依赖 Java，但已配置 Java 探活异常时降级标注，
 * 不报假健康。公开接口限流 + 禁缓存。
 */
export async function GET(request: Request) {
  const limited = publicRateLimit(request, "health", 60);
  if (limited) return limited;
  const check = deploymentCheck();
  const java = await probeJavaBackend();
  const javaDown = check.mode === "real" && java.state !== "reachable";
  const demoJavaAbnormal = check.mode === "demo"
    && (java.state === "unreachable" || java.state === "auth-failed");
  const ok = (check.state === "ok" || check.state === "degraded") && !javaDown;
  const state = javaDown
    ? "unavailable"
    : demoJavaAbnormal && check.state === "ok" ? "degraded" : check.state;
  return NextResponse.json(
    {
      health: {
        ...check,
        state,
        ...(javaDown
          ? { label: "真实模式 Java 后端不可达或鉴权未通过，禁止启用" }
          : demoJavaAbnormal
            ? { label: "演示模式运行中；已配置的 Java 后端探活异常（见进程状态）" }
            : {}),
        processes: {
          dashboard: { state: "reachable", detail: "dashboard 进程可达" },
          java,
        },
      },
    },
    { status: ok ? 200 : 503, headers: NO_STORE_HEADERS },
  );
}
