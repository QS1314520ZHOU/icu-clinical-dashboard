import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError, parseAsOf, parseHour } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]/scores?hour=47 — SOFA 子项、qSOFA、脓毒症、早期预警与历史 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const adapter = getAdapter();
    const maxHour = await adapter.maxHour();
    const asOf = parseAsOf(request.nextUrl.searchParams.get("asOf"));
    if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
    const hour = parseHour(request.nextUrl.searchParams.get("hour"), maxHour);
    if (hour === null) return badRequest("hour 必须是非负整数");
    const detail = await adapter.getPatientDetail(
      id, asOf ? { asOf } : Math.min(hour, maxHour),
    );
    if (!detail) return NextResponse.json({ error: "患者不存在" }, { status: 404 });
    const snap = detail.snapshot;
    return NextResponse.json({
      patientId: id, hour: snap.hour, time: snap.time, asOf: detail.asOf, window: snap.window,
      backendAssessment: detail.backendAssessment, modelStatus: detail.modelStatus,
      sofa: snap.sofa, qsofa: snap.qsofa, sepsis: snap.sepsis,
      earlyWarning: snap.earlyWarning,
      baselineSofa: snap.baselineSofa, baselineComplete: snap.baselineComplete,
      peakSofa: snap.peakSofa, staleMetrics: snap.staleMetrics,
      urineCoverage: {
        totalMl: snap.urine24h,
        coverageHours: snap.urineCoverageHours,
        expectedHours: snap.urineExpectedHours,
      },
      history: detail.scoreHistory,
      datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
