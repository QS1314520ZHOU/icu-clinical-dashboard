import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  backendBaseUrl, dataMode, DatasourceUnavailableError, datasourceStatus,
} from "@/lib/datasource";
import { agentStatus } from "@/lib/agent";
import { databaseStatus } from "@/lib/mongo";
import { buildIntegrationStatus } from "@/lib/integration-status";
import { qualityConfigured } from "@/lib/quality-adapter";
import { publicRateLimit } from "@/lib/api-helpers";
import { APP_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

/**
 * GET /api/datasource — 当前数据源模式、连接状态与逐域联调状态
 * （公开状态接口：不含患者数据、不泄露地址与密钥；
 * 无探活成功不声称真实联通）。
 */
export async function GET(request: Request) {
  const limited = publicRateLimit(request, "datasource", 60);
  if (limited) return limited;
  const integration = (probe: "ok" | "fail" | "unknown") =>
    buildIntegrationStatus({
      mode: dataMode(),
      clinicalConfigured: backendBaseUrl() !== null,
      qualityConfigured: qualityConfigured(),
      clinicalProbe: probe,
      qualityProbe: "unknown",
    });
  try {
    const status = await getAdapter().status();
    const probe = status.state === "connected" ? "ok" as const
      : status.state === "unavailable" ? "fail" as const : "unknown" as const;
    return NextResponse.json(
      {
        datasource: status, agent: agentStatus(),
        integration: integration(probe), dashboardVersion: APP_VERSION,
      },
      { status: status.state === "connected" || status.state === "demo" ? 200 : 503 },
    );
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return NextResponse.json({
        datasource: { ...error.status, database: await databaseStatus() },
        agent: agentStatus(), dashboardVersion: APP_VERSION,
        integration: integration("fail"),
      }, { status: error.httpStatus });
    }
    return NextResponse.json({
      datasource: { ...datasourceStatus({ ok: false }), database: await databaseStatus() },
      agent: agentStatus(), dashboardVersion: APP_VERSION,
      integration: integration("fail"),
    }, { status: 503 });
  }
}
