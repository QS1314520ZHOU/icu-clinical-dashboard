import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError, parseAsOf, parseHour } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]?hour=47 */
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
    return NextResponse.json({
      patient: detail.patient, stay: detail.stay, stays: detail.stays,
      snapshot: detail.snapshot, asOf: detail.asOf,
      backendAssessment: detail.backendAssessment,
      modelStatus: detail.modelStatus, dataQuality: detail.dataQuality,
      interventions: detail.interventions, alerts: detail.alerts,
      datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
