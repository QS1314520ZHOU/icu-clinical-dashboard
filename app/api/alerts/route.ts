import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError } from "@/lib/api-helpers";
import type { AlertStatus, RiskLevel } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUSES: AlertStatus[] = ["pending", "acknowledged", "ignored", "resolved"];
const LEVELS: RiskLevel[] = ["high", "warn", "watch", "stable"];

/** GET /api/alerts?status=pending&level=high */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const status = params.get("status") ?? undefined;
  const level = params.get("level") ?? undefined;
  if (status && !STATUSES.includes(status as AlertStatus)) {
    return badRequest(`status 必须是 ${STATUSES.join(" / ")} 之一`);
  }
  if (level && !LEVELS.includes(level as RiskLevel)) {
    return badRequest(`level 必须是 ${LEVELS.join(" / ")} 之一`);
  }
  try {
    const adapter = getAdapter();
    const alerts = await adapter.getAlerts({ status, level });
    return NextResponse.json({ count: alerts.length, alerts, datasource: await adapter.status() });
  } catch (error) {
    return handleAdapterError(error);
  }
}
