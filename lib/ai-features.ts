/**
 * AI 五项功能后端：患者摘要 / 预警解释 / 科室日报周报 / 自然语言查询 /
 * 质控归因。统一契约见 app/api/ai/features/route.ts。
 *
 * 口径（硬边界）：
 * - 事实由服务端从适配层/platform-services 组装，不信前端 context；
 * - 喂模型只喂脱敏必要字段：无姓名/住院号/诊疗号/电话/身份证/床号，
 *   患者称「该患者」，科室/质控只喂聚合（NL 查询 rows 不喂模型）；
 * - 数字以系统为准：模型输出数字必须能在事实文本中找到（归一化
 *   逗号/百分号/小数），编造数字、用药剂量指令、确诊表述 → 校验失败
 *   回退模板并写 fallbackReason；LLM 调用失败/超时同样回退模板；
 * - DEMO 未配置 LLM 用模板并明确标识；真实模式未配置抛 503
 *   ai_unconfigured，不生成；质控源未接通 503 如实；
 * - 质控严格分母口径不变（pending_review 不进分母、rate 可抑制为
 *   null），归因不得把不可评估写成完成率变化；
 * - 全部草稿 requiresReview=true，AI 只整理、待人工审核、不下医嘱。
 */
import { getAdapter, type ClinicalDataAdapter } from "./adapters";
import {
  AI_SYSTEM_PROMPT, AiProviderError, AiTimeoutError, getLlmProvider,
  resolveLlmConfig, type LlmChatMessage, type LlmChatResult,
} from "./ai-provider";
import { dataMode, DatasourceUnavailableError, datasourceStatus } from "./datasource";
import { loadDepartment, loadQuality, type DepartmentLoadResult, type QualityLoadResult } from "./platform-services";
import type { QualitySummary } from "./quality-adapter";
import { METRICS, RISK_LABEL, type Alert, type MetricCode } from "./types";
import { antibioticTimeliness } from "./antibiotic-timeliness";
import {
  airwayChecks, demoAirway, demoNutrition, demoNutritionDetail, demoVapRecorded,
  cumulativeGap, extubationRiskChecks, nonNutritionalKcal, nrs2002,
  nutritionChecks, pnDecisionCheck, proneCheck, refeedingCheck,
  sbtFullChecks, sbtScreen, vapChecks,
  REAL_AIRWAY_MISSING, REAL_NUTRITION_MISSING,
} from "./nutrition-respiratory";
import { buildWorkspace } from "./workspace-data";

export const AI_FEATURES = [
  "patient-summary", "alert-explain", "dept-report", "nl-query",
  "quality-attribution",
  "handover-draft", "rounds-points", "order-check",
  "lab-interpretation", "transfer-summary", "family-communication",
  "antibiotic-timeliness", "change-attribution", "similar-cases",
  "nutrition-summary", "respiratory-summary",
  "nutrition-gap", "nutrition-intolerance", "nutrition-refeeding",
  "respiratory-weaning", "respiratory-oxygenation", "respiratory-vap",
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

export interface AiFeatureRequest {
  feature: AiFeature;
  patientId?: string | null;
  stayId?: string | null;
  alertId?: string | null;
  reportType?: "daily" | "weekly" | null;
  question?: string | null;
  period?: string | null;
}

export interface AiFeatureRow {
  bed: string | null;
  name: string | null;
  detail: string;
}

export interface AiFeatureIntent {
  code: string;
  label: string;
  params: Record<string, unknown>;
}

export interface AiFeatureResult {
  feature: AiFeature;
  mode: "llm" | "template";
  model: string | null;
  label: string;
  draft: string;
  citations: string[];
  missing: string[];
  requiresReview: true;
  demo: boolean;
  fallbackReason: string | null;
  intent: AiFeatureIntent | null;
  rows: AiFeatureRow[] | null;
}

/** 功能层错误：路由按 status/code 透传（404 不存在、503 未开通/未接通） */
export class AiFeatureError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "AiFeatureError";
  }
}

export interface LlmChatClient {
  readonly model: string;
  chat(
    messages: LlmChatMessage[],
    opts?: { temperature?: number; maxTokens?: number },
  ): Promise<LlmChatResult>;
}

export interface AiFeatureDeps {
  adapter?: Pick<ClinicalDataAdapter, "getOverview" | "getPatientDetail" | "getAlerts">;
  loadQualityFn?: (period?: string) => Promise<QualityLoadResult>;
  loadDepartmentFn?: () => Promise<DepartmentLoadResult>;
  /** undefined=按 AI_* 环境解析；null=明确未配置（测试注入） */
  llm?: LlmChatClient | null;
  dataModeOverride?: "demo" | "real";
}

type Overview = Awaited<ReturnType<ClinicalDataAdapter["getOverview"]>>;
type PatientDetail = NonNullable<
  Awaited<ReturnType<ClinicalDataAdapter["getPatientDetail"]>>>;

interface AssembledFacts {
  /** 脱敏事实文本：喂模型 + 数字校验基准 */
  factsText: string;
  templateDraft: string;
  citations: string[];
  missing: string[];
  intent: AiFeatureIntent | null;
  rows: AiFeatureRow[] | null;
  /** 给模型的任务说明（结构要求） */
  instruction: string;
  /** 模型输出不得出现的标识（姓名/床号/住院号等，出现即校验失败） */
  forbiddenStrings: string[];
  /** 写操作拒绝等确定性答复：不经 LLM、真实未配置也不 503 */
  deterministic?: boolean;
}

// ---------------------------------------------------------------- 工具

const fmt = (value: number, decimals = 0): string =>
  value.toFixed(decimals).replace(/\.?0+$/, "") || "0";

function humanTime(iso: string | null | undefined): string {
  if (!iso) return "时间未知";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}

const unique = (items: string[]): string[] => [...new Set(items.filter(Boolean))];

/** 生成文本人话化：英文状态码/字段名/集合名一律改中文，通用缩写保留。 */
export function humanizeGeneratedText(text: string): string {
  const MAP: [RegExp, string][] = [
    [/pending_review/g, "待人工审核"],
    [/denominatorComplete/g, "分项完整标记"],
    [/strictDenominator/g, "正式分母"],
    [/formalCompleted/g, "正式完成数"],
    [/formalIncomplete/g, "正式未完成数"],
    [/rawDenominator/g, "原始分母"],
    [/formal_\*/g, "正式分项"],
    [/dept_code/g, "科室编码"],
    [/data_available/g, "数据可用标记"],
    [/ruleVersion/g, "规则版本"],
    [/icu-quality-dashboard/g, "质控规则源"],
    [/undetermined/g, "不可评估"],
    [/confirmed/g, "已确认"],
    [/candidate/g, "候选"],
    [/finish/g, "完成状态"],
    [/trend/g, "趋势"],
    [/active/g, "启用"],
    [/shadow/g, "影子"],
    [/denominator/g, "分母"],
    [/value/g, "完成率值"],
    [/DEMO/g, "演示"],
    [/ADT/g, "入出转"],
    [/Java/g, "后端"],
    [/=true/g, "为是"],
    [/=false/g, "为否"],
    [/\btrue\b/g, "是"],
    [/\bfalse\b/g, "否"],
    [/[A-Za-z]+(?:_[A-Za-z]+)+/g, "相关字段"],
    [/[a-z]+(?:[A-Z][a-z]+)+/g, "相关字段"],
  ];
  const PROTECTED = ["mmHg", "mmol/L", "mg/dL", "mL/h", "qSOFA", "SpO₂", "PaO₂", "FiO₂"];
  let out = text;
  PROTECTED.forEach((token, i) => { out = out.split(token).join(`\uE000${i}\uE001`); });
  out = MAP.reduce((acc, [re, rep]) => acc.replace(re, rep), out);
  PROTECTED.forEach((token, i) => { out = out.split(`\uE000${i}\uE001`).join(token); });
  return out;
}

/**
 * 提取文本数字并归一化：去千分位逗号、小数尾零；百分号同时登记
 * 原值与 /100 两种形态（如 40% 登记 40 与 0.4），使 0.4 与 40% 互认。
 */
export function extractNumbers(text: string): Set<string> {
  const out = new Set<string>();
  const pattern = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|-?\d+(?:\.\d+)?%?/g;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0];
    const percent = raw.endsWith("%");
    const value = Number(raw.replace(/,/g, "").replace(/%$/, ""));
    if (!Number.isFinite(value)) continue;
    out.add(String(value));
    if (percent) out.add(String(value / 100));
  }
  return out;
}

const FORBIDDEN_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /(建议|推荐|应|应当|须|立即|给予|予以|加用|停用|换用|调整)[^。；\n]{0,16}\d+(?:\.\d+)?\s*(mg|μg|µg|mcg|单位|U\b)/i,
    reason: "出现用药剂量指令",
  },
  {
    pattern: /\d+(?:\.\d+)?\s*(mg|μg|µg|mcg)\s*(\/|每|q\d|次|静滴|静推|口服)/i,
    reason: "出现用药剂量指令",
  },
  {
    pattern: /(建议|推荐|应当|应立即|须立即)(立即|马上)?(使用|给予|加用|停用|换用|输注|注射|口服|应用)/,
    reason: "出现治疗处置指令",
  },
  {
    pattern: /确诊|明确诊断|诊断成立|肯定是|无疑是|开具医嘱|下达医嘱|医嘱[:：]/,
    reason: "出现确诊表述或医嘱表述",
  },
];

/**
 * 模型输出校验：非空/长度、数字全部能在事实中找到、无剂量指令与
 * 确诊表述、不含患者标识。失败返回原因（调用方回退模板）。
 */
export function validateLlmDraft(
  draft: string, factsText: string, forbiddenStrings: string[] = [],
): { ok: true } | { ok: false; reason: string } {
  const text = draft.trim();
  if (!text) return { ok: false, reason: "AI 输出为空" };
  if (text.length > 8000) return { ok: false, reason: "AI 输出过长" };
  for (const { pattern, reason } of FORBIDDEN_PATTERNS) {
    if (pattern.test(text)) return { ok: false, reason: `AI 输出校验未通过：${reason}` };
  }
  for (const forbidden of forbiddenStrings) {
    if (forbidden && forbidden.length >= 2 && text.includes(forbidden)) {
      return { ok: false, reason: "AI 输出校验未通过：出现患者标识" };
    }
  }
  const ALLOWED_ENGLISH = new Set([
    "SOFA", "qSOFA", "Bundle", "ICU", "MAP", "GCS", "SpO", "PaO", "FiO",
    "CRRT", "mmHg", "mmol", "mg", "dL", "mL", "bpm", "L", "h",
  ]);
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9_-]*/g)) {
    if (!ALLOWED_ENGLISH.has(match[0])) {
      return { ok: false, reason: "AI 输出校验未通过：出现英文或字段名" };
    }
  }
  const factNumbers = extractNumbers(factsText);
  // 逐个数字出现位置校验：百分号的原值与 /100 任一形态命中事实即通过
  const pattern = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|-?\d+(?:\.\d+)?%?/g;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0];
    const value = Number(raw.replace(/,/g, "").replace(/%$/, ""));
    if (!Number.isFinite(value)) continue;
    const variants = raw.endsWith("%")
      ? [String(value), String(value / 100)] : [String(value)];
    if (!variants.some((v) => factNumbers.has(v))) {
      return {
        ok: false,
        reason: `AI 输出校验未通过：数字 ${raw} 在系统事实中不存在`,
      };
    }
  }
  return { ok: true };
}

function metricText(
  latest: Partial<Record<MetricCode, number | null>>, code: MetricCode,
): string {
  const meta = METRICS[code];
  const value = latest[code];
  return value === null || value === undefined
    ? `${meta.label}缺失`
    : `${meta.label} ${value.toFixed(meta.decimals)} ${meta.unit}`.trim();
}

const REVIEW_LINE = "以上为待人工审核草稿，医疗判断由医护负责；缺失项不得按正常处理。";

// ---------------------------------------------------------------- 患者摘要

const INTERVENTION_LABEL: Record<string, string> = {
  ventilation: "有创机械通气", norepinephrine: "血管活性药",
  epinephrine: "血管活性药", dopamine: "血管活性药",
  dobutamine: "血管活性药", antibiotic: "抗生素", culture: "血培养",
  fluid: "液体复苏", rrt: "连续肾脏替代治疗",
};

function trendLines(detail: PatientDetail): { lines: string[]; missing: string[] } {
  const hour = detail.snapshot.hour;
  const codes: MetricCode[] = [
    "hr", "map", "rr", "spo2", "temp", "lactate", "creatinine", "urine",
  ];
  const lines: string[] = [];
  const missing: string[] = [];
  for (const code of codes) {
    const points = (detail.series[code] ?? [])
      .filter((p) => p.hour <= hour)
      .sort((a, b) => a.hour - b.hour);
    const now = points[points.length - 1];
    const before = [...points].reverse().find((p) => p.hour <= hour - 24);
    const meta = METRICS[code];
    if (!now || !before || before.hour === now.hour) {
      missing.push(`${meta.label} 24 小时对比数据不足`);
      continue;
    }
    const delta = now.value - before.value;
    lines.push(
      `${meta.label} ${before.value.toFixed(meta.decimals)} → `
      + `${now.value.toFixed(meta.decimals)} ${meta.unit}`
      + `（24 小时对比，变化 ${delta > 0 ? "+" : ""}${delta.toFixed(meta.decimals)}）`,
    );
  }
  const sofaBefore = [...detail.scoreHistory]
    .reverse().find((s) => s.hour <= hour - 24);
  if (sofaBefore) {
    lines.push(
      `SOFA ${sofaBefore.sofa} → ${detail.snapshot.sofa.total}（24 小时对比）`,
    );
  } else {
    missing.push("SOFA 24 小时对比数据不足");
  }
  return { lines, missing };
}

async function assemblePatientSummary(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  if (!req.patientId) {
    throw new AiFeatureError("须提供患者标识", 400, "bad_request");
  }
  const detail = await deps.adapter.getPatientDetail(
    req.patientId, req.stayId ? { stayId: req.stayId } : undefined);
  if (!detail || detail.patient.id !== req.patientId
    || (req.stayId && detail.stay.id !== req.stayId)) {
    throw new AiFeatureError("患者不存在或住院记录不对应", 404, "patient_not_found");
  }
  const { patient, stay, snapshot } = detail;
  const trend = trendLines(detail);
  const pending = detail.alerts.filter((a) => a.status === "pending");
  const activeInterventions = unique(detail.interventions
    .filter((i) => i.startHour <= snapshot.hour
      && (i.endHour === null || i.endHour >= snapshot.hour))
    .map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预"));
  const missing = unique([
    ...(patient.age === null ? ["年龄未知"] : []),
    ...(patient.sex === "未知" ? ["性别未知"] : []),
    ...(!patient.diagnosis ? ["记录诊断未知"] : []),
    ...snapshot.sofa.missingOrgans.map((o) => `SOFA ${o}项缺失未计分`),
    ...snapshot.sofa.partialOrgans.map((o) => `SOFA ${o}项不完整，得分为下限`),
    ...snapshot.sepsis.missing.map((m) => `脓毒症筛查缺失：${m}`),
    ...snapshot.staleMetrics.map((c) => `${METRICS[c].label}观测已过期按缺失`),
    ...trend.missing,
  ]);
  const sofaLines = snapshot.sofa.subScores.map((s) =>
    `${s.label}系统 ${s.score === null ? "缺失未计分（不算正常）" : `${s.partial ? "≥" : ""}${s.score}/4`}：${s.basis}`);
  const factLines = [
    `该患者，${patient.age === null ? "年龄未知" : `${patient.age} 岁`}，${patient.sex}，`
      + `记录诊断：${patient.diagnosis || "未知"}。`,
    `当前综合风险${RISK_LABEL[snapshot.risk]}`
      + `${snapshot.riskDetail.uncertain ? "（数据不完整，等级可能被低估）" : ""}`
      + `，依据：${snapshot.riskDetail.reasons.join("；") || "无额外依据"}。`,
    `SOFA 总分 ${snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}（不完整，为下限）`} / 24；`
      + `qSOFA ${snapshot.qsofa.total} / 3。`,
    ...sofaLines,
    snapshot.sepsis.triggered
      ? `脓毒症规则筛查已触发（筛查非诊断），依据：${snapshot.sepsis.reasons.join("；")}。`
      : `脓毒症规则筛查未触发（不排除感染），依据：${snapshot.sepsis.reasons.join("；") || "无"}。`,
    ...(snapshot.baselineSofa !== null
      ? [`SOFA 基线 ${snapshot.baselineSofa}${snapshot.baselineComplete ? "" : "（基线不完整）"}，`
        + `当前 ${snapshot.sofa.total}，窗内峰值 ${snapshot.peakSofa ?? "未知"}。`]
      : ["SOFA 基线未取得，无法判定升高幅度。"]),
    `当前指标：${(["hr", "map", "rr", "spo2", "temp", "gcs", "lactate", "urine"] as MetricCode[])
      .map((c) => metricText(snapshot.latest, c)).join("；")}。`,
    ...(trend.lines.length
      ? [`24 小时趋势：${trend.lines.join("；")}。`]
      : ["24 小时趋势对比数据不足，不编造趋势。"]),
    ...(snapshot.earlyWarning.signals.length
      ? [`趋势信号：${snapshot.earlyWarning.signals.map((s) => `${s.label}——${s.evidence}`).join("；")}。`]
      : ["无趋势早期预警信号（规则评估，非机器学习模型）。"]),
    `预警共 ${detail.alerts.length} 条，待处理 ${pending.length} 条`
      + `${pending.length ? `，待处理包括：${pending.slice(0, 5).map((a) => a.title).join("、")}` : ""}。`,
    activeInterventions.length
      ? `当前干预类别：${activeInterventions.join("、")}（不含剂量）。`
      : "当前无在用干预记录（记录缺失不等于未治疗）。",
    ...(missing.length ? [`缺失项：${missing.join("；")}。`] : []),
  ];
  const header = `${stay.bed ?? "床位未知"} ${patient.name ?? "姓名未知"}病情摘要草稿`;
  const templateDraft = [
    `【${header}】`,
    ...factLines.map((line) => line.replace(/^该患者，/, "")),
    REVIEW_LINE,
  ].join("\n");
  return {
    // 喂模型事实剔除药物剂量（SOFA 依据含升压药剂量），只留类别与得分
    factsText: factLines.join("\n").replace(
      /[\d.]+\s*(?:µg|μg|mcg|mg)\s*\/[^\s，。；、）)]*/gi, "剂量略"),
    templateDraft,
    citations: unique([
      demo ? "演示种子数据（DEMO）" : "真实适配层截面数据",
      "SOFA/qSOFA 与脓毒症规则筛查（非诊断）",
      `截面时间 ${humanTime(snapshot.time)}`,
    ]),
    missing,
    intent: null,
    rows: null,
    instruction: "把事实整理成病情摘要草稿，分段写现状、器官功能、24 小时趋势、"
      + "筛查与预警、缺失项；称「该患者」，不要编号列表，不要出现床号姓名。",
    forbiddenStrings: unique([
      patient.name ?? "", stay.bed ?? "", patient.mrn ?? "",
      patient.admissionNo ?? "",
    ]),
  };
}

// ---------------------------------------------------------------- 预警解释

function alertChecklist(alert: Alert): string[] {
  const base = alert.type === "sepsis"
    ? [
        "核对血培养与抗生素的时间及配对关系",
        "复核 SOFA 基线、当前总分与各器官子分依据",
        "核对乳酸、MAP、尿量的最新值与采集时间",
        "确认预警签收状态与责任医护",
      ]
    : [
        "核对呼吸频率、收缩压、GCS 的最新值与采集时间",
        "核对意识状态记录与近期变化",
        "确认预警签收状态与责任医护",
      ];
  return unique([
    ...base,
    ...alert.evidence.missing.map((m) => `补核缺失项：${m}`),
  ]);
}

async function assembleAlertExplain(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  if (!req.alertId) {
    throw new AiFeatureError("须提供预警标识", 400, "bad_request");
  }
  const alerts = await deps.adapter.getAlerts({});
  const alert = alerts.find((a) => a.id === req.alertId);
  if (!alert
    || (req.patientId && alert.patientId !== req.patientId)
    || (req.stayId && alert.stayId !== req.stayId)) {
    throw new AiFeatureError("预警不存在", 404, "alert_not_found");
  }
  const detail = await deps.adapter.getPatientDetail(
    alert.patientId, { stayId: alert.stayId }).catch(() => null);
  const ev = alert.evidence;
  const checklist = alertChecklist(alert);
  const missing = unique([
    ...ev.missing.map((m) => `触发证据缺失：${m}`),
    ...(detail ? [] : ["当前患者截面未取得，仅依据预警证据解释"]),
    ...(ev.baselineSofa === null ? ["SOFA 基线未取得"] : []),
  ]);
  const factLines = [
    `预警：${alert.title}，等级${RISK_LABEL[alert.level]}，`
      + `状态${{ pending: "未处理", acknowledged: "已确认", ignored: "已忽略", resolved: "已处置" }[alert.status]}，`
      + `触发时间 ${humanTime(alert.time)}。`,
    `触发依据：${ev.reason || "证据缺失"}。`,
    `SOFA 基线 ${ev.baselineSofa ?? "未知"}，触发时 ${ev.currentSofa ?? "未知"}`
      + `${ev.sofaDelta !== null ? `，变化 ${ev.sofaDelta > 0 ? "+" : ""}${ev.sofaDelta}` : ""}`
      + `${ev.baselineComplete === false ? "（基线不完整）" : ""}；`
      + `qSOFA ${ev.qsofa ?? "未知"} / 3。`,
    `触发时乳酸 ${ev.lactate ?? "缺失"} mmol/L，MAP ${ev.map ?? "缺失"} mmHg，`
      + `尿量 ${ev.urine ?? "缺失"} mL/h。`,
    ev.infectionPaired === undefined
      ? "疑似感染配对情况未记录。"
      : ev.infectionPaired
        ? "疑似感染已配对（培养与抗生素）。"
        : "感染为弱信号（培养与抗生素未配对），不作为脓毒症触发依据。",
    `评估窗：${ev.window}。`,
    ...(detail
      ? [`当前截面：综合风险${RISK_LABEL[detail.snapshot.risk]}，`
        + `SOFA ${detail.snapshot.sofa.complete ? detail.snapshot.sofa.total : `≥${detail.snapshot.sofa.total}（不完整）`} / 24，`
        + `${metricText(detail.snapshot.latest, "lactate")}，`
        + `${metricText(detail.snapshot.latest, "map")}，`
        + `脓毒症筛查${detail.snapshot.sepsis.triggered ? "已触发" : "未触发"}。`]
      : []),
    `建议核查项：${checklist.join("；")}。`,
    ...(missing.length ? [`缺失项：${missing.join("；")}。`] : []),
  ];
  const templateDraft = [
    `【预警解释草稿】${alert.bed ?? "床位未知"} ${alert.patientName ?? "姓名未知"}`,
    ...factLines,
    "本解释只说明触发依据与核查项，不给处置医嘱；处置由责任医护决定。",
    REVIEW_LINE,
  ].join("\n");
  return {
    factsText: factLines.join("\n"),
    templateDraft,
    citations: unique([
      demo ? "演示预警（DEMO）" : "预警证据链（适配层）",
      alert.origin === "backend" ? "后端权威预警"
        : alert.origin === "local-rule" ? "本地规则生成预警（真实模式降级标注）"
        : "规则生成预警",
      `触发时间 ${humanTime(alert.time)}`,
    ]),
    missing,
    intent: null,
    rows: null,
    instruction: "把事实整理成预警解释草稿，分段写触发依据、当前截面、"
      + "建议核查项；只给核查项，不给处置或用药建议；不要编号列表，"
      + "不要出现床号姓名，称「该患者」。",
    forbiddenStrings: unique([alert.patientName ?? "", alert.bed ?? ""]),
  };
}

// ---------------------------------------------------------------- 科室报告

async function assembleDeptReport(
  req: AiFeatureRequest,
  deps: {
    adapter: Required<Pick<AiFeatureDeps, "adapter">>["adapter"];
    loadDepartmentFn: () => Promise<DepartmentLoadResult>;
  },
  demo: boolean,
): Promise<AssembledFacts> {
  const reportType = req.reportType ?? "daily";
  const [department, overview, alerts] = await Promise.all([
    deps.loadDepartmentFn(),
    deps.adapter.getOverview(),
    deps.adapter.getAlerts({}),
  ]);
  const stats = department.stats;
  const riskCounts = { high: 0, warn: 0, watch: 0, stable: 0 };
  let sofaIncomplete = 0;
  for (const item of overview.items) {
    riskCounts[item.snapshot.risk] += 1;
    if (!item.snapshot.sofa.complete) sofaIncomplete += 1;
  }
  const pendingByLevel = alerts
    .filter((a) => a.status === "pending")
    .reduce<Record<string, number>>((acc, a) => {
      acc[a.level] = (acc[a.level] ?? 0) + 1;
      return acc;
    }, {});
  const trend = department.qualityTrend;
  const trendLines = trend.slice(-3).map((point) =>
    `${point.label}：${point.rate === null
      ? "完成率暂不展示（严格口径分项不足或未接通）"
      : `完成率 ${fmt(point.rate, 1)}%`}`
    + `${point.denominator !== null ? `，分母 ${point.denominator}` : ""}`
    + `${point.completed !== null ? `，完成 ${point.completed}` : ""}`);
  const missing = unique([
    ...(stats.admissionsToday === null
      ? ["收治/转入/转出/出院流量未接通（ADT 未接入）"] : []),
    ...(stats.losMissing > 0 ? [`住院天数缺失 ${stats.losMissing} 人`] : []),
    ...(stats.unknownGroupPatients > 0
      ? [`医疗组未知 ${stats.unknownGroupPatients} 人`] : []),
    ...(sofaIncomplete > 0 ? [`SOFA 不完整 ${sofaIncomplete} 人`] : []),
    ...(reportType === "weekly" && !demo
      ? ["无真实周流量数据，周报以当前截面与质控趋势汇总，数据窗受限"] : []),
    ...stats.operations
      .filter((o) => o.count === null).map((o) => `${o.label}数据未接入`),
  ]);
  const title = reportType === "weekly" ? "科室周报" : "科室日报";
  const factLines = [
    `${title}汇总（${demo ? "演示数据" : "真实截面聚合"}）：`
      + `总床位 ${stats.totalBeds}，在科 ${stats.occupied} 人，空床 ${stats.emptyBeds}，`
      + `床位使用率 ${stats.usageRate === null ? "未知" : `${stats.usageRate}%`}。`,
    stats.admissionsToday === null
      ? `流量：${stats.flowNote}。`
      : `流量（${demo ? "DEMO 派生" : "系统统计"}）：今日收治 ${stats.admissionsToday}，`
        + `转入 ${stats.transfersIn}，转出 ${stats.transfersOut}，出院 ${stats.dischargesToday}。`
        + `${demo ? stats.flowNote + "。" : ""}`,
    reportType === "weekly" && !demo
      ? "周报说明：无真实周流量数据，不编造周收治/出院数；以下为当前截面与质控趋势汇总，数据窗受限。"
      : reportType === "weekly"
        ? "周报说明：演示模式无真实周流量事件，流量为 DEMO 派生口径，非运营数据。"
        : "",
    `风险分布：高风险 ${riskCounts.high} 人，警告 ${riskCounts.warn} 人，`
      + `关注 ${riskCounts.watch} 人，稳定 ${riskCounts.stable} 人；`
      + `脓毒症筛查触发 ${stats.sepsisCount} 人，SOFA 不完整 ${sofaIncomplete} 人。`,
    `平均住院日 ${stats.avgLosDays === null ? "未知" : `${fmt(stats.avgLosDays, 1)} 天`}`
      + `（缺失 ${stats.losMissing} 人不计入）。`,
    `预警：待处理 ${stats.pendingAlerts} 条`
      + `（高风险 ${pendingByLevel.high ?? 0}，警告 ${pendingByLevel.warn ?? 0}，`
      + `关注 ${pendingByLevel.watch ?? 0}，稳定 ${pendingByLevel.stable ?? 0}）；`
      + `全部预警按状态：${Object.entries(stats.alertsByStatus)
        .map(([k, v]) => `${{ pending: "未处理", acknowledged: "已确认", ignored: "已忽略", resolved: "已处置" }[k as Alert["status"]] ?? k} ${v}`)
        .join("，") || "无"}。`,
    `当前治疗：${stats.operations.map((o) =>
      `${o.label} ${o.count === null ? "未知（未接入）" : `${o.count} 人`}（${o.note}）`).join("；")}。`,
    ...(stats.groups.length
      ? [`医疗组：在科人数/高风险/脓毒症筛查/待处理预警——${stats.groups.map((g) =>
          `${g.group} ${g.patients}/${g.highRisk}/${g.sepsis}/${g.pendingAlerts}`).join("；")}。`]
      : []),
    `质控：${stats.qualityNote}`,
    ...(trendLines.length
      ? [`质控趋势（${department.qualityTrendLabel}）：${trendLines.join("；")}。`]
      : [`质控趋势无数据（${department.qualityTrendLabel}）。`]),
    ...(missing.length ? [`缺失与限制：${missing.join("；")}。`] : []),
  ].filter(Boolean);
  return {
    factsText: factLines.join("\n"),
    templateDraft: [`【${title}草稿】`, ...factLines, REVIEW_LINE].join("\n"),
    citations: unique([
      demo ? "演示种子聚合（DEMO）" : "真实截面聚合（适配层）",
      "ICU-05 严格口径（pending_review 不进分母）",
      department.qualityTrendLabel,
    ]),
    missing,
    intent: null,
    rows: null,
    instruction: `把事实整理成${title}草稿，分段写床位与流量、风险与预警、`
      + "医疗组、质控趋势、缺失与限制；只用聚合数字，不要编号列表，"
      + "不要出现患者姓名床号；流量未接通或周数据受限必须明说。",
    forbiddenStrings: [],
  };
}

// ---------------------------------------------------------------- 质控归因

function qualityFacts(summary: QualitySummary): {
  lines: string[]; missing: string[];
} {
  const trendWithRate = summary.trend.filter((p) => p.rate !== null);
  const first = trendWithRate[0];
  const last = trendWithRate[trendWithRate.length - 1];
  const bundleSorted = [...summary.bundleItems].sort((a, b) => {
    const ratio = (x: typeof a) =>
      x.completed !== null && x.applicable ? x.completed / x.applicable : 2;
    return ratio(a) - ratio(b);
  });
  const lowItems = bundleSorted.filter((item) =>
    item.completed !== null && item.applicable !== null && item.applicable > 0
    && item.completed < item.applicable);
  const missing = unique([
    ...summary.missingFields,
    ...(summary.rate === null
      ? ["完成率不可评估或被抑制，不可归因完成率变化"] : []),
    ...(summary.pendingReview === null ? ["待复核数未返回"] : []),
    ...(summary.notEvaluable === null ? ["不可评估数未返回"] : []),
    ...(summary.missingData === null ? ["数据缺失数未返回"] : []),
  ]);
  const count = (label: string, value: number | null) =>
    `${label} ${value === null ? "未返回" : value}`;
  const lines = [
    `ICU-05 质控汇总（${summary.source === "demo" ? "DEMO 派生，非正式统计" : "规则源正式统计"}），`
      + `周期 ${summary.periodLabel}，规则版本${summary.ruleVersion ? "已记录" : "未返回"}。`,
    `严格口径：pending_review 不进正式分母、单独统计。${summary.denominatorBasis}。`,
    `${count("正式分母", summary.denominator)}，${count("完成", summary.completed)}，`
      + `${count("未完成", summary.incomplete)}，完成率 `
      + `${summary.rate === null ? "暂不展示/不可评估" : `${fmt(summary.rate, 1)}%`}。${summary.rateNote}。`,
    first && last && first !== last
      ? `趋势对比：${first.label} 完成率 ${fmt(first.rate!, 1)}% → ${last.label} `
        + `${fmt(last.rate!, 1)}%（变化 ${fmt(last.rate! - first.rate!, 1)} 个百分点）。`
      : summary.rate === null
        ? "趋势归因限制：完成率被抑制或不可评估，不可归因完成率升降，只分析分项与计数。"
        : "趋势对比数据不足（可展示完成率的周期不足），不编造趋势归因。",
    ...(summary.trend.length
      ? [`趋势计数：${summary.trend.slice(-6).map((p) =>
          `${p.label} 分母 ${p.denominator ?? "未返回"} 完成 ${p.completed ?? "未返回"}`
          + ` 完成率 ${p.rate === null ? "暂不展示" : `${fmt(p.rate, 1)}%`}`).join("；")}。`]
      : ["趋势数据未返回。"]),
    lowItems.length
      ? `Bundle 分项完成较低项：${lowItems.map((item) =>
          `${item.label} 完成 ${item.completed}/${item.applicable}`
          + `（${fmt((item.completed! / item.applicable!) * 100, 1)}%）`).join("；")}。`
      : summary.bundleItems.length
        ? "Bundle 分项均已完成或无可评估分项。"
        : "Bundle 分项未返回，无法定位低完成项。",
    `${count("待复核 pending_review（不进分母）", summary.pendingReview)}，`
      + `${count("不可评估", summary.notEvaluable)}，`
      + `${count("数据缺失", summary.missingData)}，`
      + `${count("完成状态未知", summary.unknownCompletion)}，`
      + `${count("不纳入", summary.excluded)}。`,
    ...(summary.groups.length
      ? [`医疗组聚合（分母/完成/待复核）：${summary.groups.map((g) =>
          `${g.group} ${g.denominator ?? "未返回"}/${g.completed ?? "未返回"}/${g.pendingReview ?? "未返回"}`).join("；")}。`]
      : []),
    ...(summary.dataQualityIssues.length
      ? [`源表数据质量问题：${summary.dataQualityIssues.join("；")}。`] : []),
    `问题条目共 ${summary.issues.length} 条（明细含患者标识，不在此展开）。`,
    ...(missing.length ? [`缺失与限制：${missing.join("；")}。`] : []),
  ];
  return { lines, missing };
}

async function assembleQualityAttribution(
  req: AiFeatureRequest,
  deps: { loadQualityFn: (period?: string) => Promise<QualityLoadResult> },
  demo: boolean,
): Promise<AssembledFacts> {
  const result = await deps.loadQualityFn(req.period ?? undefined);
  if (!result.summary) {
    throw new AiFeatureError(
      result.unavailableReason ?? "质控规则源未接通",
      result.unavailableStatus ?? 503,
      "quality_unavailable",
    );
  }
  const { lines, missing } = qualityFacts(result.summary);
  return {
    factsText: lines.join("\n"),
    templateDraft: [
      "【ICU-05 质控归因草稿】",
      ...lines,
      "归因提示（待人工核实，非因果结论）：优先核查 Bundle 低完成分项、"
        + "待复核积压与数据缺失对分母区隔的影响；完成率被抑制时只看分项计数。",
      REVIEW_LINE,
    ].join("\n"),
    citations: unique([
      result.summary.source === "demo"
        ? "演示质控派生（DEMO，非正式统计）" : "icu-quality-dashboard 规则源",
      "严格口径：pending_review 不进正式分母、单独统计",
      "规则版本已记录",
    ]),
    missing,
    intent: null,
    rows: null,
    instruction: "把事实整理成质控归因草稿，分段写完成率与趋势、Bundle "
      + "低完成分项、待复核/不可评估/缺失、可能相关因素（待人工核实）；"
      + "完成率被抑制时明说不可归因完成率、只分析分项；不要编号列表，"
      + "不要出现患者姓名床号。",
    forbiddenStrings: [],
  };
}

// ---------------------------------------------------------------- 自然语言查询

export const NL_INTENT_DEFS: { code: string; label: string }[] = [
  { code: "sofa_increased", label: "SOFA 较基线升高" },
  { code: "bundle_incomplete", label: "Bundle 未完成" },
  { code: "high_risk", label: "高风险患者" },
  { code: "pending_alerts", label: "待处理预警" },
  { code: "sepsis_triggered", label: "脓毒症筛查触发" },
  { code: "sofa_above", label: "SOFA 达到阈值" },
  { code: "lactate_above", label: "乳酸达到阈值" },
  { code: "quality_rate", label: "ICU-05 质控完成率" },
];

const NL_SUPPORTED_TEXT =
  "支持的查询：今天谁 SOFA 涨了、Bundle 未完成有哪些、高风险有哪些、"
  + "待处理预警、脓毒症筛查触发、SOFA≥某分、乳酸>某值、质控完成率。";

const WRITE_PATTERN =
  /删除|删掉|修改|改成|更新|新增|添加|下医嘱|开医嘱|医嘱|处置掉|忽略预警|(?<!待)确认预警|(?<!待)签收|标记为|设置为|调整剂量|停药|给药|发药|写入|保存到|导出全部|清空/;

export function isWriteQuestion(question: string): boolean {
  return WRITE_PATTERN.test(question);
}

interface ParsedIntent {
  code: string;
  params: { threshold?: number; op?: ">=" | ">" };
}

function intentLabel(parsed: ParsedIntent): string {
  const def = NL_INTENT_DEFS.find((d) => d.code === parsed.code);
  const base = def?.label ?? parsed.code;
  if (parsed.params.threshold !== undefined) {
    const unit = parsed.code === "lactate_above" ? " mmol/L" : " 分";
    return `${base}（${parsed.params.op ?? ">="} ${parsed.params.threshold}${unit}）`;
  }
  return base;
}

function thresholdFrom(
  question: string, keyword: RegExp,
): { threshold: number; op: ">=" | ">" } | null {
  const match = question.match(keyword);
  if (!match) return null;
  const rest = question.slice((match.index ?? 0) + match[0].length)
    .replace(/\s+/g, "");
  const num = rest.match(/(>=|≥|>|大于等于|不低于|至少|超过|大于|高于)?(\d+(?:\.\d+)?)(分|mmol\/l)?/i);
  if (!num) return null;
  const threshold = Number(num[2] ?? num[1]);
  if (!Number.isFinite(threshold)) return null;
  const opText = num[1] ?? "";
  const op = /^(>|超过|大于|高于)$/.test(opText.trim()) ? ">" : ">=";
  return { threshold, op };
}

/** 规则解析意图（白名单）；无法识别返回 null，写操作由调用方先行拒绝 */
export function parseNlIntentByRules(question: string): ParsedIntent | null {
  const q = question.trim();
  if (/bundle/i.test(q) && /未完成|没完成|未达标| incomplete/i.test(q)) {
    return { code: "bundle_incomplete", params: {} };
  }
  if (/质控|完成率|icu-?05/i.test(q)) return { code: "quality_rate", params: {} };
  if (/待处理|未处理|待签收/.test(q) && /预警|报警/.test(q)) {
    return { code: "pending_alerts", params: {} };
  }
  if (/脓毒症/.test(q) && /触发|阳性|筛查/.test(q)) {
    return { code: "sepsis_triggered", params: {} };
  }
  if (/高风险|风险高|最危险|危重/.test(q)) return { code: "high_risk", params: {} };
  if (/sofa/i.test(q) && /涨|升|增加|变差|恶化|↑/.test(q)) {
    return { code: "sofa_increased", params: {} };
  }
  if (/乳酸|lactate/i.test(q)) {
    const found = thresholdFrom(q, /乳酸|lactate/i);
    if (found && found.threshold >= 0.5 && found.threshold <= 20) {
      return { code: "lactate_above", params: found };
    }
    if (/高|升高|异常/.test(q)) {
      // 阈值取既有乳酸参考上限 2 mmol/L（lib/types.ts METRICS），明示口径
      return { code: "lactate_above", params: { threshold: 2, op: ">" } };
    }
    return null;
  }
  if (/sofa/i.test(q)) {
    const found = thresholdFrom(q, /sofa/i);
    if (found && Number.isInteger(found.threshold)
      && found.threshold >= 0 && found.threshold <= 24) {
      return { code: "sofa_above", params: found };
    }
    return null;
  }
  if (/预警|报警/.test(q)) return { code: "pending_alerts", params: {} };
  return null;
}

/** 校验模型分类 JSON：只认白名单意图与有界阈值，其余一律拒绝 */
export function validateClassifiedIntent(raw: unknown): ParsedIntent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const code = typeof record.code === "string" ? record.code : "";
  if (!NL_INTENT_DEFS.some((d) => d.code === code)) return null;
  const paramsRaw = record.params && typeof record.params === "object"
    && !Array.isArray(record.params)
    ? record.params as Record<string, unknown> : {};
  if (code === "sofa_above" || code === "lactate_above") {
    const threshold = Number(paramsRaw.threshold);
    const op = paramsRaw.op === ">" ? ">" : ">=";
    if (code === "sofa_above"
      && (!Number.isInteger(threshold) || threshold < 0 || threshold > 24)) {
      return null;
    }
    if (code === "lactate_above"
      && (!Number.isFinite(threshold) || threshold < 0.5 || threshold > 20)) {
      return null;
    }
    return { code, params: { threshold, op } };
  }
  return { code, params: {} };
}

async function classifyWithLlm(
  llm: LlmChatClient, question: string,
): Promise<ParsedIntent | null> {
  const result = await llm.chat([
    {
      role: "system",
      content: "你是查询意图分类器。只输出严格 JSON，不要解释。"
        + `意图白名单：${NL_INTENT_DEFS.map((d) => d.code).join("、")}。`
        + "sofa_above/lactate_above 须带 params.threshold（SOFA 为 0-24 整数，"
        + "乳酸为 0.5-20）与 params.op（\">=\" 或 \">\"）。"
        + "无法归入白名单时输出 {\"code\":null}。",
    },
    { role: "user", content: question },
  ], { temperature: 0, maxTokens: 200 });
  const text = result.content.trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return validateClassifiedIntent(JSON.parse(text));
  } catch {
    return null;
  }
}

const ROW_CAP = 100;

async function executeNlIntent(
  parsed: ParsedIntent,
  deps: {
    adapter: Required<Pick<AiFeatureDeps, "adapter">>["adapter"];
    loadQualityFn: (period?: string) => Promise<QualityLoadResult>;
  },
  period?: string | null,
): Promise<{ rows: AiFeatureRow[]; total: number; notes: string[]; missing: string[] }> {
  const label = intentLabel(parsed);
  if (parsed.code === "bundle_incomplete" || parsed.code === "quality_rate") {
    const result = await deps.loadQualityFn(period ?? undefined);
    if (!result.summary) {
      throw new AiFeatureError(
        result.unavailableReason ?? "质控规则源未接通",
        result.unavailableStatus ?? 503,
        "quality_unavailable",
      );
    }
    const summary = result.summary;
    if (parsed.code === "quality_rate") {
      const rows = summary.bundleItems.map((item) => ({
        bed: null,
        name: item.label,
        detail: item.completed === null || item.applicable === null
          ? "完成数/适用数未返回"
          : `完成 ${item.completed}/${item.applicable}`,
      }));
      return {
        rows: rows.slice(0, ROW_CAP),
        total: rows.length,
        notes: [
          summary.rate === null
            ? `ICU-05 完成率暂不展示/不可评估。${summary.rateNote}`
            : `ICU-05 完成率 ${fmt(summary.rate, 1)}%（严格口径，pending_review 不进分母）。`,
          `正式分母 ${summary.denominator ?? "未返回"}，完成 ${summary.completed ?? "未返回"}，`
            + `待复核 ${summary.pendingReview ?? "未返回"}（单独统计）。`,
        ],
        missing: summary.missingFields,
      };
    }
    const incomplete = summary.patients.filter((p) =>
      p.candidateStatus === "confirmed"
      && ((p.completedItems !== null && p.totalItems !== null
        && p.completedItems < p.totalItems)
        || /未完成/.test(p.bundleSummary)));
    const rows = incomplete.map((p) => ({
      bed: p.bed,
      name: p.name,
      detail: `${p.bundleSummary}${p.issue ? `；${p.issue}` : ""}`,
    }));
    return {
      rows: rows.slice(0, ROW_CAP),
      total: rows.length,
      notes: [
        `已确认纳入且 Bundle 未完成 ${rows.length} 人；`
          + `待复核 ${summary.pendingReview ?? "未返回"} 人不进正式分母、未计入未完成。`,
      ],
      missing: summary.missingFields,
    };
  }

  const overview: Overview = await deps.adapter.getOverview();
  const items = overview.items;
  const rowOf = (
    item: Overview["items"][number], detail: string,
  ): AiFeatureRow => ({ bed: item.stay.bed, name: item.patient.name, detail });
  const sofaText = (item: Overview["items"][number]) =>
    `SOFA ${item.snapshot.sofa.complete ? item.snapshot.sofa.total : `≥${item.snapshot.sofa.total}（不完整）`}`;
  let rows: AiFeatureRow[] = [];
  const notes: string[] = [];
  const missing: string[] = [];

  switch (parsed.code) {
    case "sofa_increased": {
      const comparable = items.filter((i) => i.snapshot.baselineSofa !== null);
      rows = comparable
        .filter((i) => i.snapshot.sofa.total > (i.snapshot.baselineSofa ?? 0))
        .sort((a, b) =>
          (b.snapshot.sofa.total - (b.snapshot.baselineSofa ?? 0))
          - (a.snapshot.sofa.total - (a.snapshot.baselineSofa ?? 0)))
        .map((i) => rowOf(i,
          `SOFA 基线 ${i.snapshot.baselineSofa} → 当前 ${i.snapshot.sofa.total}`
          + `（Δ+${i.snapshot.sofa.total - (i.snapshot.baselineSofa ?? 0)}）`
          + `${i.snapshot.baselineComplete ? "" : "，基线不完整"}`));
      const noBaseline = items.length - comparable.length;
      if (noBaseline > 0) {
        missing.push(`${noBaseline} 人无 SOFA 基线，无法对比升高`);
        notes.push(`${noBaseline} 人无基线未计入（缺失不等于未升高）。`);
      }
      break;
    }
    case "high_risk":
      rows = items.filter((i) => i.snapshot.risk === "high")
        .map((i) => rowOf(i,
          `${sofaText(i)}，脓毒症筛查${i.snapshot.sepsis.triggered ? "已触发" : "未触发"}，`
          + `待处理预警 ${i.pendingAlertCount} 条`));
      notes.push(`警告等级另有 ${items.filter((i) => i.snapshot.risk === "warn").length} 人，未计入高风险。`);
      break;
    case "sepsis_triggered":
      rows = items.filter((i) => i.snapshot.sepsis.triggered)
        .map((i) => rowOf(i,
          `${sofaText(i)}，${i.snapshot.sepsis.reasons.join("；")}`));
      notes.push("规则筛查触发非诊断，须床旁复核。");
      break;
    case "sofa_above": {
      const { threshold = 0, op = ">=" } = parsed.params;
      rows = items
        .filter((i) => op === ">"
          ? i.snapshot.sofa.total > threshold
          : i.snapshot.sofa.total >= threshold)
        .sort((a, b) => b.snapshot.sofa.total - a.snapshot.sofa.total)
        .map((i) => rowOf(i,
          `${sofaText(i)} / 24，风险${RISK_LABEL[i.snapshot.risk]}`));
      const incomplete = items.filter((i) => !i.snapshot.sofa.complete).length;
      if (incomplete > 0) {
        notes.push(`${incomplete} 人 SOFA 不完整，总分为下限，可能低估。`);
      }
      break;
    }
    case "lactate_above": {
      const { threshold = 2, op = ">" } = parsed.params;
      rows = items
        .filter((i) => {
          const value = i.snapshot.latest.lactate;
          return value !== null && value !== undefined
            && (op === ">" ? value > threshold : value >= threshold);
        })
        .sort((a, b) =>
          (b.snapshot.latest.lactate ?? 0) - (a.snapshot.latest.lactate ?? 0))
        .map((i) => rowOf(i,
          `乳酸 ${i.snapshot.latest.lactate!.toFixed(1)} mmol/L，${sofaText(i)}`));
      const noLactate = items.filter(
        (i) => i.snapshot.latest.lactate === null
          || i.snapshot.latest.lactate === undefined).length;
      if (noLactate > 0) {
        missing.push(`${noLactate} 人乳酸缺失或过期，未计入`);
        notes.push(`${noLactate} 人乳酸缺失未计入（缺失不等于正常）。`);
      }
      break;
    }
    case "pending_alerts": {
      const alerts = await deps.adapter.getAlerts({ status: "pending" });
      const pending = alerts.filter((a) => a.status === "pending");
      rows = pending.map((a) => ({
        bed: a.bed,
        name: a.patientName,
        detail: `${a.title}（${RISK_LABEL[a.level]}，触发 ${humanTime(a.time)}）：${a.evidence.reason}`,
      }));
      break;
    }
    default:
      throw new AiFeatureError(`不支持的查询意图：${label}`, 400, "bad_request");
  }
  return { rows: rows.slice(0, ROW_CAP), total: rows.length, notes, missing };
}

async function assembleNlQuery(
  req: AiFeatureRequest,
  deps: {
    adapter: Required<Pick<AiFeatureDeps, "adapter">>["adapter"];
    loadQualityFn: (period?: string) => Promise<QualityLoadResult>;
  },
  llm: LlmChatClient | null,
  demo: boolean,
): Promise<AssembledFacts> {
  const question = (req.question ?? "").trim();
  if (!question) {
    throw new AiFeatureError("须提供查询问题", 400, "bad_request");
  }
  if (isWriteQuestion(question)) {
    const draft = "该问题属于写操作，已拒绝：自然语言查询只查不改，"
      + "不能删除、修改数据或下医嘱。处置请在预警中心/宿主系统按权限操作。\n"
      + NL_SUPPORTED_TEXT;
    return {
      factsText: draft,
      templateDraft: draft,
      citations: ["只读查询白名单（服务端确定性执行）"],
      missing: [],
      intent: { code: "write_refused", label: "写操作已拒绝（只查不改）", params: {} },
      rows: null,
      instruction: "",
      forbiddenStrings: [],
      deterministic: true,
    };
  }
  // 规则优先（确定性、问题原文不出本机）；规则不识再让模型分类并白名单校验
  let parsed = parseNlIntentByRules(question);
  if (!parsed && llm) {
    try {
      parsed = await classifyWithLlm(llm, question);
    } catch {
      parsed = null; // 分类失败按未识别处理，不编造查询
    }
  }
  if (!parsed) {
    const draft = `未识别该查询，未执行任何检索。${NL_SUPPORTED_TEXT}`;
    return {
      factsText: draft,
      templateDraft: draft,
      citations: ["只读查询白名单（服务端确定性执行）"],
      missing: [],
      intent: null,
      rows: null,
      instruction: "",
      forbiddenStrings: [],
    };
  }
  const executed = await executeNlIntent(parsed, deps, req.period);
  const label = intentLabel(parsed);
  const listLines = executed.rows.slice(0, 20).map((row) =>
    `${row.bed ?? "床位未知"} ${row.name ?? "姓名未知"}：${row.detail}`);
  const templateDraft = [
    `【查询结果】${label}：共 ${executed.total} 条。`,
    ...(listLines.length ? listLines : ["无符合条件的结果（缺失项见下，不等于全部正常）。"]),
    ...(executed.total > listLines.length
      ? [`其余 ${executed.total - listLines.length} 条见结果列表。`] : []),
    ...executed.notes,
    REVIEW_LINE,
  ].join("\n");
  // 润色事实只含聚合计数与口径，rows（床号/姓名/明细）不喂模型
  const factsText = [
    `查询意图：${label}。`,
    `结果总数 ${executed.total} 条。`,
    ...executed.notes,
    ...(executed.missing.length ? [`缺失项：${executed.missing.join("；")}。`] : []),
  ].join("\n");
  return {
    factsText,
    templateDraft,
    citations: unique([
      demo ? "演示种子数据（DEMO）" : "真实适配层数据",
      "服务端确定性查询（白名单意图）",
    ]),
    missing: executed.missing,
    intent: { code: parsed.code, label, params: { ...parsed.params } },
    rows: executed.rows,
    instruction: "把查询聚合事实整理成一句到三句的结果摘要，说明总数与口径限制；"
      + "不要列举患者，不要编号列表，不要出现床号姓名。",
    forbiddenStrings: unique(executed.rows.flatMap((r) => [r.name ?? "", r.bed ?? ""])),
  };
}

// ---------------------------------------------------------------- 患者文书六项

async function loadPatientDetail(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
): Promise<PatientDetail> {
  if (!req.patientId) {
    throw new AiFeatureError("须提供患者标识", 400, "bad_request");
  }
  const detail = await deps.adapter.getPatientDetail(
    req.patientId, req.stayId ? { stayId: req.stayId } : undefined);
  if (!detail || detail.patient.id !== req.patientId
    || (req.stayId && detail.stay.id !== req.stayId)) {
    throw new AiFeatureError("患者不存在或住院记录不对应", 404, "patient_not_found");
  }
  return detail;
}

interface PatientContext {
  detail: PatientDetail;
  header: string;
  statusLine: string;
  organLine: string;
  trend: { lines: string[]; missing: string[] };
  activeInterventions: string[];
  pendingTitles: string[];
  missing: string[];
  forbiddenStrings: string[];
  citations: string[];
}

function patientContext(detail: PatientDetail, demo: boolean): PatientContext {
  const { patient, stay, snapshot } = detail;
  const trend = trendLines(detail);
  const pending = detail.alerts.filter((a) => a.status === "pending");
  const missing = unique([
    ...(patient.age === null ? ["年龄未知"] : []),
    ...(patient.sex === "未知" ? ["性别未知"] : []),
    ...(!patient.diagnosis ? ["记录诊断未知"] : []),
    ...snapshot.sofa.missingOrgans.map((o) => `SOFA ${o}项缺失未计分`),
    ...snapshot.sofa.partialOrgans.map((o) => `SOFA ${o}项不完整，得分为下限`),
    ...snapshot.sepsis.missing.map((m) => `脓毒症筛查缺失：${m}`),
    ...snapshot.staleMetrics.map((c) => `${METRICS[c].label}观测已过期按缺失`),
    ...trend.missing,
  ]);
  return {
    detail,
    header: `${stay.bed ?? "床位未知"} ${patient.name ?? "姓名未知"}`,
    statusLine:
      `该患者，${patient.age === null ? "年龄未知" : `${patient.age} 岁`}，${patient.sex}，`
      + `记录诊断：${patient.diagnosis || "未知"}；综合风险${RISK_LABEL[snapshot.risk]}`
      + `${snapshot.riskDetail.uncertain ? "（数据不完整，等级可能被低估）" : ""}，`
      + `SOFA ${snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}（不完整，为下限）`} / 24，`
      + `qSOFA ${snapshot.qsofa.total} / 3，脓毒症规则筛查${snapshot.sepsis.triggered ? "已触发（筛查非诊断）" : "未触发（不排除感染）"}。`,
    organLine: snapshot.sofa.subScores.map((s) =>
      `${s.label}系统 ${s.score === null ? "缺失未计分（不算正常）" : `${s.partial ? "≥" : ""}${s.score}/4`}`).join("；") + "。",
    trend,
    activeInterventions: unique(detail.interventions
      .filter((i) => i.startHour <= snapshot.hour
        && (i.endHour === null || i.endHour >= snapshot.hour))
      .map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预")),
    pendingTitles: pending.map((a) => a.title),
    missing,
    forbiddenStrings: unique([
      patient.name ?? "", stay.bed ?? "", patient.mrn ?? "",
      patient.admissionNo ?? "",
    ]),
    citations: unique([
      demo ? "演示种子数据（演示）" : "真实适配层截面数据",
      `截面时间 ${humanTime(snapshot.time)}`,
    ]),
  };
}

function vitalsLine(detail: PatientDetail): string {
  return `当前指标：${(["hr", "map", "rr", "spo2", "temp", "gcs", "lactate", "urine"] as MetricCode[])
    .map((c) => metricText(detail.snapshot.latest, c)).join("；")}。`;
}

function finishPatientDraft(
  ctx: PatientContext, title: string, factLines: string[],
  instruction: string, extraMissing: string[] = [],
): AssembledFacts {
  const missing = unique([...ctx.missing, ...extraMissing]);
  const lines = [
    ...factLines,
    ...(missing.length ? [`缺失项：${missing.join("；")}。`] : []),
  ];
  return {
    factsText: lines.join("\n").replace(
      /[\d.]+\s*(?:µg|μg|mcg|mg)\s*\/[^\s，。；、）)]*/gi, "剂量略"),
    templateDraft: [
      `【${ctx.header}${title}】`,
      ...lines.map((line) => line.replace(/^该患者，/, "")),
      REVIEW_LINE,
    ].join("\n"),
    citations: ctx.citations,
    missing,
    intent: null,
    rows: null,
    instruction: `${instruction}称「该患者」，不要编号列表，不要出现床号姓名。`,
    forbiddenStrings: ctx.forbiddenStrings,
  };
}

async function assembleHandover(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { snapshot } = ctx.detail;
  return finishPatientDraft(ctx, "交班草稿", [
    `现状：${ctx.statusLine}`,
    vitalsLine(ctx.detail),
    `背景：记录诊断${ctx.detail.patient.diagnosis || "未知"}，`
      + `入科时间${ctx.detail.stay.admitTime ? humanTime(ctx.detail.stay.admitTime) : "未知"}，`
      + `当前干预类别：${ctx.activeInterventions.join("、") || "无在用干预记录（记录缺失不等于未治疗）"}（不含剂量）。`,
    `评估：${ctx.organLine}`
      + `${ctx.trend.lines.length ? `24 小时趋势：${ctx.trend.lines.join("；")}。` : "24 小时趋势对比数据不足。"}`
      + `待处理预警 ${ctx.pendingTitles.length} 条${ctx.pendingTitles.length ? `（${ctx.pendingTitles.slice(0, 5).join("、")}）` : ""}。`,
    `建议核查：${unique([
      ...(snapshot.sepsis.triggered ? ["复核脓毒症筛查依据与培养、抗生素配对"] : []),
      ...(ctx.pendingTitles.length ? ["逐条确认待处理预警签收与责任人"] : []),
      ...ctx.missing.slice(0, 4).map((m) => `补核${m}`),
      "核对管路、通气与血管活性药在用状态",
    ]).join("；")}。本项只列核查事项，不下医嘱。`,
  ], "按现状、背景、评估、建议核查四段整理交班草稿；建议段只写核查事项，不写处置或用药指令；");
}

async function assembleRounds(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { snapshot } = ctx.detail;
  const abnormalOrgans = snapshot.sofa.subScores
    .filter((s) => (s.score ?? 0) >= 2)
    .map((s) => `${s.label}系统 ${s.score}/4`);
  return finishPatientDraft(ctx, "查房要点草稿", [
    ctx.statusLine,
    vitalsLine(ctx.detail),
    `重点关注：${unique([
      ...abnormalOrgans,
      ...(snapshot.earlyWarning.signals.map((s) => `${s.label}（${s.evidence}）`)),
      ...(snapshot.sepsis.triggered ? ["脓毒症筛查已触发，床旁复核"] : []),
      ...(ctx.pendingTitles.length ? [`待处理预警 ${ctx.pendingTitles.length} 条`] : []),
    ]).join("；") || "暂无突出信号（缺失项不算正常）"}。`,
    ctx.trend.lines.length
      ? `24 小时变化：${ctx.trend.lines.join("；")}。`
      : "24 小时变化对比数据不足，不编造趋势。",
    `查房核查：${unique([
      "核对意识、呼吸支持与循环状态",
      "核对出入量与尿量记录完整性",
      ...ctx.missing.slice(0, 4).map((m) => `补核${m}`),
    ]).join("；")}。`,
  ], "整理成查房要点草稿，分段写现状、重点关注、24 小时变化、查房核查；只列核查事项，不给处置指令；");
}

async function assembleOrderCheck(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const hour = detail.snapshot.hour;
  const active = detail.interventions.filter(
    (i) => i.startHour <= hour && (i.endHour === null || i.endHour >= hour));
  const recent = detail.interventions
    .filter((i) => i.startHour <= hour && i.startHour > hour - 24);
  const hasCulture = detail.interventions.some((i) => i.type === "culture");
  const hasAntibiotic = detail.interventions.some((i) => i.type === "antibiotic");
  const checks = unique([
    ...(detail.snapshot.sepsis.triggered && !hasCulture
      ? ["筛查已触发但无血培养记录，核对是否已送检或记录缺失"] : []),
    ...(detail.snapshot.sepsis.triggered && !hasAntibiotic
      ? ["筛查已触发但无抗生素记录，核对医嘱与执行记录"] : []),
    ...(hasAntibiotic && !hasCulture
      ? ["有抗生素记录但无血培养记录，核对培养送检与配对"] : []),
    ...(active.some((i) => i.type === "ventilation")
      ? ["核对通气参数记录与氧合指标是否同步更新"] : []),
    ...(active.some((i) => ["norepinephrine", "epinephrine", "dopamine", "dobutamine"].includes(i.type))
      ? ["核对血管活性药在用状态与血压、乳酸复查记录"] : []),
    ...(ctx.pendingTitles.length ? ["核对待处理预警是否已有对应处置记录"] : []),
    ...ctx.missing.slice(0, 3).map((m) => `数据缺失影响核查：${m}`),
  ]);
  return finishPatientDraft(ctx, "医嘱核查提示草稿", [
    ctx.statusLine,
    `当前在用干预类别：${ctx.activeInterventions.join("、") || "无记录（记录缺失不等于未治疗）"}；`
      + `近 24 小时新增干预类别：${unique(recent.map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预")).join("、") || "无"}（均不含剂量）。`,
    `核查提示：${checks.join("；") || "未发现记录层面的不一致，仍须人工核对原始医嘱"}。`,
    "核查范围限制：本系统仅有抗感染、血管活性药、通气、液体复苏、培养与肾脏替代类别记录，"
      + "其他医嘱未接入，不能据此判断医嘱完整或合理；本提示只提示核对，不下医嘱、不调剂量。",
  ], "整理成医嘱核查提示草稿，分段写在用类别、核查提示、范围限制；只提示核对，严禁给出用药、剂量或处置指令；",
  ["其他医嘱未接入，核查范围受限"]);
}

const LAB_CODES: MetricCode[] = [
  "lactate", "creatinine", "bilirubin", "platelets", "pfRatio",
];

async function assembleLabInterpretation(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const hour = detail.snapshot.hour;
  const lines: string[] = [];
  const labMissing: string[] = [];
  for (const code of LAB_CODES) {
    const meta = METRICS[code];
    const value = detail.snapshot.latest[code];
    if (value === null || value === undefined) {
      labMissing.push(`${meta.label}缺失或过期，不解读`);
      continue;
    }
    const [low, high] = meta.ref ?? [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    const flag = value < low ? "低于参考范围" : value > high ? "高于参考范围" : "在参考范围内";
    const points = (detail.series[code] ?? [])
      .filter((p) => p.hour <= hour).sort((a, b) => a.hour - b.hour);
    const before = [...points].reverse().find((p) => p.hour <= hour - 24);
    lines.push(
      `${meta.label} ${value.toFixed(meta.decimals)} ${meta.unit}（参考 ${low}–${high}，${flag}）`
      + `${before && before.hour !== points[points.length - 1]?.hour
        ? `，24 小时前 ${before.value.toFixed(meta.decimals)} ${meta.unit}` : "，无 24 小时对比"}`);
  }
  return finishPatientDraft(ctx, "检验异常解读草稿", [
    ctx.statusLine,
    lines.length
      ? `检验结果：${lines.join("；")}。`
      : "可用检验指标全部缺失，不解读、不按正常处理。",
    `器官关联：${ctx.organLine}`,
    "解读限制：仅按参考范围与 24 小时变化整理，异常原因须结合临床判断；"
      + "电解质、血常规全项、凝血全项等未接入指标不在解读范围。",
  ], "整理成检验异常解读草稿，分段写异常项、24 小时变化、器官关联、解读限制；不确诊、不给治疗指令；",
  labMissing);
}

async function assembleTransferSummary(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const admit = detail.stay.admitTime ? new Date(detail.stay.admitTime).getTime() : NaN;
  const snap = new Date(detail.snapshot.time).getTime();
  const days = Number.isFinite(admit) && Number.isFinite(snap) && snap >= admit
    ? Math.floor((snap - admit) / 86_400_000) : null;
  return finishPatientDraft(ctx, "转科/出院小结草稿", [
    `入科情况：${ctx.statusLine}`
      + `入科时间${detail.stay.admitTime ? humanTime(detail.stay.admitTime) : "未知"}`
      + `${days !== null ? `，至截面约 ${days} 天` : "，住院天数未知"}。`,
    `诊疗经过：干预类别包括${unique(detail.interventions
      .map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预")).join("、") || "无记录"}（不含剂量）；`
      + `SOFA 峰值 ${detail.snapshot.peakSofa ?? "未知"}，当前 ${detail.snapshot.sofa.total}。`,
    `当前状态：${vitalsLine(detail)}${ctx.organLine}`
      + `待处理预警 ${ctx.pendingTitles.length} 条。`,
    "待人工填写：转科/出院诊断、转归、后续治疗与随访安排系统未记录，须医护填写，"
      + "不得由草稿推断；小结须经医护审核签字后使用。",
  ], "整理成转科或出院小结草稿，分段写入科情况、诊疗经过、当前状态、待人工填写；不推断转归与后续治疗；",
  ["转归与随访安排未记录"]);
}

async function assembleFamilyCommunication(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const riskPlain: Record<string, string> = {
    high: "病情较重，团队正在密切监护",
    warn: "病情需要重点关注",
    watch: "病情相对平稳但仍需观察",
    stable: "目前相对稳定",
  };
  return finishPatientDraft(ctx, "家属沟通要点草稿", [
    `病情概况（通俗表述）：记录诊断为${ctx.detail.patient.diagnosis || "尚不明确"}，`
      + `${riskPlain[ctx.detail.snapshot.risk]}；器官功能评分 SOFA ${ctx.detail.snapshot.sofa.total} 分`
      + `${ctx.detail.snapshot.sofa.complete ? "" : "（数据不完整，实际可能更高）"}。`,
    `正在进行的治疗类别：${ctx.activeInterventions.join("、") || "以监护观察为主（记录不完整时以医护说明为准）"}。`,
    "沟通要点：说明当前主要问题与变化、正在采取的措施、接下来观察的重点；"
      + "预后存在不确定性，不作确定性承诺；询问家属对病情与治疗目标的理解和意愿。",
    `需向家属核实：既往病史、过敏史、长期用药与联系人信息`
      + `${ctx.missing.length ? `；系统缺失项包括${ctx.missing.slice(0, 3).join("、")}，沟通时如实说明` : ""}。`,
  ], "整理成家属沟通要点草稿，用通俗中文，分段写病情概况、治疗类别、沟通要点、需核实事项；不作预后确定性承诺；");
}


// ---------------------------------------------------------------- 抗生素时效解读 / 病情变化归因 / 相似病例

async function assembleAntibioticTimeliness(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const workspace = buildWorkspace({
    mode: demo ? "demo" : "real",
    patient: detail.patient, stay: detail.stay, series: detail.series,
    interventions: detail.interventions, latestHour: detail.snapshot.hour,
    stays: detail.stays,
  });
  const timeliness = antibioticTimeliness({
    interventions: detail.interventions,
    cultureExams: workspace.exams.filter((e) => e.category === "培养"),
    nowHour: detail.snapshot.hour,
    suspectedInfectionHour: detail.snapshot.suspectedInfectionHour,
    // 真实模式培养回报未接入（workspace exams 为空），明示不编造
    cultureReportAvailable: demo,
  });
  const activeCourses = timeliness.courses.filter((c) => c.active);
  const checks: string[] = [];
  if (timeliness.firstDoseStatus === "late"
    || timeliness.firstDoseStatus === "overdue-missing") {
    checks.push("复盘首剂卡点（识别、医嘱、配药、执行各环节记录）");
  }
  if (timeliness.culture.reportStatus === "已回报"
    || timeliness.culture.reportStatus === "初步回报") {
    checks.push("培养已回报，核查药敏结果，由医护评估降阶梯机会（只提示核查，不下医嘱）");
  } else if (timeliness.culture.sentHour !== null) {
    checks.push("追踪培养回报，回报前不据此排除感染");
  } else {
    checks.push("核对血培养是否已送检及送检时机（抗生素前）");
  }
  if (activeCourses.length) {
    checks.push("核查当前疗程继续用药指征、复查安排与停药评估时机");
  }
  return finishPatientDraft(ctx, "抗生素时效解读草稿", [
    ctx.statusLine,
    `时效（规则计算，识别时刻为${timeliness.recognitionBasis}）：${timeliness.lines.join("")}`,
    `建议核查：${unique(checks).join("；")}。本项只提示核查，不下医嘱、不调剂量。`,
  ], "整理成抗生素时效解读草稿，分段写首剂是否及时、疗程、培养回报与建议核查；"
    + "只提示核查，严禁给出用药、剂量、停药或降阶梯处置指令；",
  timeliness.missing);
}


async function assembleNutritionSummary(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const input = demo
    ? demoNutrition(ctx.detail.patient.id, ctx.detail.snapshot.hour)
    : REAL_NUTRITION_MISSING;
  const checks = nutritionChecks(input);
  const det = demo
    ? demoNutritionDetail(ctx.detail.patient.id, ctx.detail.snapshot.hour, ctx.detail.patient.age)
    : null;
  const nrs = det ? nrs2002(det.nrs) : null;
  return finishPatientDraft(ctx, "营养评估摘要草稿", [
    ctx.statusLine,
    `营养核查（规则评估${demo ? "，演示派生数据" : ""}）：`
      + checks.map((c) => `${c.label}——${c.detail}`).join("；") + "。",
    nrs
      ? `营养风险筛查：${nrs.score === null ? "要素不全待核实" : `总分 ${nrs.score} 分，${nrs.risk}`}；`
        + nrs.elements.map((c) => c.detail).join("；") + "。"
      : "营养风险筛查要素未接入，待核实。",
    det
      ? `途径与耐受：肠内速率 ${det.enteralRateMlH} 毫升每小时，中断`
        + (det.interruptions?.length
          ? det.interruptions.map((x) => `${x.reason} ${x.hours} 小时`).join("、")
          : "无记录") + "。"
      : "途径、速率与耐受记录未接入。",
    "建议核查：启动时效、热量蛋白达标、喂养耐受与电解质；"
      + "本项只汇总核查结果，不开营养处方、不调速率。",
  ], "整理成营养评估摘要草稿，分段写启动与途径、达标、耐受与再喂养、建议核查；"
    + "严禁给出配方、剂量或速率指令；",
  demo ? [] : ["营养结构化数据未接入"]);
}

async function assembleRespiratorySummary(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const workspace = buildWorkspace({
    mode: demo ? "demo" : "real",
    patient: detail.patient, stay: detail.stay, series: detail.series,
    interventions: detail.interventions, latestHour: detail.snapshot.hour,
    stays: detail.stays,
  });
  const vent = detail.interventions.find((i) => i.type === "ventilation"
    && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const param = (label: string) => {
    const m = workspace.vent.params.find((x) => x.label === label)?.value.match(/[\d.]+/);
    return m ? Number(m[0]) : null;
  };
  const sbt = sbtScreen({
    ventilated: demo || vent ? Boolean(vent) : null,
    ventHours: vent ? detail.snapshot.hour - vent.startHour : null,
    fio2: detail.snapshot.latest.fio2 ?? param("FiO₂"),
    peep: demo ? param("PEEP") : null,
    pfRatio: detail.snapshot.latest.pfRatio ?? null,
    rr: detail.snapshot.latest.rr ?? null,
    spo2: detail.snapshot.latest.spo2 ?? null,
    map: detail.snapshot.latest.map ?? null,
    rass: null,
    onVasopressor: detail.interventions.some((i) =>
      ["norepinephrine", "epinephrine", "dopamine"].includes(i.type)
      && (i.endHour === null || i.endHour >= detail.snapshot.hour)),
  });
  const vap = vapChecks(Boolean(vent), demo ? demoVapRecorded(detail.patient.id) : null);
  const airway = airwayChecks(demo ? demoAirway(detail.patient.id, Boolean(vent)) : REAL_AIRWAY_MISSING);
  const extubation = extubationRiskChecks({
    age: detail.patient.age,
    ventHours: vent ? detail.snapshot.hour - vent.startHour : null,
    cough: null, secretions: null,
    fluidBalance24: workspace.fluidTotals.balance24,
    pfRatio: detail.snapshot.latest.pfRatio ?? null,
  });
  return finishPatientDraft(ctx, "呼吸支持评估摘要草稿", [
    ctx.statusLine,
    `通气状态：${workspace.vent.mode}；`
      + workspace.vent.params.map((x) => `${x.label} ${x.value}`).join("，") + "。",
    `脱机初筛（规则评估）：${sbt.status}；`
      + sbt.checks.map((c) => c.detail).join("；") + "。",
    `VAP预防核查：${vap.map((c) => `${c.label}${c.level === "ok" ? "已记录" : c.level === "warn" ? "未记录" : "待核实"}`).join("、")}。`,
    `气道管理：${airway.map((c) => c.detail).join("；")}。`,
    `拔管后风险因素：${extubation.map((c) => c.detail).join("；")}。`,
    "建议核查：氧合趋势、脱机条件与镇静深度、VAP预防逐项落实；"
      + "本项只汇总评估，不下脱机或拔管决定。",
  ], "整理成呼吸支持评估摘要草稿，分段写通气状态、脱机初筛、VAP预防、建议核查；"
    + "严禁给出脱机、拔管或参数调整指令；",
  demo ? [] : ["呼吸机参数接口未接入", "RASS未接入"]);
}


async function nutritionContext(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean) {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const det = demo
    ? demoNutritionDetail(ctx.detail.patient.id, ctx.detail.snapshot.hour, ctx.detail.patient.age)
    : null;
  const input = det ? det.base : REAL_NUTRITION_MISSING;
  const workspace = buildWorkspace({
    mode: demo ? "demo" : "real", patient: ctx.detail.patient, stay: ctx.detail.stay,
    series: ctx.detail.series, interventions: ctx.detail.interventions,
    latestHour: ctx.detail.snapshot.hour, stays: ctx.detail.stays,
  });
  return { ctx, det, input, workspace, checks: nutritionChecks(input) };
}

async function assembleNutritionGap(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, det, checks } = await nutritionContext(req, deps, demo);
  const gapLines = det && det.days.length
    ? det.days.map((d) => `第${d.day}天热量目标 ${d.kcalTarget} 给予 ${d.kcalDelivered}、蛋白目标 ${d.proteinTarget} 给予 ${d.proteinDelivered}`).join("；")
    : "逐日目标与给予量未接入，差距未知";
  return finishPatientDraft(ctx, "达标差距分析草稿", [
    ctx.statusLine,
    `达标核查：${checks.filter((c) => c.label.includes("达标")).map((c) => c.detail).join("；")}。`,
    `逐日差距：${gapLines}。`,
    det?.interruptions?.length
      ? `中断因素：${det.interruptions.map((x) => `${x.reason} ${x.hours} 小时`).join("、")}。`
      : "中断记录无或未接入。",
    det ? `累计缺口：热量 ${cumulativeGap(det.days).kcalDeficit ?? "未知"} 千卡、蛋白 ${cumulativeGap(det.days).proteinDeficit ?? "未知"} 克；非营养热量约 ${nonNutritionalKcal(det) ?? "未知"} 千卡每日。` : "累计缺口与非营养热量未接入。",
    det ? `肠外时机核查：${pnDecisionCheck({ icuDays: Math.max(1, Math.ceil((ctx.detail.snapshot.hour ?? 24) / 24)), route: det.base.route, attainmentPct: null, nrsScore: nrs2002(det.nrs).score, parenteralPct: det.parenteralPct }).detail}。` : "肠外时机待核实。",
    "建议核查：早期低热卡分期是否被误读为未达标、中断时长、途径与速率；只分析差距，不开处方不调速率。",
  ], "整理成达标差距分析草稿，分段写差距幅度、可能因素、建议核查；严禁配方剂量速率指令；",
  demo ? [] : ["营养结构化数据未接入"]);
}

async function assembleNutritionIntolerance(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, det, checks } = await nutritionContext(req, deps, demo);
  const tol = det?.tolerance?.length
    ? det.tolerance.map((t) => `${t.hourAgo} 小时前胃残余 ${t.gastricResidualMl} 毫升、腹胀${t.bloating ? "有" : "无"}、腹泻 ${t.diarrheaStools} 次、呕吐${t.vomiting ? "有" : "无"}`).join("；")
    : "耐受记录未接入";
  return finishPatientDraft(ctx, "喂养不耐受原因汇总草稿", [
    ctx.statusLine,
    `耐受核查：${checks.find((c) => c.label === "喂养耐受")?.detail ?? "未知"}。`,
    `耐受记录：${tol}。`,
    "汇总口径：胃残余单独一项不定义不耐受，须结合腹胀、呕吐、腹泻与中断；胃残余未超 500 毫升不单独停喂。",
    "建议核查：镇静镇痛药、血糖、电解质、腹腔压力与途径；只汇总原因线索，不下处置医嘱。",
  ], "整理成喂养不耐受原因汇总草稿，分段写信号、可能因素、建议核查；严禁处置指令；",
  demo ? [] : ["胃肠耐受记录未接入"]);
}

async function assembleNutritionRefeeding(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, det, checks, workspace } = await nutritionContext(req, deps, demo);
  const phos = workspace.labs.find((l) => l.code === "phos")?.points ?? [];
  const nrs = det ? nrs2002(det.nrs) : null;
  return finishPatientDraft(ctx, "再喂养风险提示草稿", [
    ctx.statusLine,
    `磷趋势：${refeedingCheck(phos).detail}。`,
    `再喂养核查：${checks.find((c) => c.label === "再喂养风险")?.detail ?? "未知"}。`,
    nrs ? `营养风险筛查总分 ${nrs.score ?? "待核实"}，${nrs.risk}。` : "营养风险筛查要素未接入。",
    "分级口径：磷钾镁任一较基线下降 10% 至 20% 轻度、20% 至 30% 中度、超过 30% 重度；启动后 5 天内监测。",
    "建议核查：硫胺素补充、电解质复查频次、递增速率；只提示核查，不下补充剂量医嘱。",
  ], "整理成再喂养风险提示草稿，分段写风险因素、电解质变化、建议核查；严禁补充剂量指令；",
  demo ? [] : ["营养与电解质序列未接入"]);
}

async function respiratoryContext(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean) {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const workspace = buildWorkspace({
    mode: demo ? "demo" : "real", patient: detail.patient, stay: detail.stay,
    series: detail.series, interventions: detail.interventions,
    latestHour: detail.snapshot.hour, stays: detail.stays,
  });
  const vent = detail.interventions.find((i) => i.type === "ventilation"
    && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const param = (label: string) => {
    const m = workspace.vent.params.find((x) => x.label === label)?.value.match(/[\d.]+/);
    return m ? Number(m[0]) : null;
  };
  const input = {
    ventilated: demo || vent ? Boolean(vent) : null,
    ventHours: vent ? detail.snapshot.hour - vent.startHour : null,
    fio2: detail.snapshot.latest.fio2 ?? param("FiO₂"),
    peep: demo ? param("PEEP") : null,
    pfRatio: detail.snapshot.latest.pfRatio ?? null,
    rr: detail.snapshot.latest.rr ?? null,
    spo2: detail.snapshot.latest.spo2 ?? null,
    map: detail.snapshot.latest.map ?? null,
    rass: null,
    onVasopressor: detail.interventions.some((i) =>
      ["norepinephrine", "epinephrine", "dopamine"].includes(i.type)
      && (i.endHour === null || i.endHour >= detail.snapshot.hour)),
  };
  return { ctx, detail, workspace, vent, input };
}

async function assembleRespiratoryWeaning(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, detail, workspace, input } = await respiratoryContext(req, deps, demo);
  const hgb = workspace.labs.find((l) => l.code === "hgb")?.points ?? [];
  const full = sbtFullChecks({
    ...input, gcs: detail.snapshot.latest.gcs ?? null,
    temp: detail.snapshot.latest.temp ?? null,
    hgb: hgb.length ? hgb[hgb.length - 1].value : null,
    cough: null, secretions: null,
  });
  const extubation = extubationRiskChecks({
    age: detail.patient.age, ventHours: input.ventHours, cough: null, secretions: null,
    fluidBalance24: workspace.fluidTotals.balance24, pfRatio: input.pfRatio,
  });
  return finishPatientDraft(ctx, "脱机就绪度解读草稿", [
    ctx.statusLine,
    `脱机初筛：${sbtScreen(input).status}。`,
    `全项核查：${full.map((c) => `${c.label}——${c.detail}`).join("；")}。`,
    `拔管后风险因素：${extubation.map((c) => c.detail).join("；")}。`,
    "解读口径：初筛通过不等于可拔管，须床旁自主呼吸试验与咳嗽分泌物评估；机器学习脱机预测未在本系统使用。",
    "建议核查：镇静深度、液体平衡、咳嗽力量；只解读就绪度，不下脱机拔管决定。",
  ], "整理成脱机就绪度解读草稿，分段写已满足项、未满足与未知项、建议核查；严禁脱机拔管指令；",
  demo ? ["镇静评分未接入"] : ["呼吸机参数与镇静评分未接入"]);
}

async function assembleRespiratoryOxygenation(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, detail, input } = await respiratoryContext(req, deps, demo);
  const pf = detail.series.pfRatio ?? [];
  const fio2 = detail.series.fio2 ?? [];
  const first = pf[0]?.value ?? null;
  const last = pf[pf.length - 1]?.value ?? null;
  return finishPatientDraft(ctx, "氧合恶化归因草稿", [
    ctx.statusLine,
    first !== null && last !== null
      ? `氧合指数由 ${Math.round(first)} 变为 ${Math.round(last)}；当前 FiO₂ ${input.fio2 === null ? "缺失" : Math.round(input.fio2) + "%"}，PEEP ${input.peep === null ? "未接入" : input.peep + " 厘米水柱"}。`
      : "氧合序列不足，变化未知。",
    `俯卧位核查：${proneCheck(input.pfRatio, input.fio2, input.peep).detail}。`,
    `同期信号：呼吸频率 ${input.rr === null ? "缺失" : Math.round(input.rr)}，血氧饱和度 ${input.spo2 === null ? "缺失" : Math.round(input.spo2) + "%"}，液体平衡见工作台。`,
    "归因口径：相关不等于因果，肺水肿、感染进展、肺不张、气胸与参数变化须床旁鉴别；氧合预测模型未在本系统使用。",
    "建议核查：影像、液体平衡、分泌物与气道、通气参数；只汇总归因线索，不下参数调整医嘱。",
  ], "整理成氧合恶化归因草稿，分段写变化幅度、同期信号、可能因素、建议核查；严禁参数调整指令；",
  demo ? [] : ["呼吸机参数未接入"]);
}

async function assembleRespiratoryVap(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const { ctx, detail, input } = await respiratoryContext(req, deps, demo);
  const vap = vapChecks(input.ventilated, demo ? demoVapRecorded(detail.patient.id) : null);
  const airway = airwayChecks(demo ? demoAirway(detail.patient.id, Boolean(input.ventilated)) : REAL_AIRWAY_MISSING);
  return finishPatientDraft(ctx, "VAP 风险核查清单草稿", [
    ctx.statusLine,
    `通气时长：${input.ventHours === null ? "未知" : Math.round(input.ventHours) + " 小时"}。`,
    `预防核查：${vap.map((c) => `${c.label}——${c.detail}`).join("；")}。`,
    `气道管理：${airway.map((c) => c.detail).join("；")}。`,
    "清单口径：缩短通气时长与每日脱机评估是核心，床头抬高、口腔护理、气囊压、声门下吸引逐项落实；无结构化记录待床旁核实，不冒充完成。",
    "建议核查：未记录项补做或补记、镇静中断与脱机评估；只出核查清单，不下医嘱。",
  ], "整理成 VAP 风险核查清单草稿，逐项列状态与待补项；严禁医嘱指令；",
  demo ? [] : ["VAP 结构化记录未接入"]);
}

const ORGAN_LABEL: Record<string, string> = {
  respiratory: "呼吸", coagulation: "凝血", liver: "肝脏",
  cardiovascular: "循环", cns: "神经", renal: "肾脏",
};

async function assembleChangeAttribution(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const hour = detail.snapshot.hour;
  const before = [...detail.scoreHistory]
    .reverse().find((s) => s.hour <= hour - 24) ?? null;
  const organChanges: string[] = [];
  if (before) {
    for (const sub of detail.snapshot.sofa.subScores) {
      const prev = before.organs?.[sub.organ] ?? null;
      if (prev === null || sub.score === null || prev === sub.score) continue;
      organChanges.push(
        `${ORGAN_LABEL[sub.organ] ?? sub.label}系统子分 ${prev} → ${sub.score}`,
      );
    }
  }
  const recentInterventions = unique(detail.interventions
    .filter((i) => i.startHour <= hour && i.startHour > hour - 24)
    .map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预"));
  const sofaLine = before
    ? `SOFA 24 小时对比：${before.sofa} → ${detail.snapshot.sofa.total}`
      + `${before.sofaComplete && detail.snapshot.sofa.complete
        ? "" : "（含不完整评分，总分为下限，变化仅作参考）"}。`
    : "SOFA 24 小时对比数据不足，无法判定变化幅度（资料不足）。";
  const extraMissing = [
    ...(before ? [] : ["24 小时前评分缺失"]),
    ...(ctx.trend.lines.length ? [] : ["指标 24 小时趋势对比数据不足"]),
  ];
  return finishPatientDraft(ctx, "病情变化归因草稿", [
    ctx.statusLine,
    `变化概览：${sofaLine}`
      + `${ctx.trend.lines.length
        ? `指标变化：${ctx.trend.lines.join("；")}。`
        : "指标趋势对比数据不足，不编造变化。"}`,
    `同时出现的变化（相关不等于因果，原因须床旁判断）：`
      + `${organChanges.length
        ? `器官子分变化包括${organChanges.join("、")}；`
        : "器官子分无可比变化或对比数据不足；"}`
      + `${detail.snapshot.earlyWarning.signals.length
        ? `趋势信号包括${detail.snapshot.earlyWarning.signals
            .map((s) => `${s.label}（${s.evidence}）`).join("、")}；`
        : "无趋势早期预警信号（规则评估）；"}`
      + `${recentInterventions.length
        ? `近 24 小时新增干预类别包括${recentInterventions.join("、")}（不含剂量）。`
        : "近 24 小时无新增干预类别记录。"}`,
    "归因限制：本草稿只汇总评分、指标与事件的同时变化，不确诊、不判定因果；"
      + "感染源、容量、药物等因素须结合床旁评估与检查结果判断。",
  ], "整理成病情变化归因草稿，分段写变化概览、同时出现的变化、归因限制；"
    + "只说相关不说因果，不确诊、不给处置指令；",
  extraMissing);
}

/**
 * 相似病例诊断匹配（透明口径：共享任一同类组即同类）；
 * 同义表述归一组（脓毒症/脓毒性休克、肺炎/肺部感染）。
 */
const DIAGNOSIS_GROUPS: { label: string; terms: string[] }[] = [
  { label: "脓毒症/脓毒性休克", terms: ["脓毒症", "脓毒性休克"] },
  { label: "肺炎/肺部感染", terms: ["肺炎", "肺部感染"] },
  { label: "腹腔感染", terms: ["腹腔感染"] },
  { label: "胆道感染", terms: ["胆道感染"] },
  { label: "心力衰竭", terms: ["心力衰竭"] },
  { label: "心肌梗死/心源性休克", terms: ["心肌梗死", "心源性休克"] },
  { label: "肾损伤", terms: ["肾损伤"] },
  { label: "颅脑外伤", terms: ["颅脑外伤"] },
  { label: "多发伤", terms: ["多发伤"] },
  { label: "术后", terms: ["术后"] },
];

function diagnosisKeywords(diagnosis: string | null): string[] {
  if (!diagnosis) return [];
  return DIAGNOSIS_GROUPS
    .filter((g) => g.terms.some((t) => diagnosis.includes(t)))
    .map((g) => g.label);
}

async function assembleSimilarCases(
  req: AiFeatureRequest, deps: Required<Pick<AiFeatureDeps, "adapter">>,
  demo: boolean,
): Promise<AssembledFacts> {
  const detail = await loadPatientDetail(req, deps);
  const ctx = patientContext(detail, demo);
  const keywords = diagnosisKeywords(detail.patient.diagnosis);
  const missing: string[] = [
    "转归（好转/死亡/转出）字段未接入，不统计转归率",
  ];
  if (!keywords.length) {
    return finishPatientDraft(ctx, "相似病例检索摘要草稿", [
      ctx.statusLine,
      "记录诊断未命中同类匹配关键词，无法检索相似病例，不编造统计。",
    ], "整理成相似病例检索摘要草稿，说明无法检索的原因；不编造统计；",
    [...missing, "记录诊断无法归类"]);
  }
  const overview = await deps.adapter.getOverview();
  const sameCurrent = overview.items.filter((item) =>
    item.patient.id !== detail.patient.id
    && diagnosisKeywords(item.patient.diagnosis)
      .some((k) => keywords.includes(k)));
  // 历史已出科病例：逐人取住院记录聚合，只统计例数与住院时长，
  // 不露个人标识；无历史数据时明示未接入/无数据。
  const historical: { days: number }[] = [];
  for (const item of sameCurrent) {
    const other = await deps.adapter.getPatientDetail(item.patient.id)
      .catch(() => null);
    for (const stay of other?.stays ?? []) {
      if (!stay.dischargeTime || !stay.admitTime) continue;
      const days = (new Date(stay.dischargeTime).getTime()
        - new Date(stay.admitTime).getTime()) / 86_400_000;
      if (Number.isFinite(days) && days >= 0) historical.push({ days });
    }
  }
  const sofaValues = sameCurrent.map((i) => i.snapshot.sofa.total)
    .sort((a, b) => a - b);
  const medianOf = (values: number[]): number | null => {
    if (!values.length) return null;
    const mid = Math.floor(values.length / 2);
    return values.length % 2
      ? values[mid] : Math.round(((values[mid - 1] + values[mid]) / 2) * 10) / 10;
  };
  const triggered = sameCurrent
    .filter((i) => i.snapshot.sepsis.triggered).length;
  const highRisk = sameCurrent
    .filter((i) => i.snapshot.risk === "high").length;
  const total = sameCurrent.length + historical.length;
  const lines = [
    ctx.statusLine,
    `同类口径：记录诊断共享同类组「${keywords.join("、")}」的其他患者`
      + `${demo ? "（演示数据）" : ""}，只聚合统计、不显示个人标识。`,
  ];
  if (total === 0) {
    lines.push("当前无同类在科或历史已出科病例数据，无法统计，不编造。");
    missing.push("同类病例数据为空");
  } else {
    lines.push(
      `同类在科 ${sameCurrent.length} 例`
      + `${sofaValues.length
        ? `，SOFA 中位 ${medianOf(sofaValues)} 分（范围 ${sofaValues[0]}–${sofaValues[sofaValues.length - 1]} 分，含不完整评分为下限）`
        : ""}`
      + `，脓毒症规则筛查触发 ${triggered} 例，高风险 ${highRisk} 例。`,
    );
    lines.push(historical.length
      ? `同类历史已出科 ${historical.length} 例，住院时长中位 `
        + `${medianOf(historical.map((h) => Math.round(h.days * 10) / 10))} 天；`
        + "转归字段未接入，好转/死亡/转出情况未知，不统计转归率。"
      : "同类历史已出科病例无数据（历史病例接口未返回），转归情况未知，不编造。");
    if (total < 3) {
      lines.push("同类样本很少，统计仅供参考，不作预后判断。");
    }
  }
  return finishPatientDraft(ctx, "相似病例检索摘要草稿", lines,
    "整理成相似病例检索摘要草稿，分段写同类口径、聚合统计、数据限制；"
    + "只聚合不列举个人，不作预后确定性判断；",
  missing);
}

// ---------------------------------------------------------------- 编排

/**
 * 运行一项 AI 功能：组装事实 → LLM 整理（校验）或模板。
 * 真实模式 LLM 未开通抛 503 ai_unconfigured；DEMO 未开通走模板并标识；
 * LLM 失败/超时/校验未通过回退模板并写 fallbackReason。
 */
export async function runAiFeature(
  req: AiFeatureRequest, deps: AiFeatureDeps = {},
): Promise<AiFeatureResult> {
  const mode = deps.dataModeOverride ?? dataMode();
  if (mode === "invalid") {
    throw new DatasourceUnavailableError(datasourceStatus());
  }
  const demo = mode === "demo";
  const adapter = deps.adapter ?? getAdapter();
  const loadQualityFn = deps.loadQualityFn ?? loadQuality;
  const loadDepartmentFn = deps.loadDepartmentFn ?? loadDepartment;
  const llm = deps.llm !== undefined ? deps.llm : getLlmProvider();

  let assembled: AssembledFacts;
  switch (req.feature) {
    case "patient-summary":
      assembled = await assemblePatientSummary(req, { adapter }, demo);
      break;
    case "alert-explain":
      assembled = await assembleAlertExplain(req, { adapter }, demo);
      break;
    case "dept-report":
      assembled = await assembleDeptReport(
        req, { adapter, loadDepartmentFn }, demo);
      break;
    case "nl-query":
      assembled = await assembleNlQuery(
        req, { adapter, loadQualityFn }, llm, demo);
      break;
    case "quality-attribution":
      assembled = await assembleQualityAttribution(req, { loadQualityFn }, demo);
      break;
    case "handover-draft":
      assembled = await assembleHandover(req, { adapter }, demo);
      break;
    case "rounds-points":
      assembled = await assembleRounds(req, { adapter }, demo);
      break;
    case "order-check":
      assembled = await assembleOrderCheck(req, { adapter }, demo);
      break;
    case "lab-interpretation":
      assembled = await assembleLabInterpretation(req, { adapter }, demo);
      break;
    case "transfer-summary":
      assembled = await assembleTransferSummary(req, { adapter }, demo);
      break;
    case "family-communication":
      assembled = await assembleFamilyCommunication(req, { adapter }, demo);
      break;
    case "antibiotic-timeliness":
      assembled = await assembleAntibioticTimeliness(req, { adapter }, demo);
      break;
    case "change-attribution":
      assembled = await assembleChangeAttribution(req, { adapter }, demo);
      break;
    case "nutrition-summary":
      assembled = await assembleNutritionSummary(req, { adapter }, demo);
      break;
    case "respiratory-summary":
      assembled = await assembleRespiratorySummary(req, { adapter }, demo);
      break;
    case "nutrition-gap":
      assembled = await assembleNutritionGap(req, { adapter }, demo);
      break;
    case "nutrition-intolerance":
      assembled = await assembleNutritionIntolerance(req, { adapter }, demo);
      break;
    case "nutrition-refeeding":
      assembled = await assembleNutritionRefeeding(req, { adapter }, demo);
      break;
    case "respiratory-weaning":
      assembled = await assembleRespiratoryWeaning(req, { adapter }, demo);
      break;
    case "respiratory-oxygenation":
      assembled = await assembleRespiratoryOxygenation(req, { adapter }, demo);
      break;
    case "respiratory-vap":
      assembled = await assembleRespiratoryVap(req, { adapter }, demo);
      break;
    case "similar-cases":
      assembled = await assembleSimilarCases(req, { adapter }, demo);
      break;
    default:
      throw new AiFeatureError("功能不合法", 400, "bad_request");
  }

  assembled = {
    ...assembled,
    factsText: humanizeGeneratedText(assembled.factsText),
    templateDraft: humanizeGeneratedText(assembled.templateDraft),
    citations: assembled.citations.map(humanizeGeneratedText),
    missing: assembled.missing.map(humanizeGeneratedText),
  };
  const base = {
    feature: req.feature,
    citations: assembled.citations,
    missing: assembled.missing,
    requiresReview: true as const,
    demo,
    intent: assembled.intent,
    rows: assembled.rows?.map((r) => ({ ...r, detail: humanizeGeneratedText(r.detail) })) ?? null,
  };
  const templateResult = (fallbackReason: string | null): AiFeatureResult => ({
    ...base,
    mode: "template",
    model: null,
    label: demo
      ? "模板生成草稿（演示）·待人工审核"
      : "模板生成草稿·待人工审核",
    draft: assembled.templateDraft,
    fallbackReason: fallbackReason ? humanizeGeneratedText(fallbackReason) : null,
  });

  if (assembled.deterministic) return templateResult(null);

  if (!llm) {
    if (!demo) {
      const resolution = deps.llm === undefined
        ? resolveLlmConfig({
            AI_ENABLED: process.env.AI_ENABLED,
            AI_BASE_URL: process.env.AI_BASE_URL,
            AI_MODEL: process.env.AI_MODEL,
            AI_API_KEY: process.env.AI_API_KEY,
            AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
            AI_ALLOW_EXTERNAL_ENDPOINT: process.env.AI_ALLOW_EXTERNAL_ENDPOINT,
          })
        : null;
      throw new AiFeatureError(
        "AI 未开通，真实模式不生成模板冒充 AI 结果", 503, "ai_unconfigured");
    }
    const resolution = deps.llm === undefined
      ? resolveLlmConfig({
          AI_ENABLED: process.env.AI_ENABLED,
          AI_BASE_URL: process.env.AI_BASE_URL,
          AI_MODEL: process.env.AI_MODEL,
          AI_API_KEY: process.env.AI_API_KEY,
          AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
          AI_ALLOW_EXTERNAL_ENDPOINT: process.env.AI_ALLOW_EXTERNAL_ENDPOINT,
        })
      : null;
    return templateResult(null);
  }

  try {
    const result = await llm.chat([
      { role: "system", content: AI_SYSTEM_PROMPT },
      {
        role: "user",
        content: `${assembled.instruction}\n`
          + "只能使用下列事实中的数字，不得补充事实外数字；"
          + "不要使用编号列表。\n【事实】\n"
          + assembled.factsText,
      },
    ]);
    const validation = validateLlmDraft(
      result.content, assembled.factsText, assembled.forbiddenStrings);
    if (!validation.ok) {
      return templateResult(`${validation.reason}，已回退模板生成`);
    }
    return {
      ...base,
      mode: "llm",
      model: result.model,
      label: `AI生成草稿（模型 ${result.model}）·待人工审核`
        + (demo ? "·演示数据" : ""),
      draft: result.content,
      fallbackReason: null,
    };
  } catch (error) {
    const reason = error instanceof AiTimeoutError
      ? "AI 调用超时"
      : error instanceof AiProviderError
        ? `AI 调用失败（${error.message}）`
        : "AI 调用失败";
    return templateResult(`${reason}，已回退模板生成`);
  }
}
