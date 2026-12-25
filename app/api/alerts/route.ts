import { NextRequest, NextResponse } from "next/server";
import { getAlerts } from "@/lib/repository";

export const dynamic = "force-dynamic";

/** GET /api/alerts?status=pending&level=high */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const alerts = getAlerts(params.get("status") ?? undefined, params.get("level") ?? undefined);
  return NextResponse.json({ count: alerts.length, alerts });
}
