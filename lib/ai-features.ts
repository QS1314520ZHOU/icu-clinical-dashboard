/**
 * AI 五项功能后端：患者摘要 / 预警解释 / 科室日报周报 / 自然语言查询 /
 * 质控归因。统一契约见 app/api/ai/features/route.ts。
 *
 * 口径（硬边界）：
 * - 事实由服务端从适配层/platform-services 组装，不信前端 context；
 * - 喂模型只喂脱敏必要字段：无姓名/住院号/诊疗号/电话/身份证/床号，
 *   患者称「该患者」，科室/质控只喂聚合（NL 查询 rows 不喂模型）；
 * - 事实自由文本喂模型前正则清洗电话/身份证/住院号样式并剔除已知
 *   标识，NL 问题原文喂分类模型前同样清洗；
 * - 数字以系统为准：模型输出数字必须能在事实文本中找到（归一化
 *   逗号/百分号/小数），编造数字、剂量指令（含中文数字剂量）、
 *   速率/参数调整、停用/拔管等处置指令、确诊句式、患者标识
 *   （单字也查）→ 校验失败回退模板并写 fallbackReason；
 *   LLM 调用失败/超时同样回退模板；
 * - DEMO 未配置 LLM 用模板并明确标识；真实模式未配置抛 503
 *   ai_unconfigured，不生成；质控源未接通 503 如实；
 * - 质控严格分母口径不变（pending_review 不进分母、rate 可抑制为
 *   null），归因不得把不可评估写成完成率变化；
 * - 全部草稿 requiresReview=true，AI 只整理、待人工审核、不下医嘱。
 */
import { getAdapter, type ClinicalDataAdapter } from "./adapters";
import {
  AI_SYSTEM_PROMPT, AiProviderError, AiTimeoutError, getLlmProvider,
  resolveLlmConfig, scrubSensitiveText,
  type LlmChatMessage, type LlmChatResult,
} from "./ai-provider";
import { dataMode, DatasourceUnavailableError, datasourceStatus } from "./datasource";
import { loadDepartment, loadQuality, type DepartmentLoadResult, type QualityLoadResult } from "./platform-services";
import type { QualitySummary } from "./quality-adapter";
import { ICU05_CONFIRMED_STATUSES } from "./icu05-denominator";
import { METRICS, RISK_LABEL, type Alert, type MetricCode } from "./types";
import { antibioticTimeliness } from "./antibiotic-timeliness";
import {
  airwayChecks, demoAirway, demoHeightCm, demoNutrition, demoNutritionDetail,
  demoRespExtras, demoVapRecorded, demoVentSeries,
  cumulativeGap, dosingWeight, enReadinessChecks, extubationRiskChecks,
  idealBodyWeightDevine, intolerancePathwayChecks, mechanicalPowerEstimate,
  mnutricScore, nonNutritionalKcal, nrs2002, nutritionChecks,
  nutritionTargets, pnDecisionCheck, proneCheck, refeedingCheck,
  refeedingRiskCheck, respiratoryProcessSteps, sbtFullChecks, sbtScreen,
  specialPopulationChecks, vapChecks, electrolytesLowFlag,
  nutritionAttainmentRates, sbtFullAssessment,
  REAL_AIRWAY_MISSING, REAL_NUTRITION_MISSING,
  type RuleCheck,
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
  // 营养 AI 深化（综合评估/方案/血糖/特殊人群/中断预防/过渡/查房/
  // 待办/模块提问/全科巡查/交班段/异常提示）
  "nutrition-comprehensive", "nutrition-plan", "nutrition-glucose",
  "nutrition-special", "nutrition-interruption", "nutrition-transition",
  "nutrition-rounds", "nutrition-todo", "nutrition-query",
  "nutrition-patrol", "nutrition-handover", "nutrition-anomaly",
  // 呼吸 AI 深化（综合评估/参数核查/拔管后/每日筛查/镇静协同/
  // 分泌物感染/待办/模块提问/全科巡查/交班段/异常提示）
  "respiratory-comprehensive", "respiratory-vent-check",
  "respiratory-extubation", "respiratory-daily-screen",
  "respiratory-sedation", "respiratory-secretion", "respiratory-todo",
  "respiratory-query", "respiratory-patrol", "respiratory-handover",
  "respiratory-anomaly",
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
  /** 路由注入（非请求体字段）：宿主是否授予 quality:read；
   * false 时 nl-query 质控意图（含模型分类命中）拒绝执行 */
  qualityReadAllowed?: boolean;
}

/** 巡查行风险等级：danger 异常 / warn 待复核 / unknown 未知 / ok 无异常 */
export type AiFeatureRowLevel = "danger" | "warn" | "unknown" | "ok";
/** 营养巡查达标状态：未启动 / 未达标 / 达标 / 未知（热量+蛋白达标核查派生） */
export type AiFeatureRowAttainment = "not_started" | "unmet" | "met" | "unknown";

export interface AiFeatureRow {
  bed: string | null;
  name: string | null;
  detail: string;
  /**
   * 以下结构化字段仅全科巡查 rows 填写，供前端巡查表筛选；
   * 不喂模型、不进草稿文本，其他功能 rows 不填、不受影响。
   */
  level?: AiFeatureRowLevel;
  /** 另有未知项：level 为异常/待复核时未知不被掩盖，筛「未知」可命中 */
  hasUnknown?: boolean;
  /** 营养巡查达标状态（呼吸巡查不填） */
  attainment?: AiFeatureRowAttainment;
}

/** 核查项最重等级：异常 > 待复核 > 未知 > 无异常；无核查项为未知（不等于正常） */
export function patrolLevelFromChecks(
  checks: readonly { level: AiFeatureRowLevel }[],
): AiFeatureRowLevel {
  if (!checks.length) return "unknown";
  if (checks.some((c) => c.level === "danger")) return "danger";
  if (checks.some((c) => c.level === "warn")) return "warn";
  if (checks.some((c) => c.level === "unknown")) return "unknown";
  return "ok";
}

/**
 * 营养达标状态：途径未开始=未启动；热量/蛋白达标核查任一异常或待复核
 * （含超 110%）=未达标；任一未知且无未达标证据=未知；两项均达标才算达标。
 * 途径未知（结构化数据未接入）=未知，不编造。
 */
export function nutritionAttainment(
  route: string | null,
  checks: readonly { label: string; level: AiFeatureRowLevel }[],
): AiFeatureRowAttainment {
  if (route === "未开始") return "not_started";
  if (route === null) return "unknown";
  const attain = checks.filter(
    (c) => c.label === "热量达标" || c.label === "蛋白达标");
  if (!attain.length) return "unknown";
  if (attain.some((c) => c.level === "danger" || c.level === "warn")) return "unmet";
  if (attain.some((c) => c.level === "unknown")) return "unknown";
  return "met";
}

/**
 * 呼吸巡查等级（与巡查排序权重同口径）：氧合指数<200 或血氧<90=异常；
 * 氧合指数<300、高浓度氧（FiO₂≥60%）或 VAP 预防未记录=待复核；
 * 氧合指数/血氧缺失且无异常待复核证据=未知（不显无异常）；
 * 真实模式 VAP 未接入只标 hasUnknown，不把未知算正常。
 */
export function respiratoryPatrolLevel(args: {
  pfRatio: number | null;
  fio2: number | null;
  spo2: number | null;
  vapMiss: number;
  demo: boolean;
}): { level: AiFeatureRowLevel; hasUnknown: boolean } {
  const { pfRatio: pf, fio2, spo2, vapMiss, demo } = args;
  const hasUnknown = pf === null || fio2 === null || spo2 === null || !demo;
  if ((pf !== null && pf < 200) || (spo2 !== null && spo2 < 90)) {
    return { level: "danger", hasUnknown };
  }
  if ((pf !== null && pf < 300) || (fio2 !== null && fio2 >= 60) || vapMiss > 0) {
    return { level: "warn", hasUnknown };
  }
  if (pf === null || spo2 === null) return { level: "unknown", hasUnknown };
  return { level: "ok", hasUnknown };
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
    [/unknownCompletion/g, "完成状态未知数"],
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
  const PROTECTED = [
    "mmHg", "mmol/L", "mg/dL", "mL/h", "qSOFA", "SpO₂", "PaO₂", "FiO₂",
    "PEEP", "VAP", "SBT", "RASS", "APACHE", "NEWS", "HFNC", "NIV",
    "ARDS", "AKI", "COPD", "ECMO", "IABP", "cmH₂O", "kPa",
  ];
  let out = text;
  PROTECTED.forEach((token, i) => { out = out.split(token).join(`\uE000${i}\uE001`); });
  out = MAP.reduce((acc, [re, rep]) => acc.replace(re, rep), out);
  PROTECTED.forEach((token, i) => { out = out.split(`\uE000${i}\uE001`).join(token); });
  return out;
}

/**
 * 数字文本归一化：全角数字/标点转半角；中文数字仅在数字语境
 * （后接单位/量词/% 或标签冒号后）转阿拉伯数字，避免「一般/两侧」
 * 等习语误转。校验与 NL 解析共用，防全角/中文数字绕过。
 */
export function normalizeNumericText(text: string): string {
  const half = text
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/％/g, "%").replace(/．/g, ".").replace(/，(?=\d)/g, ",")
    .replace(/cmH₂O/g, "cmH2O").replace(/₂/g, "");
  const CN_DIGIT: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
    五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  const parseCn = (raw: string): number | null => {
    if (raw === "半") return 0.5;
    const [intPart, decPart] = raw.split("点");
    let total = 0;
    let section = 0;
    let current: number | null = null;
    const units: Record<string, number> = {
      十: 10, 百: 100, 千: 1000, 万: 10000, 亿: 100000000,
    };
    for (const ch of intPart) {
      if (ch in CN_DIGIT) { current = CN_DIGIT[ch]; continue; }
      if (ch === "半") { current = 0.5; continue; }
      const unit = units[ch];
      if (!unit) return null;
      if (unit >= 10000) {
        section = (section + (current ?? 0)) * unit;
        total += section; section = 0;
      } else {
        section += (current ?? 1) * unit;
      }
      current = null;
    }
    let value = total + section + (current ?? 0);
    if (decPart !== undefined) {
      if (!decPart || ![...decPart].every((c) => c in CN_DIGIT)) return null;
      value += Number(`0.${[...decPart].map((c) => CN_DIGIT[c]).join("")}`);
    }
    return Number.isFinite(value) ? value : null;
  };
  const unitAfter = "(?=%|分|岁|天|日|小时|分钟|秒|次|人|例|床|毫克|毫升|微克|单位|片|粒|mmHg|mmol|mg|mL|kg|cmH|/min|bpm|℃|度|个百分点|左右|上下|余|倍|成|的水平|的程度|[，。；、\\s]|$)";
  return half.replace(
    new RegExp(`[零〇一二两三四五六七八九十百千万亿点半]+${unitAfter}`, "g"),
    (raw) => {
      const value = parseCn(raw);
      return value === null ? raw : String(value);
    });
}

/**
 * 提取文本数字并归一化：先过全角/中文数字归一，去千分位逗号；
 * 百分号同时登记原值与 /100（如 40% 登记 40 与 0.4）。
 * 标签语义绑定另见 labeledNumbers，百分/小数互认只在同标签内成立。
 */
export function extractNumbers(text: string): Set<string> {
  const out = new Set<string>();
  const pattern = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|-?\d+(?:\.\d+)?%?/g;
  for (const match of normalizeNumericText(text).matchAll(pattern)) {
    const raw = match[0];
    const percent = raw.endsWith("%");
    const value = Number(raw.replace(/,/g, "").replace(/%$/, ""));
    if (!Number.isFinite(value)) continue;
    out.add(String(value));
    if (percent) out.add(String(value / 100));
  }
  return out;
}

/** 指标标签别名：语义绑定校验（数字不得张冠李戴到别的指标） */
const NUMBER_LABELS: [string, string[]][] = [
  ["心率", ["心率"]], ["平均动脉压", ["平均动脉压", "MAP"]],
  ["收缩压", ["收缩压"]], ["舒张压", ["舒张压"]],
  ["呼吸频率", ["呼吸频率"]], ["血氧饱和度", ["血氧饱和度", "血氧", "SpO₂", "SpO2"]],
  ["体温", ["体温"]], ["乳酸", ["乳酸"]], ["肌酐", ["肌酐"]],
  ["胆红素", ["胆红素"]], ["血小板", ["血小板"]], ["尿量", ["尿量"]],
  ["SOFA", ["SOFA"]], ["qSOFA", ["qSOFA"]], ["GCS", ["GCS"]],
  ["氧合指数", ["氧合指数", "PaO₂/FiO₂", "PaO2/FiO2"]],
  ["FiO₂", ["FiO₂", "FiO2", "吸入氧浓度"]], ["PEEP", ["PEEP", "呼气末正压"]],
  ["完成率", ["完成率"]], ["达标率", ["达标率"]],
  ["分母", ["正式分母", "分母"]], ["完成数", ["正式完成数", "完成数"]],
  ["待人工审核", ["待人工审核", "待复核"]], ["年龄", ["年龄"]],
  ["住院天数", ["入科天数", "住院天数"]],
];

function labeledNumbers(text: string): Map<string, Set<string>> {
  const normalized = normalizeNumericText(text);
  const out = new Map<string, Set<string>>();
  for (const [canonical, aliases] of NUMBER_LABELS) {
    for (const alias of aliases) {
      let from = 0;
      for (;;) {
        const idx = normalized.indexOf(alias, from);
        if (idx < 0) break;
        from = idx + alias.length;
        const tail = normalized.slice(from, from + 16);
        const m = tail.match(
          /^\s*(?:是|为|：|:|约|达|升至|降至)?\s*(-?\d+(?:\.\d+)?)(%?)/);
        if (!m) continue;
        const value = Number(m[1]);
        if (!Number.isFinite(value)) continue;
        const set = out.get(canonical) ?? new Set<string>();
        set.add(m[2] ? `${value}%` : String(value));
        out.set(canonical, set);
      }
    }
  }
  return out;
}

const CN_NUM = "[零〇一二两三四五六七八九十百千万点半]+";
const FORBIDDEN_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /(?<![不勿得])(?<!禁止)(建议|推荐|应|应当|须|立即|给予|予以|加用|停用|换用|调整|口服|服用|注射)[^。；\n]{0,16}\d+(?:\.\d+)?\s*(mg|μg|µg|mcg|单位|毫克|毫升|微克|片|粒|U\b)/i,
    reason: "出现用药剂量指令",
  },
  {
    pattern: /\d+(?:\.\d+)?\s*(mg|μg|µg|mcg)\s*(\/|每|q\d|次|静滴|静推|口服)/i,
    reason: "出现用药剂量指令",
  },
  {
    // 中文数字剂量：十单位 / 五百毫克 / 二十毫升 / 两片 等绕过数字校验的写法
    pattern: new RegExp(`${CN_NUM}\\s*(个)?(单位|毫克|毫升|微克|片)`),
    reason: "出现用药剂量指令",
  },
  {
    // 归一化后阿拉伯数字剂量（中文/全角数字转换而来同拦）
    pattern: /\d+(?:\.\d+)?\s*(个)?(单位|毫克|微克|片|粒)|(?<![不勿])(输注|注射|口服|给予|予以|服用|静滴|静推)[^。；\n]{0,12}\d+(?:\.\d+)?\s*毫升/,
    reason: "出现用药剂量指令",
  },
  {
    // 速率/参数调整指令（动词在前或参数在前）；核查类表述不命中
    pattern: /(?<![不勿得])(?<!禁止)(调高|调低|上调|下调|调大|调小|调快|调慢|调至|调到|调整|调(?![查整])|设定|设置为|改为|加至|减至|提高|降低|增加|减少)[^。；\n]{0,16}(速率|流速|泵速|滴速|氧流量|流量|潮气量|呼吸频率|压力支持|呼气末正压|参数|FiO|PEEP)/i,
    reason: "出现速率或参数调整指令",
  },
  {
    pattern: /(速率|流速|泵速|滴速|氧流量|潮气量|压力支持|呼气末正压|FiO₂?|PEEP)[^。；\n]{0,12}(调高|调低|上调|下调|调至|调到|调整为|设定为|改为|提高|降低)/i,
    reason: "出现速率或参数调整指令",
  },
  {
    pattern: /(?<![不勿])(建议|推荐|应当|应立即|须立即)(立即|马上)?(使用|给予|加用|停用|换用|输注|注射|口服|应用)/,
    reason: "出现治疗处置指令",
  },
  {
    // 停用/拔管等处置指令：情态/祈使前缀或句首祈使；描述性「拔管后」不命中
    pattern: /(?<![不勿])(建议|推荐|应当|应|须|必须|需要|立即|马上|尽快|请|考虑|拟|计划|准备)[^。；\n]{0,10}(停用|停药|停喂|停掉|拔管|拔除|拔掉|脱机|撤机|撤掉|插管|上机|输血|透析|除颤|气管切开|夹闭|冲管)/,
    reason: "出现治疗处置指令",
  },
  {
    pattern: /(^|[。；\n])\s*(立即|马上|尽快)?(停用|停药|拔管|拔除|脱机|撤机|插管|输血|除颤)(?![后前时的])/,
    reason: "出现治疗处置指令",
  },
  {
    pattern: /(?<![不勿])(建议|推荐|应当|应|须|需要|立即)[^。；\n]{0,10}(加量|减量|增量|减半|加倍)/,
    reason: "出现用药剂量指令",
  },
  {
    // 确诊句式：诊断为/就是+疾病等断言（记录诊断的模板回退保留原文）
    pattern: /确诊|明确诊断|诊断成立|诊断为|诊断是|判定为|拟诊为|考虑为|肯定是|无疑是|开具医嘱|下达医嘱|医嘱[:：]/,
    reason: "出现确诊表述或医嘱表述",
  },
  {
    pattern: /(这就是|就是|即为|属于)[^。；\n]{0,12}(脓毒症|休克|衰竭|感染|肺炎|出血|梗死|栓塞|水肿|中毒|炎症|综合征)/,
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
  const text = normalizeNumericText(draft.trim()).replace(/cmH₂O/g, "cmH2O").replace(/₂/g, "");
  if (!text) return { ok: false, reason: "AI 输出为空" };
  if (text.length > 8000) return { ok: false, reason: "AI 输出过长" };
  for (const { pattern, reason } of FORBIDDEN_PATTERNS) {
    if (pattern.test(text)) return { ok: false, reason: `AI 输出校验未通过：${reason}` };
  }
  for (const forbidden of forbiddenStrings) {
    // 单字标识（如单字姓名/床号）同样拦截，不设长度下限
    if (forbidden && forbidden.trim() && text.includes(forbidden)) {
      return { ok: false, reason: "AI 输出校验未通过：出现患者标识" };
    }
  }
  const ALLOWED_ENGLISH = new Set([
    "SOFA", "qSOFA", "Bundle", "ICU", "MAP", "GCS", "SpO", "PaO", "FiO",
    "CRRT", "PEEP", "VAP", "SBT", "RASS", "EN", "PN", "BMI", "APACHE",
    "NEWS", "HFNC", "NIV", "ARDS", "AKI", "COPD", "ECMO", "IABP",
    "mmHg", "mmol", "mg", "dL", "mL", "bpm", "L", "h", "kg", "g",
    "cmH", "cmH2O", "kPa", "min",
  ]);
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9_-]*/g)) {
    if (!ALLOWED_ENGLISH.has(match[0])) {
      return { ok: false, reason: "AI 输出校验未通过：出现英文或字段名" };
    }
  }
  // 语义绑定：草稿中带标签的数字必须与事实中同标签数值一致
  // （百分/小数互认仅限同标签），防把乳酸值安到心率等张冠李戴
  const factLabeled = labeledNumbers(factsText);
  for (const [label, values] of labeledNumbers(text)) {
    const factValues = factLabeled.get(label);
    if (!factValues) continue;
    for (const v of values) {
      const variants = v.endsWith("%")
        ? [v, String(Number(v.slice(0, -1)) / 100)]
        : [v, `${Number(v) * 100}%`];
      if (!variants.some((x) => factValues.has(x))) {
        return {
          ok: false,
          reason: `AI 输出校验未通过：${label}数值与系统事实不一致`,
        };
      }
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
      + `总床位 ${stats.totalBeds ?? "未知"}，在科 ${stats.occupied} 人，空床 ${stats.emptyBeds ?? "未知"}，`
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
      "ICU-05 严格口径（待复核不进分母；完成状态未知进分母、不计完成、单列）",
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
    `严格口径：待复核不进正式分母、单独统计；完成状态未知进分母、不计完成、单列。${summary.denominatorBasis}。`,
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
    `${count("待复核（不进分母）", summary.pendingReview)}，`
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
      "严格口径：待复核不进正式分母、单独统计；完成状态未知进分母、不计完成、单列",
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
  /删除|删掉|修改|改成|更新|新增|添加|下医嘱|开医嘱|处置掉|忽略预警|(?<!待|已)确认预警|(?<!待|已)签收|标记为|设置为|调整剂量|停药|给药|发药|写入|保存到|导出全部|清空/;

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
  // 向下方向（以下/低于/小于/不超过）不支持，禁止误读为 ≥ 阈值
  if (/^(以下|低于|小于|不超过|至多|最多)/.test(rest)
    || /\d+(?:\.\d+)?(分|mmol\/l)?(以下|以内|之下)/i.test(rest.slice(0, 16))) {
    return null;
  }
  const num = rest.match(
    /^(?:是|为|达到|达)?(>=|≥|>|大于等于|不低于|至少|超过|大于|高于)?(\d+(?:\.\d+)?)(分|mmol\/l)?/i);
  if (!num) return null;
  // 数字后接时间单位（8 小时/3 天）是时限不是阈值
  const after = rest.slice(num[0].length);
  if (/^(小时|天|日|分钟|秒)/.test(after)) return null;
  const threshold = Number(num[2]);
  if (!Number.isFinite(threshold)) return null;
  const opText = num[1] ?? "";
  const op = /^(>|超过|大于|高于)$/.test(opText.trim()) ? ">" : ">=";
  return { threshold, op };
}

/** 规则解析意图（白名单）；无法识别返回 null，写操作由调用方先行拒绝 */
export function parseNlIntentByRules(question: string): ParsedIntent | null {
  const q = normalizeNumericText(question.trim());
  // 否定查询（未触发/非高风险等）不支持，禁止按肯定意图返回名单
  if (/(未触发|没有触发|非高风险|不是高风险|无脓毒症|未升高|没有升高)/.test(q)) {
    return null;
  }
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
  if (!Object.keys(record).every((k) => k === "code" || k === "params")) {
    return null;
  }
  const code = typeof record.code === "string" ? record.code : "";
  if (!NL_INTENT_DEFS.some((d) => d.code === code)) return null;
  const paramsRaw = record.params && typeof record.params === "object"
    && !Array.isArray(record.params)
    ? record.params as Record<string, unknown> : null;
  if (code === "sofa_above" || code === "lactate_above") {
    if (!paramsRaw
      || !Object.keys(paramsRaw).every((k) => k === "threshold" || k === "op")
      || typeof paramsRaw.threshold !== "number"
      || (paramsRaw.op !== ">=" && paramsRaw.op !== ">")) {
      return null;
    }
    const threshold = paramsRaw.threshold;
    const op = paramsRaw.op;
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
  if (paramsRaw && Object.keys(paramsRaw).length > 0) return null;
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
    // 问题原文喂模型前先清洗电话/身份证/住院号样式
    { role: "user", content: scrubSensitiveText(question) },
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
            : `ICU-05 完成率 ${fmt(summary.rate, 1)}%（严格口径，待复核不进分母；完成状态未知进分母、不计完成、单列）。`,
          `正式分母 ${summary.denominator ?? "未返回"}，完成 ${summary.completed ?? "未返回"}，`
            + `待复核 ${summary.pendingReview ?? "未返回"}（单独统计）。`,
        ],
        missing: summary.missingFields,
      };
    }
    const incomplete = summary.patients.filter((p) =>
      ICU05_CONFIRMED_STATUSES.has((p.candidateStatus ?? "").trim().toLowerCase())
      && p.completedItems !== null && p.totalItems !== null
      && p.totalItems > 0 && p.completedItems < p.totalItems);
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
  // 质控意图（规则或模型分类命中均算）须 quality:read，路由注入判定
  if ((parsed.code === "quality_rate" || parsed.code === "bundle_incomplete")
    && req.qualityReadAllowed === false) {
    throw new AiFeatureError(
      "宿主未授予「quality:read」权限，不能查询质控数据",
      403, "host_permission_denied");
  }
  const executed = await executeNlIntent(parsed, deps, req.period);
  const label = intentLabel(parsed);
  const listLines = executed.rows.slice(0, 20).map((row) =>
    `${row.bed ?? "床位未知"} ${row.name ?? "姓名未知"}：${row.detail}`);
  const templateDraft = [
    `【查询结果】${label}：共 ${executed.total} 条。`,
    ...(listLines.length ? listLines : ["无符合条件的结果（缺失项见下，不等于全部正常）。"]),
    ...(executed.total > executed.rows.length
      ? [`结果列表仅显示前 ${executed.rows.length} 条，共 ${executed.total} 条，其余未显示。`]
      : executed.total > listLines.length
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


/* ---------- 营养 / 呼吸 AI（ICU 场景，按临床工作流组织） ----------
 * 场景：查房前准备 / 床旁决策核查 / 交班 / 质控复盘。
 * 依据与取舍见 docs/NUTRITION_RESPIRATORY_AI_RESEARCH.md：
 * 预测模型（不耐受/脱机/拔管）外部与前瞻验证不足，不做概率包装；
 * 只做规则核查汇总 + 时间线归因线索 + 待核查清单，草稿人工确认。
 * 人机不同步（波形）、肌肉量（CT/超声）、胃管位置影像无数据源，不做。
 */

const LEVEL_CN: Record<RuleCheck["level"], string> = {
  ok: "正常", warn: "待复核", danger: "异常", unknown: "未知",
};
const checkText = (checks: RuleCheck[]): string =>
  checks.map((c) => `${c.label}（${LEVEL_CN[c.level]}）——${c.detail}`).join("；");
const attentionOf = (checks: RuleCheck[]): RuleCheck[] =>
  checks.filter((c) => c.level === "danger" || c.level === "warn");
const unknownOf = (checks: RuleCheck[]): RuleCheck[] =>
  checks.filter((c) => c.level === "unknown");

/** 结构化输出：结论 / 依据（含时间线）/ 待核查。模板与模型同构。 */
function structuredDraft(
  ctx: PatientContext, title: string,
  conclusion: string, evidence: string[], todo: string[],
  instruction: string, extraMissing: string[] = [],
): AssembledFacts {
  return finishPatientDraft(ctx, title, [
    ctx.statusLine,
    `结论：${conclusion}`,
    `依据：${evidence.filter(Boolean).join(" ")}`,
    `待核查：${todo.length ? todo.join("；") : "无新增待核查项，常规复查"}。`
      + "本项只提示核查，不下医嘱、不调剂量速率参数。",
  ], `${instruction}严格按「结论/依据/待核查」三段输出，数字只能用事实中的；`
    + "严禁医嘱、剂量、速率、参数调整、脱机拔管指令；相关不等于因果须明示；",
  extraMissing);
}

const labPoints = (
  workspace: ReturnType<typeof buildWorkspace>, code: string,
): { hour: number; value: number }[] =>
  workspace.labs.find((l) => l.code === code)?.points ?? [];
const lastVal = (pts: { hour: number; value: number }[]): number | null =>
  pts.length ? pts[pts.length - 1].value : null;
/** 序列时间线摘要：首→峰/谷→最新，带相对小时（不带日期标识）。 */
function seriesLine(label: string, unit: string,
  pts: { hour: number; value: number }[], decimals = 1): string {
  if (!pts.length) return `${label}序列未接入`;
  const sorted = [...pts].sort((a, b) => a.hour - b.hour);
  const first = sorted[0], last = sorted[sorted.length - 1];
  const peak = sorted.reduce((a, b) => (b.value > a.value ? b : a));
  const trough = sorted.reduce((a, b) => (b.value < a.value ? b : a));
  const f = (v: number) => v.toFixed(decimals).replace(/\.?0+$/, "");
  return `${label}共 ${sorted.length} 点：首值 ${f(first.value)}、最高 ${f(peak.value)}、`
    + `最低 ${f(trough.value)}、最新 ${f(last.value)} ${unit}`
    + `（跨度约 ${Math.max(0, Math.round(last.hour - first.hour))} 小时）`;
}
/** 趋势突变：最新 vs 24h 前变化幅度（规则阈值，只提示核查）。 */
function swingLine(label: string, unit: string,
  pts: { hour: number; value: number }[], pctThreshold: number,
  decimals = 1): string | null {
  const sorted = [...pts].sort((a, b) => a.hour - b.hour);
  const last = sorted[sorted.length - 1];
  if (!last) return null;
  const before = [...sorted].reverse().find((p) => p.hour <= last.hour - 24);
  if (!before || before.value === 0) return null;
  const pct = Math.round(((last.value - before.value) / Math.abs(before.value)) * 100);
  if (Math.abs(pct) < pctThreshold) return null;
  const f = (v: number) => v.toFixed(decimals).replace(/\.?0+$/, "");
  return `${label} 24 小时由 ${f(before.value)} 变为 ${f(last.value)} ${unit}（${pct > 0 ? "+" : ""}${pct}%）`;
}

async function nutritionContext(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean) {
  const ctx = patientContext(await loadPatientDetail(req, deps), demo);
  const { detail } = ctx;
  const det = demo
    ? demoNutritionDetail(detail.patient.id, detail.snapshot.hour, detail.patient.age)
    : null;
  const workspace = buildWorkspace({
    mode: demo ? "demo" : "real", patient: detail.patient, stay: detail.stay,
    series: detail.series, interventions: detail.interventions,
    latestHour: detail.snapshot.hour, stays: detail.stays,
  });
  const sex = detail.patient.sex === "未知" ? null : detail.patient.sex;
  const dosing = dosingWeight(det?.base.weightKg ?? null, det?.heightCm ?? null, sex);
  const input = det
    ? {
      ...det.base, dosingKg: dosing.dosingKg, proteinKg: dosing.proteinKg,
      nonNutriKcal: nonNutritionalKcal(det),
      phosphate: lastVal(labPoints(workspace, "phos")) ?? det.base.phosphate,
      potassium: lastVal(labPoints(workspace, "k")) ?? det.base.potassium,
      magnesium: lastVal(labPoints(workspace, "mg")) ?? det.base.magnesium,
      glucose: lastVal(labPoints(workspace, "glu")) ?? det.base.glucose,
    }
    : REAL_NUTRITION_MISSING;
  const checks = nutritionChecks(input);
  const icuDays = detail.snapshot.hour === null ? null
    : Math.max(1, Math.ceil(detail.snapshot.hour / 24));
  // 结构化达标率（禁止从核查文案正则反解析）
  const rates = nutritionAttainmentRates(input);
  const attainPct = rates.kcalRate === null ? null : Math.round(rates.kcalRate);
  const proteinPct = rates.proteinRate === null ? null : Math.round(rates.proteinRate);
  const active = (types: string[]) => detail.interventions.filter((i) =>
    types.includes(i.type)
    && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const vaso = active(["norepinephrine", "epinephrine", "dopamine"]);
  const nrs = det ? nrs2002(det.nrs) : null;
  const readiness = enReadinessChecks({
    map: detail.snapshot.latest.map ?? null,
    lactate: detail.snapshot.latest.lactate ?? null,
    vasopressorDose: vaso.find((i) => i.type === "norepinephrine")?.dose ?? null,
    onVasopressor: demo || vaso.length ? vaso.length > 0 : null,
  });
  const pn = pnDecisionCheck({
    icuDays, route: input.route, attainmentPct: attainPct,
    nrsScore: nrs?.score ?? null, parenteralPct: det?.parenteralPct ?? null,
  });
  const special = specialPopulationChecks({
    age: detail.patient.age, bmi: dosing.bmi, diagnosis: detail.patient.diagnosis,
    pfRatio: detail.snapshot.latest.pfRatio ?? null,
    onRrt: demo || active(["rrt"]).length ? active(["rrt"]).length > 0 : null,
    creatinineMgDl: detail.snapshot.latest.creatinine ?? null,
    bilirubinMgDl: detail.snapshot.latest.bilirubin ?? null,
  });
  const pathway = intolerancePathwayChecks(det?.tolerance ?? null, det?.interruptions ?? null);
  const electrolytesLow = electrolytesLowFlag(
    input.phosphate, input.potassium, input.magnesium);
  const refeedingRisk = det
    ? refeedingRiskCheck(det.nrs, electrolytesLow)
    : { label: "再喂养风险分层", level: "unknown" as const, detail: "筛查要素未接入，分层待核实" };
  const mnutric = det ? mnutricScore({
    age: detail.patient.age, apache2: det.mnutric.apache2,
    sofa: detail.snapshot.sofa.complete ? detail.snapshot.sofa.total : null,
    comorbidities: det.mnutric.comorbidities, preIcuDays: det.mnutric.preIcuDays,
  }) : null;
  return {
    ctx, detail, det, input, workspace, checks, dosing, icuDays,
    attainPct, proteinPct, nrs, readiness, pn, special, pathway,
    refeedingRisk, mnutric,
    gap: det ? cumulativeGap(det.days) : null,
    nonNutri: det ? nonNutritionalKcal(det) : null,
    targets: nutritionTargets(icuDays),
    missing: demo ? [] : ["营养结构化数据（途径/给予量/耐受/体重）未接入"],
  };
}
type NutritionCtx = Awaited<ReturnType<typeof nutritionContext>>;

const dayLines = (n: NutritionCtx): string => n.det?.days.length
  ? n.det.days.map((d) => `第${d.day}天热量 ${d.kcalDelivered ?? "未知"}/${d.kcalTarget ?? "未知"} 千卡`
    + `（${d.kcalTarget && d.kcalDelivered !== null ? Math.round(d.kcalDelivered / d.kcalTarget * 100) : "未知"}%）、`
    + `蛋白 ${d.proteinDelivered ?? "未知"}/${d.proteinTarget ?? "未知"} 克`).join("；")
  : "逐日目标与给予量未接入";
const interruptionHours = (n: NutritionCtx): number | null =>
  n.det?.interruptions ? n.det.interruptions.reduce((a, x) => a + x.hours, 0) : null;
/** 缺口归因占比：中断时长折算热量 vs 总缺口（估算口径明示，非因果）。 */
function gapAttribution(n: NutritionCtx): string {
  if (!n.det || !n.gap || n.gap.kcalDeficit === null) {
    return "缺口归因数据未接入，无法拆分中断/不耐受/途径占比";
  }
  const hours = interruptionHours(n) ?? 0;
  const lastDay = n.det.days[n.det.days.length - 1];
  const hourly = lastDay?.kcalTarget ? lastDay.kcalTarget / 24 : null;
  const interruptionKcal = hourly !== null ? Math.round(hourly * hours) : null;
  const deficit = n.gap.kcalDeficit;
  const share = interruptionKcal !== null && deficit > 0
    ? Math.min(100, Math.round((interruptionKcal / deficit) * 100)) : null;
  const tol = n.det.tolerance ?? [];
  const tolSignals = [
    tol.some((t) => (t.gastricResidualMl ?? 0) > 500) ? "胃残余超 500 毫升" : null,
    tol.some((t) => t.bloating) ? "腹胀" : null,
    tol.some((t) => (t.diarrheaStools ?? 0) >= 3) ? "腹泻" : null,
    tol.some((t) => t.vomiting) ? "呕吐" : null,
  ].filter(Boolean);
  return `累计热量缺口 ${deficit} 千卡、蛋白缺口 ${n.gap.proteinDeficit ?? "未知"} 克`
    + `（${n.gap.days} 天累计达标热量 ${n.gap.kcalPct ?? "未知"}%、蛋白 ${n.gap.proteinPct ?? "未知"}%）；`
    + `近24h中断 ${hours} 小时，按当日目标速率折算约 ${interruptionKcal ?? "未知"} 千卡`
    + `${share !== null ? `，约占累计缺口 ${share}%（折算估算，非因果归因）` : ""}；`
    + `不耐受信号${tolSignals.length ? tolSignals.join("、") : "无"}；`
    + `途径${n.input.route ?? "未知"}${(n.det.parenteralPct ?? 0) > 0 ? `（肠外占热量 ${n.det.parenteralPct}%）` : ""}，`
    + `非营养热量约 ${n.nonNutri ?? "未知"} 千卡每日须计入总量`;
}

async function assembleNutritionSummary(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  return structuredDraft(n.ctx, "营养评估摘要草稿",
    `${n.input.route ?? "途径未知"}营养，热量达标 ${n.attainPct ?? "未知"}%、蛋白达标 ${n.proteinPct ?? "未知"}%，`
    + `待复核 ${attentionOf(n.checks).length} 项、未知 ${unknownOf(n.checks).length} 项（规则评估${demo ? "，演示派生" : ""}）`,
    [`核查：${checkText(n.checks)}。`,
     n.nrs ? `筛查总分 ${n.nrs.score ?? "待核实"}（${n.nrs.risk}）。` : "筛查要素未接入。"],
    attentionOf(n.checks).map((c) => `复核${c.label}`),
    "整理成营养评估摘要草稿；", n.missing);
}

/** 查房前：四维综合评估（风险/达标/耐受/代谢）。 */
async function assembleNutritionComprehensive(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const dim = (label: string, checks: RuleCheck[]) => {
    const att = attentionOf(checks), unk = unknownOf(checks);
    return `${label}${att.length ? `待复核（${att.map((c) => c.label).join("、")}）`
      : unk.length ? "部分未知" : "无异常信号"}`;
  };
  const metabolic = n.checks.filter((c) => ["再喂养风险", "血糖"].includes(c.label));
  return structuredDraft(n.ctx, "营养四维综合评估草稿",
    [dim("风险", n.nrs?.elements ?? []), dim("达标", n.checks.filter((c) => c.label.includes("达标"))),
     dim("耐受", [...n.checks.filter((c) => c.label === "喂养耐受"), ...n.pathway]),
     dim("代谢", [...metabolic, n.refeedingRisk])].join("；")
    + `。今天喂够了吗：热量 ${n.attainPct ?? "未知"}%、蛋白 ${n.proteinPct ?? "未知"}%（${n.targets?.phase ?? "分期未知"}）`,
    [`风险维：${n.nrs ? `筛查 ${n.nrs.score ?? "待核实"} 分（${n.nrs.risk}）；${checkText(n.nrs.elements)}` : "筛查未接入"}；`
      + `改良营养风险评分 ${n.mnutric?.score ?? "待核实"} 分（≥5 高风险）。`,
     `达标维：${dayLines(n)}。${gapAttribution(n)}。`,
     `耐受维：${checkText(n.pathway)}。`,
     `代谢维：${checkText([...metabolic, n.refeedingRisk])}；`
      + `${seriesLine("血磷", "mmol/L", labPoints(n.workspace, "phos"), 2)}；`
      + `${seriesLine("血糖", "mmol/L", labPoints(n.workspace, "glu"))}。`,
     `启动与肠外：${checkText([...n.readiness, n.pn])}。`],
    [...attentionOf([...n.checks, ...n.pathway, n.pn, n.refeedingRisk]).map((c) => `复核${c.label}：${c.detail}`),
     ...unknownOf(n.checks).map((c) => `补核${c.label}（未知不等于正常）`)],
    "整理成查房前营养四维综合评估草稿，四维分段；", n.missing);
}

/** 床旁：今天喂够了吗/为什么没达标（多日趋势+缺口归因占比）。 */
async function assembleNutritionGap(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const trend = n.det?.days.map((d) => d.kcalTarget && d.kcalDelivered !== null
    ? Math.round(d.kcalDelivered / d.kcalTarget * 100) : null).filter((v) => v !== null) as number[];
  const trendText = trend?.length >= 2
    ? `热量达标率由第1天 ${trend[0]}% 变为最新 ${trend[trend.length - 1]}%`
      + `（${trend[trend.length - 1] >= trend[0] ? "递增中" : "较前下降，查中断与耐受"}）`
    : "多日达标趋势数据不足";
  return structuredDraft(n.ctx, "达标差距分析草稿",
    `热量达标 ${n.attainPct ?? "未知"}%、蛋白达标 ${n.proteinPct ?? "未知"}%；${trendText}`,
    [`逐日：${dayLines(n)}。`, `${gapAttribution(n)}。`,
     `中断明细：${n.det?.interruptions?.length
       ? n.det.interruptions.map((x) => `${x.reason} ${x.hours} 小时`).join("、") : "无记录或未接入"}。`,
     `肠外时机：${n.pn.detail}。早期低热卡分期目标已含渐进口径，不误读为未达标。`],
    ["核对中断原因与容量导向补足执行", "核对途径与速率递增节奏",
     ...(n.pn.level === "warn" ? ["评估补充性肠外时机（医生决策）"] : [])],
    "整理成达标差距分析草稿，写清趋势、缺口拆分与占比口径；", n.missing);
}

/** 床旁：喂养方案核查清单（途径/速率/配方对照指南）。 */
async function assembleNutritionPlan(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const planChecks: RuleCheck[] = [
    { label: "启动时机", level: n.checks.find((c) => c.label === "营养启动")?.level ?? "unknown",
      detail: n.checks.find((c) => c.label === "营养启动")?.detail ?? "未知" },
    ...n.readiness,
    { label: "途径", level: n.input.route ? "ok" : "unknown",
      detail: n.input.route ? `${n.input.route}营养（胃内优先，不耐受促动力后评估幽门后）` : "途径未接入" },
    { label: "速率", level: n.det?.enteralRateMlH === null || !n.det ? "unknown" : "ok",
      detail: n.det?.enteralRateMlH != null
        ? `肠内 ${n.det.enteralRateMlH} 毫升每小时持续泵入，核对与分期目标递增是否匹配` : "速率未接入" },
    { label: "配方", level: n.det?.formula ? "ok" : "unknown",
      detail: n.det?.formula ? `${n.det.formula}（整蛋白首选，不常规免疫营养）` : "配方未接入" },
    { label: "计重体重", level: n.dosing.dosingKg === null ? "unknown" : "ok", detail: n.dosing.basis },
    { label: "分期目标", level: n.targets ? "ok" : "unknown",
      detail: n.targets ? `${n.targets.phase}：热量 ${n.targets.kcal[0]}–${n.targets.kcal[1]} 千卡每公斤每日、蛋白 ${n.targets.protein[0]}–${n.targets.protein[1]} 克每公斤每日` : "入科天数缺失" },
    n.pn,
  ];
  return structuredDraft(n.ctx, "喂养方案核查清单草稿",
    `方案核查待复核 ${attentionOf(planChecks).length} 项、未知 ${unknownOf(planChecks).length} 项`,
    [`逐项：${checkText(planChecks)}。`],
    attentionOf(planChecks).map((c) => `核查${c.label}`),
    "整理成喂养方案核查清单草稿，逐项对照指南；", n.missing);
}

async function assembleNutritionIntolerance(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const tol = n.det?.tolerance?.length
    ? n.det.tolerance.map((t) => `${t.hourAgo} 小时前胃残余 ${t.gastricResidualMl ?? "未测"} 毫升、`
      + `腹胀${t.bloating === null ? "未记录" : t.bloating ? "有" : "无"}、腹泻 ${t.diarrheaStools ?? "未记录"} 次、`
      + `呕吐${t.vomiting === null ? "未记录" : t.vomiting ? "有" : "无"}`).join("；")
    : "耐受记录未接入";
  return structuredDraft(n.ctx, "喂养不耐受原因汇总草稿",
    n.checks.find((c) => c.label === "喂养耐受")?.detail ?? "耐受未知",
    [`时间线：${tol}。`, `处理路径：${checkText(n.pathway)}。`,
     "口径：胃残余单独一项不定义不耐受，未超 500 毫升不单独停喂；腹泻先查因（抗生素、渗透压、艰难梭菌）不盲目停喂——信息化腹泻处置流程可减少喂养中断（国内 ICU 实践）。",
     `同期信号：血糖 ${n.input.glucose ?? "缺失"}、钾 ${n.input.potassium ?? "缺失"}、镁 ${n.input.magnesium ?? "缺失"}；`
      + `中断 ${interruptionHours(n) ?? "未知"} 小时。相关不等于因果。`],
    attentionOf(n.pathway).map((c) => `核查${c.label}`),
    "整理成喂养不耐受原因汇总草稿；", demo ? [] : ["胃肠耐受记录未接入"]);
}

/** 床旁：再喂养风险综合评估（分层+电解质趋势）。 */
async function assembleNutritionRefeeding(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const phos = labPoints(n.workspace, "phos");
  return structuredDraft(n.ctx, "再喂养风险综合评估草稿",
    `${n.refeedingRisk.detail}；${refeedingCheck(phos).detail}`,
    [`分层依据：${n.nrs ? checkText(n.nrs.elements) : "筛查未接入"}。`,
     `${seriesLine("血磷", "mmol/L", phos, 2)}；${seriesLine("钾", "mmol/L", labPoints(n.workspace, "k"))}；`
      + `${seriesLine("镁", "mmol/L", labPoints(n.workspace, "mg"), 2)}。`,
     "分级口径：磷钾镁任一较基线下降 10% 至 20% 轻度、20% 至 30% 中度、超过 30% 重度；喂养启动后 5 天内每日监测，高危低热量启动缓慢递增。"],
    ["核查硫胺素补充记录", "核查电解质复查频次与递增速率", "核查启动前电解质基线"],
    "整理成再喂养风险综合评估草稿；", demo ? [] : ["营养与电解质序列未接入"]);
}

/** 床旁：血糖波动与喂养关联汇总。 */
async function assembleNutritionGlucose(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const glu = labPoints(n.workspace, "glu");
  const highs = glu.filter((p) => p.value > 10).length;
  const lows = glu.filter((p) => p.value < 3.9).length;
  return structuredDraft(n.ctx, "血糖波动与喂养关联汇总草稿",
    glu.length
      ? `血糖最新 ${lastVal(glu)} mmol/L，序列中超 10 共 ${highs} 点、低于 3.9 共 ${lows} 点`
      : "血糖序列未接入，波动未知",
    [`${seriesLine("血糖", "mmol/L", glu)}。`,
     `喂养同期：途径${n.input.route ?? "未知"}、速率 ${n.det?.enteralRateMlH ?? "未知"} 毫升每小时、`
      + `中断 ${interruptionHours(n) ?? "未知"} 小时、非营养热量约 ${n.nonNutri ?? "未知"} 千卡每日`
      + `（含静脉葡萄糖折算）；热量达标 ${n.attainPct ?? "未知"}%。`,
     "关联口径：中断后低血糖、过度喂养与应激高血糖须床旁鉴别，时间相关不等于因果；胰岛素记录未接入不臆测。"],
    [...(lows ? ["复核低血糖时点与喂养中断/胰岛素时序"] : []),
     ...(highs ? ["复核配方能量密度与血糖管理目标（上限约 10）"] : []),
     "核查血糖监测频次"],
    "整理成血糖波动与喂养关联汇总草稿；", demo ? ["胰岛素记录未接入"] : ["血糖与营养序列未接入"]);
}

/** 床旁：特殊人群营养要点（脓毒症/ARDS/AKI-CRRT/肝衰/肥胖/高龄）。 */
async function assembleNutritionSpecial(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const hit = n.special.filter((c) => c.level === "warn");
  return structuredDraft(n.ctx, "特殊人群营养要点草稿",
    hit.length ? `命中 ${hit.map((c) => c.label).join("、")} 特殊核查` : "未命中特殊人群核查或信息不全待核实",
    [`逐项：${checkText(n.special)}。`,
     `当前达标热量 ${n.attainPct ?? "未知"}%、蛋白 ${n.proteinPct ?? "未知"}%，计重体重 ${n.dosing.dosingKg ?? "未知"} 公斤。`],
    hit.map((c) => `按${c.label}要点复核目标与监测`),
    "整理成特殊人群营养要点草稿；", n.missing);
}

/** 床旁/护士：喂养中断预防清单。 */
async function assembleNutritionInterruption(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const hours = interruptionHours(n);
  return structuredDraft(n.ctx, "喂养中断预防清单草稿",
    hours === null ? "中断记录未接入，预防清单按通用风险列示"
      : `近24h中断 ${hours} 小时${hours >= 6 ? "，已达容量导向补足核查阈值" : ""}`,
    [`中断明细：${n.det?.interruptions?.length
       ? n.det.interruptions.map((x) => `${x.reason} ${x.hours} 小时`).join("、") : "无记录或未接入"}。`,
     `耐受路径：${checkText(n.pathway)}。`,
     "预防口径：胃残余未超 500 毫升不单独停喂；外出检查/操作前评估暂停必要性；腹泻查因处理不盲目停喂；中断后容量导向补足、不单次大剂量追赶。"],
    ["核对今日检查操作安排与暂停计划", "核对胃残余测量与停喂指征记录",
     "核对管路位置确认与床头抬高", "中断超 6 小时核查补足执行"],
    "整理成喂养中断预防清单草稿（护士床旁执行核查）；",
    demo ? [] : ["中断记录未接入"]);
}

/** 床旁：肠外转肠内过渡评估。 */
async function assembleNutritionTransition(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const ready = n.attainPct !== null && n.attainPct >= 60
    && attentionOf(n.pathway).length === 0;
  return structuredDraft(n.ctx, "肠外转肠内过渡评估草稿",
    n.input.route === null ? "途径未知，过渡条件待核实"
      : (n.det?.parenteralPct ?? 0) === 0 ? "当前全肠内，无肠外过渡问题"
      : `肠外占热量 ${n.det?.parenteralPct}%、肠内达标 ${n.attainPct ?? "未知"}%，`
        + `${ready ? "具备评估逐步减停肠外条件" : "肠内尚不足以支撑减停肠外，继续双路并递增肠内"}`,
    [`肠外时机核查：${n.pn.detail}。`, `耐受：${checkText(n.pathway)}。`,
     `逐日达标：${dayLines(n)}。`,
     "过渡口径：肠内达标 60% 至 80% 后逐步减停肠外防过度喂养；过渡期监测血糖、电解质与甘油三酯（甘油三酯未接入）。"],
    ["核查肠内递增计划与耐受", "核查肠外减停节奏（医生决策）", "核查血糖电解质监测"],
    "整理成肠外转肠内过渡评估草稿；", demo ? ["甘油三酯未接入"] : n.missing);
}

/** 查房前：营养查房要点一键生成。 */
async function assembleNutritionRounds(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  return structuredDraft(n.ctx, "营养查房要点草稿",
    `查房先答三问：喂够了吗（热量 ${n.attainPct ?? "未知"}%/蛋白 ${n.proteinPct ?? "未知"}%）、`
    + `耐受吗（${n.checks.find((c) => c.label === "喂养耐受")?.detail ?? "未知"}）、`
    + `代谢稳吗（${n.refeedingRisk.level === "danger" ? "再喂养高危" : "见电解质趋势"}）`,
    [`风险与分期：筛查 ${n.nrs?.score ?? "待核实"} 分，${n.targets?.phase ?? "分期未知"}，计重体重 ${n.dosing.dosingKg ?? "未知"} 公斤。`,
     `${gapAttribution(n)}。`, `特殊人群：${checkText(n.special)}。`,
     `启动门控：${checkText(n.readiness)}。`],
    [...attentionOf([...n.checks, ...n.pathway]).map((c) => `查房核查${c.label}`),
     "与营养师核对配方与目标", "核对今日中断预防安排"],
    "整理成营养查房要点草稿，按查房提问顺序；", n.missing);
}

/** 查房前：AI 待办清单（异常自动生成待确认事项）。 */
async function assembleNutritionTodo(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const all = [...n.checks, ...n.readiness, n.pn, ...n.pathway, n.refeedingRisk, ...n.special];
  const att = attentionOf(all), unk = unknownOf(all);
  return structuredDraft(n.ctx, "营养待办清单草稿",
    `待确认事项 ${att.length} 项、待补核 ${unk.length} 项（由核查异常自动生成，须人工确认后执行）`,
    [`异常依据：${att.length ? checkText(att) : "无异常核查项"}。`],
    [...att.map((c) => `【待确认】${c.label}：${c.detail}`),
     ...unk.map((c) => `【待补核】${c.label}：${c.detail}`)],
    "整理成营养待办清单草稿，逐项待确认；", n.missing);
}

/** 床旁：异常变化主动提示（趋势突变核查）。 */
async function assembleNutritionAnomaly(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  const swings = [
    swingLine("血糖", "mmol/L", labPoints(n.workspace, "glu"), 30),
    swingLine("血磷", "mmol/L", labPoints(n.workspace, "phos"), 20, 2),
    swingLine("钾", "mmol/L", labPoints(n.workspace, "k"), 15),
    swingLine("镁", "mmol/L", labPoints(n.workspace, "mg"), 20, 2),
    swingLine("前白蛋白", "mg/L", labPoints(n.workspace, "prealb"), 30, 0),
  ].filter(Boolean) as string[];
  const attainDrop = n.det && n.det.days.length >= 2
    ? (() => {
      const pcts = n.det.days.map((d) => d.kcalTarget && d.kcalDelivered !== null
        ? Math.round(d.kcalDelivered / d.kcalTarget * 100) : null).filter((v) => v !== null) as number[];
      return pcts.length >= 2 && pcts[pcts.length - 1] < pcts[pcts.length - 2] - 20
        ? `热量达标率较前一日下降超过 20 个百分点（${pcts[pcts.length - 2]}% 到 ${pcts[pcts.length - 1]}%）` : null;
    })() : null;
  const items = [...swings, ...(attainDrop ? [attainDrop] : [])];
  return structuredDraft(n.ctx, "营养异常变化提示草稿",
    items.length ? `检出 ${items.length} 项趋势突变待床旁核查` : "未检出达阈值的趋势突变（序列不足时不等于平稳）",
    [`突变明细：${items.length ? items.join("；") : "无"}。`,
     `${seriesLine("血糖", "mmol/L", labPoints(n.workspace, "glu"))}；`
      + `${seriesLine("血磷", "mmol/L", labPoints(n.workspace, "phos"), 2)}。`,
     "口径：规则阈值提示核查，非预测模型；突变先核对采样时点、喂养中断与检验误差。"],
    items.map((x) => `核查：${x}`),
    "整理成营养异常变化提示草稿；", n.missing);
}

/** 交班：营养段落（可并入交班）。 */
async function assembleNutritionHandover(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const n = await nutritionContext(req, deps, demo);
  return structuredDraft(n.ctx, "营养交班段落草稿",
    `${n.input.route ?? "途径未知"}营养${n.det?.formula ? `（${n.det.formula}）` : ""}，`
    + `速率 ${n.det?.enteralRateMlH ?? "未知"} 毫升每小时，热量达标 ${n.attainPct ?? "未知"}%、蛋白 ${n.proteinPct ?? "未知"}%`,
    [`耐受：${n.checks.find((c) => c.label === "喂养耐受")?.detail ?? "未知"}；中断 ${interruptionHours(n) ?? "未知"} 小时。`,
     `代谢：血糖 ${n.input.glucose ?? "缺失"}、磷 ${n.input.phosphate ?? "缺失"}、钾 ${n.input.potassium ?? "缺失"}、镁 ${n.input.magnesium ?? "缺失"}；${n.refeedingRisk.detail}。`,
     `累计缺口热量 ${n.gap?.kcalDeficit ?? "未知"} 千卡、蛋白 ${n.gap?.proteinDeficit ?? "未知"} 克；肠外占 ${n.det?.parenteralPct ?? "未知"}%。`],
    attentionOf(n.checks).map((c) => `交班提醒复核${c.label}`),
    "整理成可并入交班的营养段落草稿，简洁；", n.missing);
}

const NUTRITION_QUERY_TOPICS: [RegExp, string, (n: NutritionCtx) => string][] = [
  [/喂够|达标|热量|蛋白|缺口/, "达标与缺口", (n) =>
    `热量达标 ${n.attainPct ?? "未知"}%、蛋白达标 ${n.proteinPct ?? "未知"}%。${gapAttribution(n)}。逐日：${dayLines(n)}。`],
  [/耐受|胃残余|腹胀|腹泻|呕吐/, "喂养耐受", (n) =>
    `${n.checks.find((c) => c.label === "喂养耐受")?.detail ?? "耐受未知"}。路径：${checkText(n.pathway)}。`],
  [/再喂养|磷|钾|镁|电解质/, "再喂养与电解质", (n) =>
    `${n.refeedingRisk.detail}。${refeedingCheck(labPoints(n.workspace, "phos")).detail}。`],
  [/血糖/, "血糖", (n) => seriesLine("血糖", "mmol/L", labPoints(n.workspace, "glu")) + "。"],
  [/途径|肠外|肠内|速率|配方/, "途径与方案", (n) =>
    `途径${n.input.route ?? "未知"}，速率 ${n.det?.enteralRateMlH ?? "未知"} 毫升每小时，配方${n.det?.formula ?? "未接入"}，肠外占 ${n.det?.parenteralPct ?? "未知"}%。${n.pn.detail}。`],
  [/中断|暂停/, "喂养中断", (n) =>
    `近24h中断 ${interruptionHours(n) ?? "未知"} 小时：${n.det?.interruptions?.map((x) => `${x.reason} ${x.hours} 小时`).join("、") || "无记录或未接入"}。`],
  [/风险|筛查|评分/, "营养风险", (n) =>
    `筛查 ${n.nrs?.score ?? "待核实"} 分（${n.nrs?.risk ?? "待核实"}），改良营养风险评分 ${n.mnutric?.score ?? "待核实"} 分。`],
  [/特殊|脓毒|肾|肝|肥胖|高龄/, "特殊人群", (n) => checkText(n.special) + "。"],
];
async function assembleNutritionQuery(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const question = (req.question ?? "").trim();
  if (!question) throw new AiFeatureError("须提供查询问题", 400, "bad_request");
  const n = await nutritionContext(req, deps, demo);
  const supported = "可查：达标与缺口、耐受、再喂养与电解质、血糖、途径与方案、中断、营养风险、特殊人群。只查本模块数据，只查不改。";
  if (isWriteQuestion(question) || /调到|调高|调低|加快喂养|减慢喂养|停喂|开始喂养/.test(question)) {
    const draft = `该问题属于写操作，已拒绝：模块提问只查不改，不能下医嘱或调速率。${supported}`;
    return { factsText: draft, templateDraft: draft, citations: ["模块白名单查询（服务端确定性执行）"],
      missing: [], intent: { code: "write_refused", label: "写操作已拒绝（只查不改）", params: {} },
      rows: null, instruction: "", forbiddenStrings: n.ctx.forbiddenStrings, deterministic: true };
  }
  const hit = NUTRITION_QUERY_TOPICS.find(([re]) => re.test(question));
  if (!hit) {
    const draft = `未识别该营养问题，未执行检索。${supported}`;
    return { factsText: draft, templateDraft: draft, citations: ["模块白名单查询（服务端确定性执行）"],
      missing: [], intent: null, rows: null, instruction: "",
      forbiddenStrings: n.ctx.forbiddenStrings, deterministic: true };
  }
  const facts = structuredDraft(n.ctx, `营养提问答复草稿（${hit[1]}）`,
    hit[2](n), [`问题主题：${hit[1]}（白名单匹配，问题原文不喂模型）。`],
    ["答复须人工核对原始记录"], "整理成营养提问答复草稿，只答所问主题；", n.missing);
  return { ...facts, intent: { code: "nutrition_query", label: hit[1], params: {} } };
}

/** 质控复盘：全科营养巡查（按风险排序，聚合不喂模型标识）。 */
async function assembleNutritionPatrol(
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean,
): Promise<AssembledFacts> {
  const overview = await deps.adapter.getOverview();
  const scored = overview.items.map((item) => {
    const base = demo ? demoNutrition(item.patient.id, item.snapshot.hour) : null;
    // 巡查与详情同口径注入计重体重（校正/蛋白体重），禁止巡查按实际体重
    const dosing = base ? dosingWeight(
      base.weightKg, demoHeightCm(item.patient.id),
      item.patient.sex === "未知" ? null : item.patient.sex) : null;
    const input = base && dosing
      ? { ...base, dosingKg: dosing.dosingKg, proteinKg: dosing.proteinKg }
      : base;
    const checks = input ? nutritionChecks(input) : [];
    const danger = checks.filter((c) => c.level === "danger").length;
    const warn = checks.filter((c) => c.level === "warn").length;
    const unknown = checks.filter((c) => c.level === "unknown").length;
    return { item, input, checks, score: danger * 3 + warn, danger, warn, unknown };
  }).sort((a, b) => b.score - a.score || b.unknown - a.unknown);
  const rows: AiFeatureRow[] = scored.map(({ item, input, checks }) => ({
    bed: item.stay.bed, name: item.patient.name,
    detail: input
      ? `${input.route ?? "途径未知"}；${attentionOf(checks).map((c) => `${c.label}待复核`).join("、") || "核查无异常"}`
        + `${unknownOf(checks).length ? `；未知 ${unknownOf(checks).length} 项` : ""}`
      : "营养结构化数据未接入，巡查项未知（不等于正常）",
    // 结构化筛选字段：只供前端巡查表筛选，不喂模型、不进草稿
    level: input ? patrolLevelFromChecks(checks) : "unknown",
    hasUnknown: !input || unknownOf(checks).length > 0,
    attainment: nutritionAttainment(input?.route ?? null, checks),
  }));
  const dangerTotal = scored.reduce((a, x) => a + x.danger, 0);
  const warnTotal = scored.reduce((a, x) => a + x.warn, 0);
  const notStarted = scored.filter((x) => x.input?.route === "未开始").length;
  const factLines = [
    `结论：全科 ${scored.length} 人营养巡查（${demo ? "演示派生" : "真实模式结构化数据未接入"}），`
      + `异常核查 ${dangerTotal} 项、待复核 ${warnTotal} 项、未启动营养 ${demo ? notStarted : "未知"} 人，清单按风险排序见结果列表。`,
    "依据：排序口径为异常项权重高于待复核项，未知项单独标注不计入正常；"
      + "质控关注 48 小时内启动率、72 小时达标率与喂养中断率（闭环管理口径）。",
    "待核查：优先巡查清单前列患者启动时效、达标与耐受；未知项补结构化记录。本项只出巡查清单草稿，不下医嘱。",
  ];
  return {
    factsText: factLines.join("\n"),
    templateDraft: ["【全科营养巡查清单草稿】", ...factLines,
      ...rows.slice(0, 20).map((r) => `${r.bed ?? "床位未知"} ${r.name ?? "姓名未知"}：${r.detail}`),
      ...(rows.length > 20
        ? [`草稿仅列前 20 人，共 ${rows.length} 人，完整清单见结果列表。`] : []),
      REVIEW_LINE].join("\n"),
    citations: [demo ? "演示派生聚合" : "真实截面聚合", "巡查清单标识不喂模型"],
    missing: [
      ...(demo ? [] : ["营养结构化数据未接入，全科巡查项未知"]),
      ...(rows.length > ROW_CAP
        ? [`巡查清单共 ${rows.length} 人，仅返回风险排序前 ${ROW_CAP} 人`] : []),
    ],
    intent: null, rows: rows.slice(0, ROW_CAP),
    instruction: "整理成全科营养巡查摘要，只用聚合数字，不要列举患者姓名床号；",
    forbiddenStrings: unique(rows.flatMap((r) => [r.name ?? "", r.bed ?? ""])),
  };
}

/* ---------- 呼吸 AI ---------- */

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
  const ventilated = demo || vent ? Boolean(vent) : null;
  const airway = demo ? demoAirway(detail.patient.id, Boolean(ventilated)) : REAL_AIRWAY_MISSING;
  const input = {
    ventilated,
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
      && (i.endHour === null || i.endHour >= detail.snapshot.hour))
      ? true : demo || detail.supportKnown.vasopressor ? false : null,
    // 剂量经映射层按单位换算为 µg/kg/min，未知单位为 null（不假设）
    vasopressorDoseUgKgMin: detail.interventions.find((i) =>
      i.type === "norepinephrine"
      && (i.endHour === null || i.endHour >= detail.snapshot.hour))?.dose ?? null,
  };
  const fio2Pts = detail.series.fio2 ?? [];
  const pfPts = detail.series.pfRatio ?? [];
  const hours = [...new Set([...fio2Pts, ...pfPts].map((p) => p.hour))].sort((a, b) => a - b);
  const at = (pts: { hour: number; value: number }[], hour: number) => {
    let v: number | null = null;
    for (const p of pts) { if (p.hour <= hour) v = p.value; else break; }
    return v;
  };
  const ventSeries = demo && ventilated
    ? demoVentSeries(detail.patient.id, hours.map((hour) => ({
      hour, fio2: at(fio2Pts, hour), pfRatio: at(pfPts, hour) })))
    : [];
  const lastVent = ventSeries[ventSeries.length - 1] ?? null;
  const sex = detail.patient.sex === "未知" ? null : detail.patient.sex;
  const heightCm = demo ? demoHeightCm(detail.patient.id) : null;
  const vtMl = (demo ? param("潮气量") : null) ?? lastVent?.vtMl ?? null;
  const extras = demo ? demoRespExtras(detail.patient.id, Boolean(ventilated), input.pfRatio)
    : { onNeuromuscularBlockade: null, sedationInterruptionToday: null,
        cuffLeakTest: null, postExtubationSupport: null };
  const sbtFullInput = {
    ...input,
    gcs: detail.snapshot.latest.gcs ?? null,
    temp: detail.snapshot.latest.temp ?? null,
    hgb: lastVal(labPoints(workspace, "hgb")),
    cough: demo && ventilated
      ? (airway.suctionPerDay !== null && airway.suctionPerDay >= 10 ? "弱" as const : "强" as const) : null,
    secretions: demo && ventilated
      ? ((airway.suctionPerDay ?? 0) >= 8 ? "多" as const : "少" as const) : null,
  };
  const steps = respiratoryProcessSteps(sbtFullInput, {
    age: detail.patient.age, sex, heightCm, vtMl,
    pplat: lastVent?.pplat ?? null, ...extras,
    vapRecorded: demo ? demoVapRecorded(detail.patient.id) : null,
    fluidBalance24: workspace.fluidTotals.balance24,
  });
  return {
    ctx, detail, workspace, vent, input, airway, ventSeries, lastVent,
    sex, heightCm, vtMl, extras, sbtFullInput, steps,
    sbt: sbtFullAssessment(sbtFullInput),
    sbtFull: sbtFullChecks(sbtFullInput),
    vap: vapChecks(ventilated, demo ? demoVapRecorded(detail.patient.id) : null),
    airwayChecksList: airwayChecks(airway),
    extubation: extubationRiskChecks({
      age: detail.patient.age, ventHours: input.ventHours,
      cough: sbtFullInput.cough, secretions: sbtFullInput.secretions,
      fluidBalance24: workspace.fluidTotals.balance24, pfRatio: input.pfRatio,
    }),
    pbw: idealBodyWeightDevine(sex, heightCm),
    mp: mechanicalPowerEstimate(input.rr, lastVent?.vtMl ?? null,
      lastVent?.pplat ?? null, lastVent?.driving ?? null),
    missing: demo ? ["镇静评分（RASS）未接入", "呼吸机波形未接入，人机不同步不评估"]
      : ["呼吸机参数接口未接入", "镇静评分（RASS）未接入", "呼吸机波形未接入，人机不同步不评估"],
  };
}
type RespiratoryCtx = Awaited<ReturnType<typeof respiratoryContext>>;
const stepChecks = (r: RespiratoryCtx, name: string): RuleCheck[] =>
  r.steps.find((s) => s.step === name)?.checks ?? [];

async function assembleRespiratorySummary(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  return structuredDraft(r.ctx, "呼吸支持评估摘要草稿",
    `${r.workspace.vent.mode}，氧合指数 ${r.input.pfRatio === null ? "缺失" : Math.round(r.input.pfRatio)}，脱机初筛${r.sbt.status}`,
    [`通气参数：${r.workspace.vent.params.map((x) => `${x.label} ${x.value}`).join("，")}。`,
     `脱机初筛：${checkText(r.sbt.checks)}。`,
     `VAP预防：${checkText(r.vap)}。气道：${checkText(r.airwayChecksList)}。`],
    attentionOf([...r.sbtFull, ...r.vap]).map((c) => `复核${c.label}`),
    "整理成呼吸支持评估摘要草稿；", r.missing);
}

/** 查房前：四维综合评估（氧合/通气/脱机/VAP）。 */
async function assembleRespiratoryComprehensive(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const dim = (label: string, checks: RuleCheck[]) => {
    const att = attentionOf(checks), unk = unknownOf(checks);
    return `${label}${att.length ? `待复核（${att.map((c) => c.label).join("、")}）`
      : unk.length ? "部分未知" : "无异常信号"}`;
  };
  return structuredDraft(r.ctx, "呼吸四维综合评估草稿",
    [dim("氧合", stepChecks(r, "氧合目标与 PEEP/FiO₂")),
     dim("通气", stepChecks(r, "通气启动与肺保护")),
     dim("脱机", stepChecks(r, "每日镇静中断与脱机筛查")),
     dim("VAP预防", r.vap)].join("；")
    + `。能不能脱机：初筛${r.sbt.status}，已通气 ${r.input.ventHours === null ? "未知" : Math.round(r.input.ventHours) + " 小时"}`,
    [`氧合维：${seriesLine("氧合指数", "mmHg", r.detail.series.pfRatio ?? [], 0)}；`
      + `${seriesLine("FiO₂", "%", r.detail.series.fio2 ?? [], 0)}。`,
     `通气维：${checkText(stepChecks(r, "通气启动与肺保护"))}；机械功弹性下限估算 ${r.mp ? `${r.mp.value} 焦耳每分钟（${r.mp.label}）` : "未接入"}（观察性，无验证阈值）。`,
     `脱机维：${checkText(r.sbtFull)}。`,
     `VAP维：${checkText(r.vap)}。气道：${checkText(r.airwayChecksList)}。`],
    [...attentionOf(r.steps.flatMap((s) => s.checks)).map((c) => `复核${c.label}：${c.detail}`)],
    "整理成查房前呼吸四维综合评估草稿，四维分段；", r.missing);
}

/** 床旁：通气参数合理性核查（肺保护逐项）。 */
async function assembleRespiratoryVentCheck(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const checks = [...stepChecks(r, "通气启动与肺保护"),
    ...stepChecks(r, "氧合目标与 PEEP/FiO₂"), ...stepChecks(r, "俯卧位/肌松指征")];
  const vtPerKg = r.vtMl !== null && r.pbw ? Math.round(r.vtMl / r.pbw * 10) / 10 : null;
  return structuredDraft(r.ctx, "通气参数合理性核查草稿",
    `肺保护核查待复核 ${attentionOf(checks).length} 项、未知 ${unknownOf(checks).length} 项`,
    [`逐项：${checkText(checks)}。`,
     `计算：预测体重 ${r.pbw ?? "未知"} 公斤，潮气量 ${r.vtMl ?? "未接入"} 毫升（${vtPerKg ?? "未知"} 毫升每公斤，目标约 6、范围 4 至 8）；`
      + `平台压 ${r.lastVent?.pplat ?? "未接入"}、驱动压 ${r.lastVent?.driving ?? "未接入"} 厘米水柱；`
      + `参数趋势点 ${r.ventSeries.length} 个。`,
     "口径：驱动压 15 与机械功为观察性界值，非调参目标；人机不同步需波形数据，未接入不评估。"],
    attentionOf(checks).map((c) => `核查${c.label}（参数调整由医生决策）`),
    "整理成通气参数合理性核查草稿；", r.missing);
}

/** 床旁：氧合恶化多因素归因（时间线）。 */
async function assembleRespiratoryOxygenation(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const pf = r.detail.series.pfRatio ?? [];
  const first = pf[0]?.value ?? null, last = pf[pf.length - 1]?.value ?? null;
  const interventions = unique(r.detail.interventions
    .filter((i) => i.startHour > r.detail.snapshot.hour - 48)
    .map((i) => INTERVENTION_LABEL[i.type] ?? "其他干预"));
  return structuredDraft(r.ctx, "氧合恶化归因草稿",
    first !== null && last !== null
      ? `氧合指数由 ${Math.round(first)} 变为 ${Math.round(last)}，当前 FiO₂ ${r.input.fio2 === null ? "缺失" : Math.round(r.input.fio2) + "%"}`
      : "氧合序列不足，变化未知",
    [`时间线：${seriesLine("氧合指数", "mmHg", pf, 0)}；${seriesLine("FiO₂", "%", r.detail.series.fio2 ?? [], 0)}；`
      + `${seriesLine("血氧饱和度", "%", r.detail.series.spo2 ?? [], 0)}；`
      + `${seriesLine("呼吸频率", "次每分", r.detail.series.rr ?? [], 0)}。`,
     `血气与循环：${seriesLine("酸碱度", "", labPoints(r.workspace, "ph"), 2)}；`
      + `${seriesLine("二氧化碳分压", "mmHg", labPoints(r.workspace, "paco2"), 0)}；`
      + `平均动脉压 ${r.input.map === null ? "缺失" : Math.round(r.input.map)}，血管活性药${r.input.onVasopressor === null ? "使用未知" : r.input.onVasopressor ? "使用中" : "未使用"}，`
      + `近24h液体平衡 ${r.workspace.fluidTotals.balance24 === null ? "未知" : Math.round(r.workspace.fluidTotals.balance24) + " 毫升"}。`,
     `感染信号：体温 ${r.detail.snapshot.latest.temp ?? "缺失"}，白细胞 ${lastVal(labPoints(r.workspace, "wbc")) ?? "缺失"}，`
      + `降钙素原 ${lastVal(labPoints(r.workspace, "pct")) ?? "缺失"}，痰液${r.airway.sputum ?? "未接入"}；`
      + `近48h新增干预类别：${interventions.join("、") || "无"}。`,
     `俯卧位核查：${proneCheck(r.input.pfRatio, r.input.fio2, r.input.peep).detail}。`,
     "归因口径：肺水肿、感染进展、肺不张、气胸、分泌物堵塞与参数变化须床旁鉴别，时间相关不等于因果；氧合预测模型未使用。"],
    ["核查影像与液体平衡", "核查分泌物与气道通畅", "核查通气参数与俯卧位评估"],
    "整理成氧合恶化多因素归因草稿，按时间线；", r.missing);
}

/** 床旁：脱机失败风险因素综合解读（能不能脱机）。 */
async function assembleRespiratoryWeaning(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const failed = r.sbtFull.filter((c) => c.level === "warn" || c.level === "danger");
  const unk = unknownOf(r.sbtFull);
  return structuredDraft(r.ctx, "脱机就绪度解读草稿",
    `初筛${r.sbt.status}：未满足 ${failed.length} 项（${failed.map((c) => c.label).join("、") || "无"}）、未知 ${unk.length} 项`,
    [`全项核查：${checkText(r.sbtFull)}。`,
     `拔管后风险因素：${checkText(r.extubation)}。`,
     `氧合趋势：${seriesLine("氧合指数", "mmHg", r.detail.series.pfRatio ?? [], 0)}；`
      + `液体平衡 ${r.workspace.fluidTotals.balance24 === null ? "未知" : Math.round(r.workspace.fluidTotals.balance24) + " 毫升"}。`,
     "解读口径：初筛通过不等于可拔管，须床旁自主呼吸试验与咳嗽分泌物评估；机器学习脱机/拔管预测外部验证不足，本系统不给成功率。"],
    [...failed.map((c) => `处理后复筛：${c.label}`),
     ...unk.map((c) => `补核${c.label}`), "核查镇静深度与液体平衡"],
    "整理成脱机就绪度解读草稿；", r.missing);
}

/** 查房前/呼吸治疗师：每日脱机筛查解读。 */
async function assembleRespiratoryDailyScreen(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const checks = stepChecks(r, "每日镇静中断与脱机筛查");
  return structuredDraft(r.ctx, "每日脱机筛查解读草稿",
    `今日筛查${r.sbt.status}，已通气 ${r.input.ventHours === null ? "未知" : Math.round(r.input.ventHours) + " 小时"}`,
    [`筛查逐项：${checkText([...checks, ...r.sbt.checks])}。`,
     `自主呼吸试验步：${checkText(stepChecks(r, "SBT 实施与失败标准"))}。`,
     "口径：每日筛查避免无谓延长通气；筛查未过处理原发病因后次日复筛，不反复同日强试。"],
    [...attentionOf(checks).map((c) => `今日核查${c.label}`),
     "呼吸治疗师床旁确认筛查结果并记录"],
    "整理成每日脱机筛查解读草稿；", r.missing);
}

/** 床旁：镇静与通气协同核查。 */
async function assembleRespiratorySedation(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const checks = [...stepChecks(r, "每日镇静中断与脱机筛查"),
    ...stepChecks(r, "俯卧位/肌松指征")];
  return structuredDraft(r.ctx, "镇静与通气协同核查草稿",
    `镇静中断${r.extras.sedationInterruptionToday === null ? "记录未接入"
      : r.extras.sedationInterruptionToday ? "今日已评估" : "今日未记录"}；`
    + `肌松${r.extras.onNeuromuscularBlockade === null ? "未接入" : r.extras.onNeuromuscularBlockade ? "使用中" : "未使用"}；`
    + `意识 GCS ${r.sbtFullInput.gcs ?? "缺失"}`,
    [`逐项：${checkText(checks)}。`,
     `通气同期：模式${r.workspace.vent.mode}，呼吸频率 ${r.input.rr === null ? "缺失" : Math.round(r.input.rr)}，`
      + `氧合指数 ${r.input.pfRatio === null ? "缺失" : Math.round(r.input.pfRatio)}。`,
     "口径：镇静深度评分未接入不臆测；深镇静/肌松期间脱机筛查不放行，人机不同步需波形未接入不评估。"],
    ["核查镇静目标与中断禁忌", "核查镇痛优先与谵妄评估记录", "肌松使用中核查时限"],
    "整理成镇静与通气协同核查草稿；", r.missing);
}

/** 床旁：拔管后支持方案要点。 */
async function assembleRespiratoryExtubation(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const hits = r.extubation.filter((c) => c.level === "warn").length;
  return structuredDraft(r.ctx, "拔管后支持方案要点草稿",
    `再插管风险因素命中 ${hits} 项（因素计数分层，非预测模型）；`
    + `拔管后支持计划${r.extras.postExtubationSupport ?? "未记录"}`,
    [`风险逐项：${checkText(r.extubation)}。`,
     `拔管评估步：${checkText(stepChecks(r, "拔管评估"))}。`,
     `拔管后支持步：${checkText(stepChecks(r, "拔管后支持"))}。`,
     "口径：高危者拔管后即刻高流量氧疗或无创通气序贯（慢阻肺/心衰优先无创），监测 48 小时；不以无创通气延迟必要再插管。"],
    ["确认拔管后支持方式与设备床旁就绪", "确认再插管条件与人员", "拔管后氧合呼吸频率意识监测安排"],
    "整理成拔管后支持方案要点草稿；", r.missing);
}

/** 床旁：气道分泌物与感染信号汇总。 */
async function assembleRespiratorySecretion(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const cultures = r.workspace.exams.filter((e) => e.category === "培养");
  return structuredDraft(r.ctx, "气道分泌物与感染信号汇总草稿",
    `痰液${r.airway.sputum ?? "未接入"}，吸痰约 ${r.airway.suctionPerDay ?? "未知"} 次每日，`
    + `体温 ${r.detail.snapshot.latest.temp ?? "缺失"}℃`,
    [`气道：${checkText(r.airwayChecksList)}。`,
     `感染信号趋势：${seriesLine("白细胞", "×10⁹/L", labPoints(r.workspace, "wbc"))}；`
      + `${seriesLine("降钙素原", "ng/mL", labPoints(r.workspace, "pct"), 2)}；`
      + `${seriesLine("C反应蛋白", "mg/L", labPoints(r.workspace, "crp"), 0)}。`,
     `培养：${cultures.length ? cultures.map((e) => `${e.title}${e.status}`).join("、") : "培养记录未接入或无"}；`
      + `氧合指数 ${r.input.pfRatio === null ? "缺失" : Math.round(r.input.pfRatio)}。`,
     "口径：分泌物性状与炎症指标只作感染信号汇总，不确诊肺炎；培养回报前不排除感染。"],
    ["核查痰培养送检与回报", "核查吸痰指征与无菌操作", "核查口腔护理与声门下吸引"],
    "整理成气道分泌物与感染信号汇总草稿；",
    demo ? [] : ["气道结构化记录未接入"]);
}

/** 床旁/质控：VAP 风险综合评估。 */
async function assembleRespiratoryVap(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const done = r.vap.filter((c) => c.level === "ok").length;
  return structuredDraft(r.ctx, "VAP 风险综合评估草稿",
    `已通气 ${r.input.ventHours === null ? "未知" : Math.round(r.input.ventHours) + " 小时"}，`
    + `预防五项已记录 ${done} 项、未记录 ${r.vap.filter((c) => c.level === "warn").length} 项、待核实 ${unknownOf(r.vap).length} 项`,
    [`逐项：${checkText(r.vap)}。`, `气道：${checkText(r.airwayChecksList)}。`,
     `分泌物与感染信号：痰液${r.airway.sputum ?? "未接入"}，体温 ${r.detail.snapshot.latest.temp ?? "缺失"}，`
      + `白细胞 ${lastVal(labPoints(r.workspace, "wbc")) ?? "缺失"}。`,
     "口径：缩短通气时长与每日脱机评估是核心；无结构化记录待床旁核实，不冒充完成；不确诊 VAP。"],
    [...attentionOf(r.vap).map((c) => `补做或补记：${c.label}`),
     "核查镇静中断与脱机评估"],
    "整理成 VAP 风险综合评估草稿；", demo ? [] : ["VAP 结构化记录未接入"]);
}

async function assembleRespiratoryTodo(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const all = r.steps.flatMap((s) => s.checks);
  const att = attentionOf(all), unk = unknownOf(all);
  return structuredDraft(r.ctx, "呼吸待办清单草稿",
    `待确认事项 ${att.length} 项、待补核 ${unk.length} 项（由九步流程核查异常自动生成，须人工确认）`,
    [`异常依据：${att.length ? checkText(att) : "无异常核查项"}。`],
    [...att.map((c) => `【待确认】${c.label}：${c.detail}`),
     ...unk.map((c) => `【待补核】${c.label}：${c.detail}`)],
    "整理成呼吸待办清单草稿，逐项待确认；", r.missing);
}

async function assembleRespiratoryAnomaly(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  const items = [
    swingLine("氧合指数", "mmHg", r.detail.series.pfRatio ?? [], 20, 0),
    swingLine("FiO₂", "%", r.detail.series.fio2 ?? [], 25, 0),
    swingLine("血氧饱和度", "%", r.detail.series.spo2 ?? [], 5, 0),
    swingLine("呼吸频率", "次每分", r.detail.series.rr ?? [], 30, 0),
    swingLine("二氧化碳分压", "mmHg", labPoints(r.workspace, "paco2"), 20, 0),
    swingLine("白细胞", "×10⁹/L", labPoints(r.workspace, "wbc"), 40),
  ].filter(Boolean) as string[];
  return structuredDraft(r.ctx, "呼吸异常变化提示草稿",
    items.length ? `检出 ${items.length} 项趋势突变待床旁核查` : "未检出达阈值的趋势突变（序列不足时不等于平稳）",
    [`突变明细：${items.length ? items.join("；") : "无"}。`,
     `${seriesLine("氧合指数", "mmHg", r.detail.series.pfRatio ?? [], 0)}；`
      + `${seriesLine("FiO₂", "%", r.detail.series.fio2 ?? [], 0)}。`,
     "口径：规则阈值提示核查，非预测模型；先核对参数变更、采样时点与气道分泌物。"],
    items.map((x) => `核查：${x}`),
    "整理成呼吸异常变化提示草稿；", r.missing);
}

async function assembleRespiratoryHandover(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const r = await respiratoryContext(req, deps, demo);
  return structuredDraft(r.ctx, "呼吸交班段落草稿",
    `${r.workspace.vent.mode}，已通气 ${r.input.ventHours === null ? "未知" : Math.round(r.input.ventHours) + " 小时"}，`
    + `FiO₂ ${r.input.fio2 === null ? "缺失" : Math.round(r.input.fio2) + "%"}、PEEP ${r.input.peep ?? "未接入"}、`
    + `氧合指数 ${r.input.pfRatio === null ? "缺失" : Math.round(r.input.pfRatio)}，脱机初筛${r.sbt.status}`,
    [`气道：${checkText(r.airwayChecksList)}。`,
     `VAP预防未记录：${attentionOf(r.vap).map((c) => c.label).join("、") || "无"}；`
      + `镇静中断${r.extras.sedationInterruptionToday === null ? "未接入" : r.extras.sedationInterruptionToday ? "今日已评估" : "今日未记录"}。`,
     `再插管风险因素命中 ${r.extubation.filter((c) => c.level === "warn").length} 项。`],
    attentionOf(r.steps.flatMap((s) => s.checks)).map((c) => `交班提醒复核${c.label}`),
    "整理成可并入交班的呼吸段落草稿，简洁；", r.missing);
}

const RESPIRATORY_QUERY_TOPICS: [RegExp, string, (r: RespiratoryCtx) => string][] = [
  [/脱机|拔管|自主呼吸/, "脱机与拔管", (r) =>
    `初筛${r.sbt.status}。全项：${checkText(r.sbtFull)}。风险因素：${checkText(r.extubation)}。`],
  [/氧合|血氧|低氧/, "氧合", (r) =>
    `${seriesLine("氧合指数", "mmHg", r.detail.series.pfRatio ?? [], 0)}；${seriesLine("FiO₂", "%", r.detail.series.fio2 ?? [], 0)}；${proneCheck(r.input.pfRatio, r.input.fio2, r.input.peep).detail}。`],
  [/参数|潮气量|平台压|驱动压|PEEP|肺保护/i, "通气参数", (r) =>
    checkText(stepChecks(r, "通气启动与肺保护")) + "。"],
  [/分泌物|痰|感染|培养/, "分泌物与感染", (r) =>
    `痰液${r.airway.sputum ?? "未接入"}，吸痰约 ${r.airway.suctionPerDay ?? "未知"} 次每日，体温 ${r.detail.snapshot.latest.temp ?? "缺失"}，白细胞 ${lastVal(labPoints(r.workspace, "wbc")) ?? "缺失"}。`],
  [/VAP|肺炎|预防/i, "VAP预防", (r) => checkText(r.vap) + "。"],
  [/镇静|肌松/, "镇静与肌松", (r) =>
    `镇静中断${r.extras.sedationInterruptionToday === null ? "未接入" : r.extras.sedationInterruptionToday ? "今日已评估" : "今日未记录"}，肌松${r.extras.onNeuromuscularBlockade === null ? "未接入" : r.extras.onNeuromuscularBlockade ? "使用中" : "未使用"}，镇静评分未接入。`],
  [/气道|气囊|湿化|吸痰/, "气道管理", (r) => checkText(r.airwayChecksList) + "。"],
];
async function assembleRespiratoryQuery(req: AiFeatureRequest,
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean): Promise<AssembledFacts> {
  const question = (req.question ?? "").trim();
  if (!question) throw new AiFeatureError("须提供查询问题", 400, "bad_request");
  const r = await respiratoryContext(req, deps, demo);
  const supported = "可查：脱机与拔管、氧合、通气参数、分泌物与感染、VAP预防、镇静与肌松、气道管理。只查本模块数据，只查不改。";
  if (isWriteQuestion(question) || /调到|调高|调低|直接拔管|马上拔管|马上脱机|现在脱机/.test(question)) {
    const draft = `该问题属于写操作，已拒绝：模块提问只查不改，不能调参数或下脱机拔管决定。${supported}`;
    return { factsText: draft, templateDraft: draft, citations: ["模块白名单查询（服务端确定性执行）"],
      missing: [], intent: { code: "write_refused", label: "写操作已拒绝（只查不改）", params: {} },
      rows: null, instruction: "", forbiddenStrings: r.ctx.forbiddenStrings, deterministic: true };
  }
  const hit = RESPIRATORY_QUERY_TOPICS.find(([re]) => re.test(question));
  if (!hit) {
    const draft = `未识别该呼吸问题，未执行检索。${supported}`;
    return { factsText: draft, templateDraft: draft, citations: ["模块白名单查询（服务端确定性执行）"],
      missing: [], intent: null, rows: null, instruction: "",
      forbiddenStrings: r.ctx.forbiddenStrings, deterministic: true };
  }
  const facts = structuredDraft(r.ctx, `呼吸提问答复草稿（${hit[1]}）`,
    hit[2](r), [`问题主题：${hit[1]}（白名单匹配，问题原文不喂模型）。`],
    ["答复须人工核对原始记录"], "整理成呼吸提问答复草稿，只答所问主题；", r.missing);
  return { ...facts, intent: { code: "respiratory_query", label: hit[1], params: {} } };
}

/** 质控复盘：全科呼吸巡查（通气患者按氧合/脱机/VAP 风险排序）。 */
async function assembleRespiratoryPatrol(
  deps: Required<Pick<AiFeatureDeps, "adapter">>, demo: boolean,
): Promise<AssembledFacts> {
  const overview = await deps.adapter.getOverview();
  const scored = overview.items.map((item) => {
    const pf = item.snapshot.latest.pfRatio ?? null;
    const fio2 = item.snapshot.latest.fio2 ?? null;
    const spo2 = item.snapshot.latest.spo2 ?? null;
    const vap = demo ? vapChecks(true, demoVapRecorded(item.patient.id)) : [];
    const vapMiss = vap.filter((c) => c.level === "warn").length;
    const score = (pf !== null && pf < 100 ? 6 : pf !== null && pf < 200 ? 4
      : pf !== null && pf < 300 ? 2 : 0)
      + (fio2 !== null && fio2 >= 60 ? 2 : 0)
      + (spo2 !== null && spo2 < 90 ? 4 : 0) + vapMiss;
    return { item, pf, fio2, spo2, vapMiss, score };
  }).sort((a, b) => b.score - a.score);
  const rows: AiFeatureRow[] = scored.map(({ item, pf, fio2, spo2, vapMiss }) => ({
    bed: item.stay.bed, name: item.patient.name,
    detail: `氧合指数 ${pf === null ? "缺失" : Math.round(pf)}、FiO₂ ${fio2 === null ? "缺失" : Math.round(fio2) + "%"}、`
      + `血氧 ${spo2 === null ? "缺失" : Math.round(spo2) + "%"}`
      + `${demo ? `、VAP预防未记录 ${vapMiss} 项` : "、通气参数与VAP记录未接入"}`,
    // 结构化筛选字段：只供前端巡查表筛选，不喂模型、不进草稿
    ...respiratoryPatrolLevel({ pfRatio: pf, fio2, spo2, vapMiss, demo }),
  }));
  const severe = scored.filter((x) => x.pf !== null && x.pf < 200).length;
  const factLines = [
    `结论：全科 ${scored.length} 人呼吸巡查（${demo ? "演示派生" : "真实截面"}），`
      + `氧合指数低于 200 共 ${severe} 人，清单按氧合与预防缺项排序见结果列表。`,
    "依据：排序口径为氧合分级权重最高，其次高浓度氧、低血氧与 VAP 预防未记录项；"
      + "质控关注每日脱机筛查完成、VAP 预防落实与通气时长。",
    "待核查：优先巡查清单前列患者氧合、脱机筛查与预防落实；参数未接入项床旁核实。本项只出巡查清单草稿，不下医嘱。",
  ];
  return {
    factsText: factLines.join("\n"),
    templateDraft: ["【全科呼吸巡查清单草稿】", ...factLines,
      ...rows.slice(0, 20).map((r) => `${r.bed ?? "床位未知"} ${r.name ?? "姓名未知"}：${r.detail}`),
      ...(rows.length > 20
        ? [`草稿仅列前 20 人，共 ${rows.length} 人，完整清单见结果列表。`] : []),
      REVIEW_LINE].join("\n"),
    citations: [demo ? "演示派生聚合" : "真实截面聚合", "巡查清单标识不喂模型"],
    missing: [
      ...(demo ? [] : ["呼吸机参数与VAP结构化记录未接入"]),
      ...(rows.length > ROW_CAP
        ? [`巡查清单共 ${rows.length} 人，仅返回风险排序前 ${ROW_CAP} 人`] : []),
    ],
    intent: null, rows: rows.slice(0, ROW_CAP),
    instruction: "整理成全科呼吸巡查摘要，只用聚合数字，不要列举患者姓名床号；",
    forbiddenStrings: unique(rows.flatMap((r) => [r.name ?? "", r.bed ?? ""])),
  };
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
  let detailFailed = 0;
  for (const item of sameCurrent) {
    const other = await deps.adapter.getPatientDetail(item.patient.id)
      .catch(() => { detailFailed += 1; return null; });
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
  if (detailFailed > 0) {
    missing.push(`${detailFailed} 例同类患者详情读取失败，历史病例数可能少计`);
  }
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
    case "nutrition-comprehensive":
      assembled = await assembleNutritionComprehensive(req, { adapter }, demo); break;
    case "nutrition-plan":
      assembled = await assembleNutritionPlan(req, { adapter }, demo); break;
    case "nutrition-glucose":
      assembled = await assembleNutritionGlucose(req, { adapter }, demo); break;
    case "nutrition-special":
      assembled = await assembleNutritionSpecial(req, { adapter }, demo); break;
    case "nutrition-interruption":
      assembled = await assembleNutritionInterruption(req, { adapter }, demo); break;
    case "nutrition-transition":
      assembled = await assembleNutritionTransition(req, { adapter }, demo); break;
    case "nutrition-rounds":
      assembled = await assembleNutritionRounds(req, { adapter }, demo); break;
    case "nutrition-todo":
      assembled = await assembleNutritionTodo(req, { adapter }, demo); break;
    case "nutrition-query":
      assembled = await assembleNutritionQuery(req, { adapter }, demo); break;
    case "nutrition-patrol":
      assembled = await assembleNutritionPatrol({ adapter }, demo); break;
    case "nutrition-handover":
      assembled = await assembleNutritionHandover(req, { adapter }, demo); break;
    case "nutrition-anomaly":
      assembled = await assembleNutritionAnomaly(req, { adapter }, demo); break;
    case "respiratory-comprehensive":
      assembled = await assembleRespiratoryComprehensive(req, { adapter }, demo); break;
    case "respiratory-vent-check":
      assembled = await assembleRespiratoryVentCheck(req, { adapter }, demo); break;
    case "respiratory-extubation":
      assembled = await assembleRespiratoryExtubation(req, { adapter }, demo); break;
    case "respiratory-daily-screen":
      assembled = await assembleRespiratoryDailyScreen(req, { adapter }, demo); break;
    case "respiratory-sedation":
      assembled = await assembleRespiratorySedation(req, { adapter }, demo); break;
    case "respiratory-secretion":
      assembled = await assembleRespiratorySecretion(req, { adapter }, demo); break;
    case "respiratory-todo":
      assembled = await assembleRespiratoryTodo(req, { adapter }, demo); break;
    case "respiratory-query":
      assembled = await assembleRespiratoryQuery(req, { adapter }, demo); break;
    case "respiratory-patrol":
      assembled = await assembleRespiratoryPatrol({ adapter }, demo); break;
    case "respiratory-handover":
      assembled = await assembleRespiratoryHandover(req, { adapter }, demo); break;
    case "respiratory-anomaly":
      assembled = await assembleRespiratoryAnomaly(req, { adapter }, demo); break;
    case "similar-cases":
      assembled = await assembleSimilarCases(req, { adapter }, demo);
      break;
    default:
      throw new AiFeatureError("功能不合法", 400, "bad_request");
  }

  // 事实自由文本（诊断/依据等）喂模型前正则清洗电话/身份证/住院号
  // 样式，并剔除已知标识原文；校验基准与喂模型文本保持同一份
  let scrubbedFacts = scrubSensitiveText(
    humanizeGeneratedText(assembled.factsText));
  for (const forbidden of assembled.forbiddenStrings) {
    if (forbidden && forbidden.trim().length >= 2) {
      scrubbedFacts = scrubbedFacts.split(forbidden).join("[已脱敏]");
    }
  }
  assembled = {
    ...assembled,
    factsText: scrubbedFacts,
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
        resolution?.state === "unconfigured"
          ? `AI 未开通：${resolution.detail}；真实模式不生成模板冒充 AI 结果`
          : "AI 未开通（大模型未启用；旧 Agent 仅支持问答路径），真实模式不生成模板冒充 AI 结果",
        503, "ai_unconfigured");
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
    return templateResult(
      resolution?.state === "unconfigured"
        ? `AI 未开通：${resolution.detail}，演示模式使用模板生成`
        : "AI 未开通，演示模式使用模板生成（非真实模型）");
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
