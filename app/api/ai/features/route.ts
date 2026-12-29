import { NextRequest, NextResponse } from "next/server";
import {
  AI_FEATURES, AiFeatureError, isWriteQuestion, parseNlIntentByRules,
  runAiFeature, type AiFeature, type AiFeatureRequest,
} from "@/lib/ai-features";
import { getAdapter } from "@/lib/adapters";
import { handleAdapterError, readJsonBody, scopeGuard, writeGuard } from "@/lib/api-helpers";
import { hasHostPermission } from "@/lib/host-bridge";

export const dynamic = "force-dynamic";

/**
 * POST /api/ai/features — AI 功能（患者摘要/预警解释/科室报告/自然语言查询/质控归因/
 * 交班/查房/医嘱核查/检验解读/转科小结/家属沟通/抗生素时效解读/
 * 病情变化归因/相似病例检索摘要）。契约：
 * body {feature, patientId?, stayId?, alertId?, reportType?, question?, period?}
 * 200 {feature, mode:"llm"|"template", model, label, draft, citations,
 *      missing, requiresReview:true, demo, fallbackReason, intent, rows}
 * 错误：400 参数、403 范围/权限、404 患者/预警不存在、
 * 503 ai_unconfigured（真实模式 AI 未开通）/ quality_unavailable。
 *
 * 授权：宿主 agent:use（writeGuard，仅 AI 草稿/问答能力，不含质控
 * 查看、不扩大患者/科室范围）；聚合类（dept-report/
 * quality-attribution/nl-query/巡查/相似病例）患者或 stay 限定授权
 * 均拒绝（aggregate 口径，stay-only 不得旁路）；
 * 患者类功能/alert-explain 做 scopeGuard + stay 对应校验，已验证
 * stayId 回写请求再执行，防串住院（参照 /api/agent）；
 * quality-attribution、含质控数据的 dept-report、nl-query 质控
 * 意图（完成率/Bundle 未完成，含模型分类命中）额外要求
 * quality:read。事实服务端组装，不接受前端 context。
 */

const ALLOWED_FIELDS = [
  "feature", "patientId", "stayId", "alertId", "reportType", "question",
  "period",
] as const;

const AGGREGATE_FEATURES: AiFeature[] = [
  "dept-report", "quality-attribution", "nl-query",
  // 全科巡查聚合全科患者，患者限定授权拒绝
  "nutrition-patrol", "respiratory-patrol",
  // 相似病例聚合其他患者统计，患者限定授权拒绝（只聚合不露标识）
  "similar-cases",
];

const PATIENT_FEATURES: AiFeature[] = [
  "patient-summary", "handover-draft", "rounds-points", "order-check",
  "lab-interpretation", "transfer-summary", "family-communication",
  "antibiotic-timeliness", "change-attribution", "similar-cases",
  "nutrition-summary", "respiratory-summary",
  "nutrition-gap", "nutrition-intolerance", "nutrition-refeeding",
  "respiratory-weaning", "respiratory-oxygenation", "respiratory-vap",
  "nutrition-comprehensive", "nutrition-plan", "nutrition-glucose",
  "nutrition-special", "nutrition-interruption", "nutrition-transition",
  "nutrition-rounds", "nutrition-todo", "nutrition-query",
  "nutrition-handover", "nutrition-anomaly",
  "respiratory-comprehensive", "respiratory-vent-check",
  "respiratory-extubation", "respiratory-daily-screen",
  "respiratory-sedation", "respiratory-secretion", "respiratory-todo",
  "respiratory-query", "respiratory-handover", "respiratory-anomaly",
];

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ALERT_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,160}$/;
const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function badRequest(message: string) {
  return NextResponse.json(
    { error: message, code: "bad_request" }, { status: 400 });
}

function parseBody(body: unknown): AiFeatureRequest | NextResponse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("请求体必须是 JSON 对象");
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(ALLOWED_FIELDS as readonly string[]).includes(key)) {
      return badRequest(`未知字段：${key}`);
    }
  }
  const feature = record.feature;
  if (typeof feature !== "string"
    || !(AI_FEATURES as readonly string[]).includes(feature)) {
    return badRequest(`feature 须为 ${AI_FEATURES.join(" / ")} 之一`);
  }
  const aiFeature = feature as AiFeature;
  // 契约外未知字段已拒绝；契约内与本功能无关的字段只做格式校验后忽略，
  // 范围判定不依赖它们（聚合/患者范围按宿主授权与功能类型判定）。
  const idField = (
    key: "patientId" | "stayId" | "alertId",
    pattern: RegExp,
  ): string | null | NextResponse => {
    const value = record[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !pattern.test(value)) {
      return badRequest(`${key} 格式不合法`);
    }
    return value;
  };
  const patientId = idField("patientId", ID_PATTERN);
  if (patientId instanceof NextResponse) return patientId;
  const stayId = idField("stayId", ID_PATTERN);
  if (stayId instanceof NextResponse) return stayId;
  const alertId = idField("alertId", ALERT_ID_PATTERN);
  if (alertId instanceof NextResponse) return alertId;

  let reportType: "daily" | "weekly" | null = null;
  if (record.reportType !== undefined && record.reportType !== null) {
    if (record.reportType !== "daily" && record.reportType !== "weekly") {
      return badRequest("reportType 须为 daily 或 weekly");
    }
    reportType = record.reportType;
  }
  let question: string | null = null;
  if (record.question !== undefined && record.question !== null) {
    if (typeof record.question !== "string"
      || !record.question.trim() || record.question.length > 500) {
      return badRequest("question 必填且不超过 500 字");
    }
    question = record.question.trim();
  }
  let period: string | null = null;
  if (record.period !== undefined && record.period !== null) {
    if (typeof record.period !== "string"
      || !PERIOD_PATTERN.test(record.period)) {
      return badRequest("period 须为 YYYY-MM 格式");
    }
    const year = Number(record.period.slice(0, 4));
    if (year < 2000 || year > 2100) return badRequest("period 年份不合法");
    period = record.period;
  }
  if (PATIENT_FEATURES.includes(aiFeature) && !patientId) {
    return badRequest(`${aiFeature} 须提供 patientId`);
  }
  if (aiFeature === "alert-explain" && !alertId) {
    return badRequest("alert-explain 须提供 alertId");
  }
  if (["nl-query", "nutrition-query", "respiratory-query"].includes(aiFeature)
    && !question) {
    return badRequest(`${aiFeature} 须提供 question`);
  }
  return { feature: aiFeature, patientId, stayId, alertId, reportType, question, period };
}

export async function POST(request: NextRequest) {
  const guard = await writeGuard(request, "agent:use");
  if (guard instanceof NextResponse) return guard;
  const context = guard.context;

  const parsedBody = await readJsonBody(request, 16 * 1024);
  if (parsedBody.error) return parsedBody.error;
  const rawBody: unknown = parsedBody.body;
  const parsed = parseBody(rawBody);
  if (parsed instanceof NextResponse) return parsed;

  // 聚合类：患者或 stay 限定授权均不得读取科室聚合（aggregate 口径，
  // stay-only 授权同样拒绝，防旁路）
  if (AGGREGATE_FEATURES.includes(parsed.feature)
    && (context.patientId || context.stayId)) {
    return NextResponse.json(
      {
        error: "宿主授权仅限指定患者或住院记录，不能读取科室聚合数据",
        code: "host_patient_scope_denied",
      },
      { status: 403 },
    );
  }
  // 质控数据另需 quality:read：quality-attribution 与含质控趋势的
  // dept-report 恒要求；nl-query 规则命中的质控意图先行拒绝，
  // 模型分类命中的由 runAiFeature 按 qualityReadAllowed 再拦
  // 最小权限矩阵：agent:use 之外，患者/聚合类须 page:read，
  // 预警解释须 alert:read，质控类另须 quality:read（下）
  const extraPermission = parsed.feature === "alert-explain"
    ? "alert:read" as const : "page:read" as const;
  if (!hasHostPermission(context, extraPermission)) {
    return NextResponse.json(
      {
        error: `宿主未授予「${extraPermission}」权限`,
        code: "host_permission_denied",
      },
      { status: 403 },
    );
  }
  const qualityRead = hasHostPermission(context, "quality:read");
  parsed.qualityReadAllowed = qualityRead;
  const nlRuleIntent = parsed.feature === "nl-query" && parsed.question
    && !isWriteQuestion(parsed.question)
    ? parseNlIntentByRules(parsed.question) : null;
  const needsQualityRead = parsed.feature === "quality-attribution"
    || parsed.feature === "dept-report"
    || nlRuleIntent?.code === "quality_rate"
    || nlRuleIntent?.code === "bundle_incomplete";
  if (needsQualityRead && !qualityRead) {
    return NextResponse.json(
      { error: "宿主未授予「quality:read」权限", code: "host_permission_denied" },
      { status: 403 },
    );
  }

  try {
    if (PATIENT_FEATURES.includes(parsed.feature)) {
      const scope = scopeGuard(context, parsed.patientId!, parsed.stayId);
      if (scope) return scope;
      const verifiedStayId = context.stayId ?? parsed.stayId;
      if (verifiedStayId) {
        const detail = await getAdapter().getPatientDetail(
          parsed.patientId!, { stayId: verifiedStayId });
        if (!detail || detail.patient.id !== parsed.patientId
          || detail.stay.id !== verifiedStayId) {
          return NextResponse.json(
            {
              error: "无法确认患者与住院记录的对应关系，拒绝 AI 请求",
              code: "host_stay_scope_denied",
            },
            { status: 403 },
          );
        }
        // 已验证 stay 回写请求，执行层只查该住院，防串住院
        parsed.stayId = verifiedStayId;
      }
    }
    if (parsed.feature === "alert-explain") {
      const alerts = await getAdapter().getAlerts({});
      const alert = alerts.find((a) => a.id === parsed.alertId);
      if (!alert
        || (parsed.patientId && alert.patientId !== parsed.patientId)
        || (parsed.stayId && alert.stayId !== parsed.stayId)) {
        return NextResponse.json(
          { error: "预警不存在", code: "alert_not_found" }, { status: 404 });
      }
      const scope = scopeGuard(context, alert.patientId, alert.stayId, { requireStay: true });
      if (scope) return scope;
      // 已验证 stay：授权限定/请求已与预警归属互斥校验；无限定取预警归属
      const verifiedStayId = context.stayId ?? parsed.stayId;
      if (verifiedStayId) {
        const detail = await getAdapter().getPatientDetail(
          alert.patientId, { stayId: verifiedStayId });
        if (!detail || detail.patient.id !== alert.patientId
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
      parsed.stayId = verifiedStayId ?? alert.stayId;
      parsed.patientId = alert.patientId;
    }
    const result = await runAiFeature(parsed);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof AiFeatureError) {
      // 只回白名单安全文案（AiFeatureError 文案均为服务端构造的
      // 中文说明，不含上游原文）；未知 code 归一为通用失败
      const safe = /^[a-z_]+$/.test(error.code) && error.message.length <= 200
        && !/https?:\/\/|Bearer|token=/i.test(error.message);
      return NextResponse.json(
        {
          error: safe ? error.message : "AI 功能执行失败，请稍后重试",
          code: error.code,
        },
        { status: error.status },
      );
    }
    return handleAdapterError(error);
  }
}
