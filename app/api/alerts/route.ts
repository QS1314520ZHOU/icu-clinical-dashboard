import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError, parseAsOf, parsePage } from "@/lib/api-helpers";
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
  const asOf = parseAsOf(params.get("asOf"));
  if (asOf === "invalid") return badRequest("asOf 必须是合法 ISO 时间");
  const page = parsePage(params.get("page"), 0);
  const size = parsePage(params.get("size"), 100);
  if (page === null || size === null || size < 1 || size > 100) {
    return badRequest("page 必须是非负整数，size 必须是 1–100");
  }
  try {
    const adapter = getAdapter();
    const all = await adapter.getAlerts({ status, level, asOf: asOf ?? undefined });
    const alerts = all.slice(page * size, page * size + size);
    return NextResponse.json({
      count: alerts.length, total: all.length, page, size,
      asOf: asOf?.toISOString() ?? null,
      alerts, datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
