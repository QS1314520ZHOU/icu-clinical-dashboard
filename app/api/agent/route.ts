import { NextRequest, NextResponse } from "next/server";
import { AgentNotConfiguredError, agentStatus, getAgentClient } from "@/lib/agent";

export const dynamic = "force-dynamic";

/** GET /api/agent — Agent 配置状态；POST 未配置时 503，不生成假结果 */
export async function GET() {
  return NextResponse.json(agentStatus());
}

export async function POST(request: NextRequest) {
  let body: { patientId?: string; question?: string; context?: Record<string, unknown> };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }
  if (!body.patientId || !body.question) {
    return NextResponse.json({ error: "patientId 与 question 必填" }, { status: 400 });
  }
  try {
    const result = await getAgentClient().ask({
      patientId: body.patientId, question: body.question, context: body.context ?? {},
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
