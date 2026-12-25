import { NextRequest, NextResponse } from "next/server";
import {
  AiNotConfiguredError, AiProviderError, AiTimeoutError, getAiProvider,
} from "@/lib/ai-provider";
import { agentStatus } from "@/lib/agent";
import { scopeGuard, writeGuard } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent — AI Provider 状态（unconfigured/demo/ready，公开状态，
 * 不含患者数据）；
 * POST 须宿主授予 agent:use（mutation token 配置时叠加），
 * 未配置 503、超时 504、失败 502，均不生成假结果。
 */
export async function GET() {
  return NextResponse.json(agentStatus());
}

export async function POST(request: NextRequest) {
  const guard = await writeGuard(request, "agent:use");
  if (guard instanceof NextResponse) return guard;
  let body: { patientId?: unknown; question?: unknown; context?: unknown };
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
  const scope = scopeGuard(guard.context, body.patientId);
  if (scope) return scope;
  try {
    const result = await getAiProvider().ask({
      patientId: body.patientId, question: body.question.trim(),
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
