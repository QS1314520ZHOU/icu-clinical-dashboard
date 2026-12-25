import { NextRequest, NextResponse } from "next/server";
import { AgentNotConfiguredError, agentStatus, getAgentClient } from "@/lib/agent";
import { mutationGuard } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** GET /api/agent — Agent 配置状态；POST 未配置时 503，不生成假结果 */
export async function GET() {
  return NextResponse.json(agentStatus());
}

export async function POST(request: NextRequest) {
  const guard = mutationGuard(request);
  if (guard) return guard;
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
  try {
    const result = await getAgentClient().ask({
      patientId: body.patientId, question: body.question.trim(),
      context: (body.context ?? {}) as Record<string, unknown>,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AgentNotConfiguredError) {
      return NextResponse.json({ error: error.message, configured: false }, { status: 503 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Agent 调用失败" },
      { status: 502 },
    );
  }
}
