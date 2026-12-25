import { NextRequest, NextResponse } from "next/server";
import {
  AiNotConfiguredError, AiProviderError, AiTimeoutError, getAiProvider,
} from "@/lib/ai-provider";
import { agentStatus } from "@/lib/agent";
import { getAdapter } from "@/lib/adapters";
import { handleAdapterError, scopeGuard, writeGuard } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent — AI Provider 状态（unconfigured/demo/ready，公开状态，
 * 不含患者数据）；
 * POST 须宿主授予 agent:use（mutation token 配置时叠加），
 * 未配置 503、超时 504、失败 502，均不生成假结果。
 * stay 范围：授权含 stayId 时服务端确认 patientId↔stayId 真实对应，
 * Provider 只用已验证 stayId 查询，不按 patientId 自选其他住院；
 * 无法确认对应关系拒绝（stay-only 授权同样适用）。
 */
export async function GET() {
  return NextResponse.json(agentStatus());
}

export async function POST(request: NextRequest) {
  const guard = await writeGuard(request, "agent:use");
  if (guard instanceof NextResponse) return guard;
  let body: {
    patientId?: unknown; stayId?: unknown; question?: unknown; context?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "请求体不是合法 JSON", code: "bad_request" }, { status: 400 });
  }
  if (typeof body.patientId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.patientId)
    || typeof body.question !== "string" || !body.question.trim()
    || body.question.length > 2000) {
    return NextResponse.json(
      { error: "patientId 须为合法 id，question 必填且不超过 2000 字", code: "bad_request" },
      { status: 400 },
    );
  }
  if (body.context !== undefined
    && (typeof body.context !== "object" || body.context === null
      || Array.isArray(body.context)
      || JSON.stringify(body.context).length > 20000)) {
    return NextResponse.json(
      { error: "context 必须是对象且序列化后不超过 20000 字符", code: "bad_request" },
      { status: 400 },
    );
  }
  if (body.stayId !== undefined && body.stayId !== null
    && (typeof body.stayId !== "string"
      || !/^[A-Za-z0-9_-]{1,128}$/.test(body.stayId))) {
    return NextResponse.json(
      { error: "stayId 不合法", code: "bad_request" }, { status: 400 });
  }
  const requestedStayId = typeof body.stayId === "string" ? body.stayId : null;
  const scope = scopeGuard(guard.context, body.patientId, requestedStayId);
  if (scope) return scope;
  // 已验证 stay：授权限定优先，未限定才用请求 stay；两者冲突已由 scopeGuard 拒绝
  const verifiedStayId = guard.context.stayId ?? requestedStayId;
  if (verifiedStayId) {
    let detail;
    try {
      detail = await getAdapter().getPatientDetail(
        body.patientId, { stayId: verifiedStayId });
    } catch (error) {
      return handleAdapterError(error);
    }
    if (!detail || detail.patient.id !== body.patientId
      || detail.stay.id !== verifiedStayId) {
      return NextResponse.json(
        {
          error: "无法确认患者与住院记录的对应关系，拒绝 AI 请求",
          code: "host_stay_scope_denied",
        },
        { status: 403 },
      );
    }
  }
  try {
    const result = await getAiProvider().ask({
      patientId: body.patientId, stayId: verifiedStayId,
      question: body.question.trim(),
      context: (body.context ?? {}) as Record<string, unknown>,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AiNotConfiguredError) {
      return NextResponse.json(
        { error: error.message, configured: false, state: error.state },
        { status: 503 },
      );
    }
    if (error instanceof AiTimeoutError) {
      return NextResponse.json(
        { error: error.message, state: error.state }, { status: 504 });
    }
    if (error instanceof AiProviderError) {
      return NextResponse.json(
        { error: error.message, state: error.state }, { status: 502 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Agent 调用失败", state: "failed" },
      { status: 502 },
    );
  }
}
