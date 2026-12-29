import { NextRequest, NextResponse } from "next/server";
import {
  AiNotConfiguredError, AiProviderError, AiTimeoutError, getAiProvider,
  scrubSensitiveText,
} from "@/lib/ai-provider";
import { validateLlmDraft } from "@/lib/ai-features";
import { agentStatus } from "@/lib/agent";
import { getAdapter } from "@/lib/adapters";
import {
  handleAdapterError, publicRateLimit, readJsonBody, scopeGuard, writeGuard,
} from "@/lib/api-helpers";
import { hasHostPermission } from "@/lib/host-bridge";
import { METRICS } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent — AI Provider 状态（unconfigured/demo/ready，公开状态，
 * 不含患者数据）；
 * POST 须宿主授予 agent:use（仅 AI 问答能力，不含质控查看、不扩大
 * 患者/科室范围；mutation token 配置时叠加），未配置 503、超时 504、
 * 失败 502，均不生成假结果。
 * stay 范围：授权含 stayId 时服务端确认 patientId↔stayId 真实对应，
 * 只用已验证 stay 组装事实，不按 patientId 自选其他住院；
 * 无法确认对应关系拒绝（stay-only 授权同样适用）。
 * context 不接受前端任意自由文本喂模型：请求体 context 一律忽略，
 * 上下文由服务端从已验证住院的截面组装并脱敏（无姓名/床号/住院号）；
 * 问题原文喂模型前清洗电话/身份证/住院号样式；旧 AGENT_API_BASE_URL
 * 路径公网默认拒绝且不发送 patientId/stayId 原始标识（见 ai-provider）。
 * 输出过 validateLlmDraft 同等校验（数字须在服务端事实中、无剂量/
 * 处置/确诊指令、无患者标识），不合格拒绝返回并明示原因，不回原文。
 */
export async function GET(request: NextRequest) {
  const limited = publicRateLimit(request, "agent-status", 60);
  if (limited) return limited;
  return NextResponse.json(agentStatus());
}

export async function POST(request: NextRequest) {
  const guard = await writeGuard(request, "agent:use");
  if (guard instanceof NextResponse) return guard;
  // 最小权限：AI 问答读取患者截面，agent:use 之外还须 page:read
  if (!hasHostPermission(guard.context, "page:read")) {
    return NextResponse.json(
      { error: "宿主未授予「page:read」权限", code: "host_permission_denied" },
      { status: 403 });
  }
  const parsedBody = await readJsonBody(request, 32 * 1024);
  if (parsedBody.error) return parsedBody.error;
  const body = parsedBody.body as {
    patientId?: unknown; stayId?: unknown; question?: unknown; context?: unknown;
  };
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
  let detail;
  try {
    detail = await getAdapter().getPatientDetail(
      body.patientId, verifiedStayId ? { stayId: verifiedStayId } : undefined);
  } catch (error) {
    return handleAdapterError(error);
  }
  if (!detail || detail.patient.id !== body.patientId
    || (verifiedStayId && detail.stay.id !== verifiedStayId)) {
    return NextResponse.json(
      verifiedStayId
        ? {
            error: "无法确认患者与住院记录的对应关系，拒绝 AI 请求",
            code: "host_stay_scope_denied",
          }
        : { error: "患者不存在", code: "patient_not_found" },
      { status: verifiedStayId ? 403 : 404 },
    );
  }
  // 服务端组装脱敏上下文：只含临床截面，不含姓名/床号/住院号/原始标识；
  // 前端 context 自由文本不喂模型（已忽略）
  const { patient, stay, snapshot } = detail;
  const latest = Object.fromEntries(
    Object.entries(snapshot.latest)
      .filter(([, v]) => v !== null && v !== undefined));
  const missing = [
    ...(patient.age === null ? ["年龄未知"] : []),
    ...(patient.sex === "未知" ? ["性别未知"] : []),
    ...(!patient.diagnosis ? ["记录诊断未知"] : []),
    ...snapshot.sofa.missingOrgans.map((o) => `SOFA ${o}项缺失未计分`),
    ...snapshot.sepsis.missing.map((m) => `脓毒症筛查缺失：${m}`),
    ...snapshot.staleMetrics.map((c) => `${METRICS[c].label}观测已过期按缺失`),
  ];
  const context: Record<string, unknown> = {
    age: patient.age,
    sex: patient.sex,
    diagnosis: scrubSensitiveText(patient.diagnosis || "未知"),
    risk: snapshot.risk,
    sofa: { total: snapshot.sofa.total, complete: snapshot.sofa.complete },
    qsofa: snapshot.qsofa.total,
    sepsisTriggered: snapshot.sepsis.triggered,
    latest,
    pendingAlerts: detail.alerts.filter((a) => a.status === "pending").length,
    missing,
  };
  const factsText = scrubSensitiveText(JSON.stringify(context));
  const forbiddenStrings = [
    patient.name ?? "", stay.bed ?? "", patient.mrn ?? "",
    patient.admissionNo ?? "", body.patientId, detail.stay.id,
  ].filter(Boolean);
  try {
    const result = await getAiProvider().ask({
      patientId: body.patientId, stayId: verifiedStayId,
      question: scrubSensitiveText(body.question.trim()),
      context,
    });
    const validation = validateLlmDraft(
      result.answer, factsText, forbiddenStrings);
    if (!validation.ok) {
      return NextResponse.json(
        {
          error: `${validation.reason}，已拒绝返回该回答，请人工核查或重试`,
          code: "ai_output_rejected",
          state: "failed",
        },
        { status: 502 },
      );
    }
    return NextResponse.json({
      ...result,
      citations: result.citations
        .map((c) => scrubSensitiveText(c))
        .filter((c) => !forbiddenStrings.some((f) => f && c.includes(f))),
    });
  } catch (error) {
    // error.message 不直回：只回状态类安全文案，细节不进响应
    if (error instanceof AiNotConfiguredError) {
      return NextResponse.json(
        {
          error: "AI 未开通（未配置大模型或旧 Agent 路径），不生成假结果",
          configured: false, state: error.state,
        },
        { status: 503 },
      );
    }
    if (error instanceof AiTimeoutError) {
      return NextResponse.json(
        { error: "AI 调用超时，请稍后重试", state: error.state }, { status: 504 });
    }
    return NextResponse.json(
      { error: "AI 调用失败，请稍后重试", state: "failed" },
      { status: 502 },
    );
  }
}
