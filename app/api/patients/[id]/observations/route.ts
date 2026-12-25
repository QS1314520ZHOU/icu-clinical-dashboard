import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { badRequest, handleAdapterError, parseAsOf, parseHour } from "@/lib/api-helpers";
import { METRICS } from "@/lib/types";
import type { Granularity } from "@/lib/repository";

export const dynamic = "force-dynamic";

const GRANULARITIES: Granularity[] = ["hour", "2h", "6h"];

/** GET /api/patients/[id]/observations?code=map&from=0&to=47&granularity=hour|2h|6h */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const query = request.nextUrl.searchParams;
  const code = query.get("code") ?? undefined;
  const granularity = (query.get("granularity") ?? "hour") as Granularity;
  if (code && !(code in METRICS)) return badRequest(`code 不是已知指标：${code}`);
  if (!GRANULARITIES.includes(granularity)) {
    return badRequest(`granularity 必须是 ${GRANULARITIES.join(" / ")} 之一`);
  }
  try {
    const adapter = getAdapter();
    const maxHour = await adapter.maxHour();
    const from = parseHour(query.get("from"), 0);
    const to = parseHour(query.get("to"), maxHour);
    if (from === null || to === null) return badRequest("from/to 必须是非负整数");
    if (from > to) return badRequest("from 不能大于 to");
    const fromTime = parseAsOf(query.get("fromTime"));
    const toTime = parseAsOf(query.get("toTime"));
    if (fromTime === "invalid" || toTime === "invalid") {
      return badRequest("fromTime/toTime 必须是合法 ISO 时间");
    }
    if (fromTime && toTime && fromTime > toTime) {
      return badRequest("fromTime 不能晚于 toTime");
    }
    const observations = await adapter.getObservations(id, {
      code, from, to: Math.min(to, maxHour), granularity,
      fromTime: fromTime ?? undefined, toTime: toTime ?? undefined,
    });
    if (!observations) return NextResponse.json({ error: "患者不存在" }, { status: 404 });
    return NextResponse.json({
      patientId: id, count: observations.length, granularity, observations,
      datasource: await adapter.status(),
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
