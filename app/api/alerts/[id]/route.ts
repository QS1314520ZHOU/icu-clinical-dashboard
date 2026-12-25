import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, scopeGuard, writeGuard,
} from "@/lib/api-helpers";
import type { AlertStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const VALID: AlertStatus[] = ["pending", "acknowledged", "ignored", "resolved"];

/**
 * PATCH /api/alerts/[id]  body: { status, handledBy?, reason? }
 * 后端授权：宿主授予 alert:write 且科室在范围内（DEMO 为模拟宿主预设，
 * 真实模式须后端验证宿主令牌）；mutation token 配置时叠加校验。
 * 真实模式回写后端，失败明确报错。
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await writeGuard(request, "alert:write");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  let body: { status?: unknown; handledBy?: unknown; reason?: unknown };
  try {
    body = await request.json();
  } catch {
    return badRequest("请求体不是合法 JSON");
  }
  if (typeof body.status !== "string" || !VALID.includes(body.status as AlertStatus)) {
    return badRequest(`status 必须是 ${VALID.join(" / ")} 之一`);
  }
  if (body.handledBy !== undefined
    && (typeof body.handledBy !== "string" || body.handledBy.length > 64)) {
    return badRequest("handledBy 必须是长度不超过 64 的字符串");
  }
  if (body.reason !== undefined
    && (typeof body.reason !== "string" || body.reason.length > 500)) {
    return badRequest("reason 必须是长度不超过 500 的字符串");
  }
  if ((body.status === "resolved" || body.status === "ignored")
    && !(typeof body.reason === "string" && body.reason.trim())) {
    return badRequest("解除/关闭预警必须填写处置原因");
  }
  try {
    // 患者/stay 限定授权：先核对预警归属，范围外拒绝处置
    if (guard.context.patientId || guard.context.stayId) {
      const target = (await getAdapter().getAlerts({}))
        .find((a) => a.id === id);
      if (!target) {
        return NextResponse.json({ error: "预警不存在", code: "not_found" }, { status: 404 });
      }
      const scope = scopeGuard(guard.context, target.patientId, target.stayId);
      if (scope) return scope;
    }
    const alert = await getAdapter().updateAlertStatus(
      id, body.status as AlertStatus,
      (body.handledBy as string | undefined)?.trim()
        || guard.context.subjectLabel || "操作者未知",
      (body.reason as string | undefined)?.trim() || undefined,
    );
    if (!alert) {
      return NextResponse.json({ error: "预警不存在", code: "not_found" }, { status: 404 });
    }
    return NextResponse.json(alert);
  } catch (error) {
    return handleAdapterError(error);
  }
}
