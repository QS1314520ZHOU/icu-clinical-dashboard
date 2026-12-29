import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, readGuard, unknownParams,
} from "@/lib/api-helpers";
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
 * 受保护只读：宿主 page:read + 科室范围（聚合，患者限定授权拒绝）；
 * 无 deptCode 参数也校验，省略不能绕过。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const unknown = unknownParams(params, ["deptCode"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const guard = await readGuard(request, "page:read", { aggregate: true });
  if (guard instanceof NextResponse) return guard;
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
          error: error.status.detail,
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
