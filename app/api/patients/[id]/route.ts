import { NextRequest, NextResponse } from "next/server";
import { getPatientDetail, LATEST_HOUR } from "@/lib/repository";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]?hour=47 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const hour = Math.max(
    0,
    Math.min(LATEST_HOUR, Number(request.nextUrl.searchParams.get("hour") ?? LATEST_HOUR) || 0),
  );
  const detail = getPatientDetail(id, hour);
  if (!detail) return NextResponse.json({ error: "患者不存在" }, { status: 404 });
  return NextResponse.json({
    patient: detail.patient,
    stay: detail.stay,
    snapshot: detail.snapshot,
    interventions: detail.interventions,
    alerts: detail.alerts,
  });
}
