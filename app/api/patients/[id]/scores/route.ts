import { NextRequest, NextResponse } from "next/server";
import { getScores, LATEST_HOUR } from "@/lib/repository";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]/scores?hour=47 — SOFA 子项、qSOFA、脓毒症判定与历史 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const hour = Math.max(
    0,
    Math.min(LATEST_HOUR, Number(request.nextUrl.searchParams.get("hour") ?? LATEST_HOUR) || 0),
  );
  const scores = getScores(id, hour);
  if (!scores) return NextResponse.json({ error: "患者不存在" }, { status: 404 });
  return NextResponse.json(scores);
}
