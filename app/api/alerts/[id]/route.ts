import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, jsonError, readGuard, readJsonBody,
  scopeGuard, writeGuard,
} from "@/lib/api-helpers";
import { inPatientScope } from "@/lib/host-session";
import type { AlertStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const VALID: AlertStatus[] = ["pending", "acknowledged", "ignored", "resolved"];
const ALERT_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * GET /api/alerts/[id] — 预警直查（深链定位，不依赖列表分页/筛选）。
 * 受保护只读：宿主 alert:read + 科室/患者/stay 范围；
 * 范围外与不存在同为 404，不泄露范围外预警存在性。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await readGuard(request, "alert:read");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!ALERT_ID.test(id)) return badRequest("预警 id 不合法");
  try {
    const alert = (await getAdapter().getAlerts({}))
      .find((a) => a.id === id
        && inPatientScope(guard.context, a.patientId, a.stayId));
    if (!alert) return jsonError("预警不存在", 404, "not_found");
    return NextResponse.json({ alert, datasource: await getAdapter().status() });
  } catch (error) {
    return handleAdapterError(error);
  }
}

/**
 * PATCH /api/alerts/[id]  body: { status, reason? }
 * 后端授权：宿主授予 alert:write 且科室在范围内（DEMO 为模拟宿主预设，
 * 真实模式须后端验证宿主令牌）；mutation token 配置时叠加校验。
 * 操作者 handledBy 只取宿主验证上下文，请求体携带一律拒绝
 * （不可伪造）；状态流转走服务端状态机，终态不得重开，
 * 同状态幂等。真实模式回写后端，失败明确报错。
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await writeGuard(request, "alert:write");
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  if (!ALERT_ID.test(id)) return badRequest("预警 id 不合法");
  const parsed = await readJsonBody(request, 8 * 1024);
  if (parsed.error) return parsed.error;
  const body = parsed.body as {
    status?: unknown; handledBy?: unknown; reason?: unknown;
  };
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("请求体必须是 JSON 对象");
  }
  for (const key of Object.keys(body)) {
    if (!["status", "reason"].includes(key)) {
      return badRequest(key === "handledBy"
        ? "handledBy 由宿主授权上下文确定，不接受请求体指定"
        : `未知字段：${key}`);
    }
  }
  if (typeof body.status !== "string" || !VALID.includes(body.status as AlertStatus)) {
    return badRequest(`status 必须是 ${VALID.join(" / ")} 之一`);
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
    // 先核对预警归属与范围（不限定授权也核对存在性），
    // 状态机在适配器层强制（演示/Mongo/Java 同口径）
    const target = (await getAdapter().getAlerts({})).find((a) => a.id === id);
    if (!target) return jsonError("预警不存在", 404, "not_found");
    const scope = scopeGuard(guard.context, target.patientId, target.stayId, { requireStay: true });
    if (scope) return scope;
    const alert = await getAdapter().updateAlertStatus(
      id, body.status as AlertStatus,
      guard.context.subjectLabel
        || (guard.context.demo ? "DEMO模拟宿主" : "操作者未知"),
      (body.reason as string | undefined)?.trim() || undefined,
    );
    if (!alert) return jsonError("预警不存在", 404, "not_found");
    return NextResponse.json(alert);
  } catch (error) {
    return handleAdapterError(error);
  }
}
