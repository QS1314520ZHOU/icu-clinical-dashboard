import { NextRequest, NextResponse } from "next/server";
import { getObservations, LATEST_HOUR } from "@/lib/repository";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]/observations?code=map&from=0&to=47 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const params2 = request.nextUrl.searchParams;
  const observations = getObservations(
    id,
    params2.get("code") ?? undefined,
    Math.max(0, Number(params2.get("from") ?? 0) || 0),
    Math.min(LATEST_HOUR, Number(params2.get("to") ?? LATEST_HOUR) || LATEST_HOUR),
  );
  if (!observations) return NextResponse.json({ error: "患者不存在" }, { status: 404 });
  return NextResponse.json({ patientId: id, count: observations.length, observations });
}
