import { NextRequest, NextResponse } from "next/server";
import { updateAlertStatus } from "@/lib/repository";
import type { AlertStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const VALID: AlertStatus[] = ["pending", "acknowledged", "ignored", "resolved"];

/** PATCH /api/alerts/[id]  body: { status, handledBy? } */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  let body: { status?: string; handledBy?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }
  if (!body.status || !VALID.includes(body.status as AlertStatus)) {
    return NextResponse.json(
      { error: `status 必须是 ${VALID.join(" / ")} 之一` },
      { status: 400 },
    );
  }
  const alert = updateAlertStatus(id, body.status as AlertStatus, body.handledBy);
  if (!alert) return NextResponse.json({ error: "预警不存在" }, { status: 404 });
  return NextResponse.json(alert);
}
