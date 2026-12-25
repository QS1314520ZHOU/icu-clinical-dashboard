import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { handleAdapterError } from "@/lib/api-helpers";
import {
  backendBaseUrl, dataMode, DatasourceUnavailableError,
} from "@/lib/datasource";
import { buildIntegrationStatus } from "@/lib/integration-status";
import { qualityConfigured } from "@/lib/quality-adapter";

export const dynamic = "force-dynamic";

/**
 * GET /api/data-quality — 数据质量报告 + 逐域联调状态。
 * 演示标 DEMO 自检；真实未配置/不可用返回 503 + 联调状态（不回退演示、
 * 不泄露地址与令牌）；真实无患者时报告 state=no_data，不造数。
 */
export async function GET() {
  const integration = (probe: "ok" | "fail" | "unknown") =>
    buildIntegrationStatus({
      mode: dataMode(),
      clinicalConfigured: backendBaseUrl() !== null,
      qualityConfigured: qualityConfigured(),
      clinicalProbe: probe,
      qualityProbe: "unknown",
    });
  try {
    const report = await getAdapter().getDataQualityReport();
    return NextResponse.json({
      report,
      integration: integration(report.mode === "real" ? "ok" : "unknown"),
    });
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return NextResponse.json(
        {
          error: error.message,
          datasource: error.status,
          report: null,
          integration: integration("fail"),
        },
        { status: error.httpStatus },
      );
    }
    return handleAdapterError(error);
  }
}
