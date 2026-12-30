/**
 * ICU-05 质控适配层：正式统计只消费 icu-quality-dashboard 规则源接口。
 *
 * 严格口径（已定临床决策，docs/CLINICAL_RULES_UNIFICATION.md）：
 * pending_review 不进正式分母、单独统计、不混入完成率。
 * - 候选/Bundle 判定认规则源，本文件不做临床判定；只按
 *   lib/icu05-denominator.ts 单一模块做口径区隔算术。
 * - 新透传契约（quality 线新增，人工排除后严格口径）：strictDenominator、
 *   formalCompleted、formalIncomplete、pendingReview、notEvaluable、
 *   dataMissing、rawDenominator、denominatorComplete、ruleVersion。
 *   denominatorComplete=true 且分项齐全自洽时直接展示严格完成率，
 *   不对上游二次计算临床判定；分项不全/不一致时抑制并说明。
 * - 旧响应无透传字段时回退旧区隔逻辑：依据 candidate_mode 与分项计数
 *   区隔严格分母/完成数，分项不足抑制完成率，禁止冒充。
 * - Java 移植版分叉（K-02）见差异表，患者级展示带规则版本不混算。
 * - quality API 未见鉴权（K-09）：只允许服务端转发（本文件仅在
 *   Server Component / Route Handler 中调用），浏览器不直连；
 *   base URL 与可选令牌走环境变量 QUALITY_API_BASE_URL / QUALITY_API_TOKEN，
 *   永不回显地址与令牌。
 * - 演示模式：buildDemoQuality 由种子患者确定性派生，明确标
 *   「演示数据，非正式统计」，与正式区隔；演示分母按任务口径
 *   （pending_review 不进分母）演示目标口径，并注明与现行代码差异。
 * - 真实模式未配置 QUALITY_API_BASE_URL：明确未接通，不回退演示数据。
 */

import {
  reconcileIcu05Aggregate, summarizeIcu05Cases,
} from "./icu05-denominator";
import { clinicalApiKind, timeoutEnvMs } from "./datasource";
import { cleanGroupLabel, isDirtyDeptCode } from "./dept-code";
import { buildBundleReview, type BundleReview } from "./bundle-review";

export interface QualityPatientRow {
  patientId: string | null;
  bed: string | null;
  name: string | null;
  medicalGroup: string | null;
  /** candidate 状态：confirmed / pending_review / not_candidate / 未知 */
  candidateStatus: string;
  /** Bundle 完成情况（规则源/演示派生原文，不重算分母） */
  bundleSummary: string;
  completedItems: number | null;
  totalItems: number | null;
  issue: string | null;
}

export interface QualityBundleItem {
  label: string;
  /** 完成数/适用数（规则源返回；演示为派生计数） */
  completed: number | null;
  applicable: number | null;
  note: string | null;
}

export interface QualityTrendPoint {
  label: string;
  /** 完成率（%）；K-01 未决时正式趋势同样抑制为 null */
  rate: number | null;
  denominator: number | null;
  completed: number | null;
}

export interface QualityGroupRow {
  group: string;
  denominator: number | null;
  completed: number | null;
  pendingReview: number | null;
  note: string | null;
  /** 分组完成率（适配层按严格口径算；抑制/分母0为 null，前端禁止重算） */
  rate?: number | null;
  rateSuppressed?: boolean;
}

export interface QualitySummary {
  source: "quality-dashboard" | "sepsis-java" | "demo";
  /** 规则版本（可追溯）；未知为 null 显示未知 */
  ruleVersion: string | null;
  periodLabel: string;
  /** 正式分母（规则源返回；演示为 DEMO 分母） */
  denominator: number | null;
  completed: number | null;
  incomplete: number | null;
  /** 待复核 pending_review（单独统计，不进正式分母） */
  pendingReview: number | null;
  /** 不可评估数（undetermined 等，单独统计） */
  notEvaluable: number | null;
  /** 数据缺失数（单独统计，不判阴性） */
  missingData: number | null;
  /** 已确认纳入但完成状态未知数 */
  unknownCompletion: number | null;
  /** 规则源原始分母（active 模式含 pending_review，与严格分母区隔展示） */
  sourceDenominator: number | null;
  sourceCompleted: number | null;
  /** 规则源候选模式 active/shadow，未返回为 null */
  candidateMode: string | null;
  /** 规则源原始分母（新透传 rawDenominator，人工排除后严格口径的原始基数）；未返回 null */
  rawDenominator: number | null;
  /**
   * 新透传分项是否齐全（denominatorComplete）：true=可展示严格完成率；
   * false=分项不全抑制；null=规则源未返回该字段（走旧区隔逻辑）。
   */
  denominatorComplete: boolean | null;
  /** 严格口径区隔依据 */
  denominatorBasis: string;
  /** 不纳入（not_candidate / 排除） */
  excluded: number | null;
  /**
   * 完成率（%）= 正式完成 / 严格分母。无法区隔或分母为 0 时 null；
   * 演示模式为 DEMO 完成率并明确标注非正式。
   */
  rate: number | null;
  rateSuppressed: boolean;
  rateNote: string;
  /**
   * 完成率状态（明确区分，不把不可评估显 0%）：
   * ok=严格分项齐全可展示；not_evaluable_zero_denominator=分母 0 不可评估；
   * incomplete_breakdown=分项不全/无 ruleVersion 抑制；
   * legacy_unverified=旧响应无 formal_* 严格分项，口径未证实；
   * data_quality_violation=脏 dept_code/零分母违规行等源表缺陷抑制；
   * demo=演示派生。
   */
  rateStatus: "ok" | "not_evaluable_zero_denominator" | "incomplete_breakdown"
    | "legacy_unverified" | "data_quality_violation" | "demo";
  /** 源表质量缺陷（脏 dept_code、零分母写 0% 等），与缺失字段区分 */
  dataQualityIssues: string[];
  patients: QualityPatientRow[];
  bundleItems: QualityBundleItem[];
  trend: QualityTrendPoint[];
  groups: QualityGroupRow[];
  issues: string[];
  /** 字段级缺失说明（规则源未返回的字段明说，不推算） */
  missingFields: string[];
  /**
   * Bundle 时效复盘（每项耗时/卡点/月度分布，规则聚合）；
   * 真实模式规则源未返回分项完成时间为 null，界面明示未接入。
   */
  bundleReview?: BundleReview | null;
}

export const K01_CONFLICT_NOTICE =
  "待人工审核不进分母；完成状态未知进分母、不计完成、单列；分项不全不展示完成率。";

export function qualityConfigured(): boolean {
  // 单服务定版：ICU-05 由 Java 后端内算（/api/v1/quality/icu05-summary），
  // 不再依赖 quality Python；QUALITY_API_BASE_URL 仅旧部署兼容可选。
  // 仅 sepsis-java 后端有 Java 内算接口；clinical/patient-card 后端
  // 无此接口，不能因配了临床地址就声称质控已配置。
  if (process.env.QUALITY_API_BASE_URL?.trim()) return true;
  try {
    return clinicalApiKind() === "sepsis-java"
      && Boolean(process.env.CLINICAL_API_BASE_URL?.trim());
  } catch {
    return false; // CLINICAL_API_KIND 非法：状态接口不抛错，自检另行报错
  }
}

export class QualityUnavailableError extends Error {
  httpStatus: number;
  constructor(message: string, httpStatus = 503) {
    super(message);
    this.name = "QualityUnavailableError";
    this.httpStatus = httpStatus;
  }
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Json : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

const SKIP_DEEP_KEYS = new Set([
  "patients", "cases", "groups", "medicalGroups", "byGroup", "trend",
  "bundleItems", "windows", "rows", "items", "details",
]);
/**
 * 按候选键名查找数值：只查根与一层嵌套汇总对象，禁止深搜患者/
 * 分组/趋势子对象（防把子行 denominator 冒充汇总分母）。
 */
function pickNum(root: unknown, keys: string[], depth = 0): number | null {
  const record = asRecord(root);
  if (!record || depth > 1) return null;
  for (const key of keys) {
    const value = num(record[key]);
    if (value !== null) return value;
  }
  if (depth === 1) return null;
  for (const [key, value] of Object.entries(record)) {
    if (SKIP_DEEP_KEYS.has(key) || Array.isArray(value)) continue;
    const found = pickNum(value, keys, depth + 1);
    if (found !== null) return found;
  }
  return null;
}
/** 计数校验：非负整数才认，否则 null（抑制/未知，不展示非法计数） */
function count(value: unknown): number | null {
  const v = num(value);
  return v !== null && Number.isInteger(v) && v >= 0 ? v : null;
}

function pickStr(root: unknown, keys: string[], depth = 0): string | null {
  const record = asRecord(root);
  if (!record || depth > 1) return null;
  for (const key of keys) {
    const value = str(record[key]);
    if (value) return value;
  }
  if (depth === 1) return null;
  for (const [key, value] of Object.entries(record)) {
    if (SKIP_DEEP_KEYS.has(key) || Array.isArray(value)) continue;
    const found = pickStr(value, keys, depth + 1);
    if (found) return found;
  }
  return null;
}

function pickBool(root: unknown, keys: string[], depth = 0): boolean | null {
  const record = asRecord(root);
  if (!record || depth > 1) return null;
  for (const key of keys) {
    if (typeof record[key] === "boolean") return record[key] as boolean;
  }
  if (depth === 1) return null;
  for (const [key, value] of Object.entries(record)) {
    if (SKIP_DEEP_KEYS.has(key) || Array.isArray(value)) continue;
    const found = pickBool(value, keys, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

function pickArray(root: unknown, keys: string[]): Json[] {
  const record = asRecord(root);
  if (!record) return [];
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value.map(asRecord).filter((x): x is Json => x !== null);
    }
  }
  return [];
}

/**
 * 映射规则源 ICU-05 汇总（纯函数，契约测试以 mock HTTP 响应验证）。
 * 判定认规则源；严格分母区隔走 lib/icu05-denominator.ts：
 * - candidate_mode=active：规则源分母含 pending_review、分子为分母子集，
 *   严格分母优先取 high_probability+probable 分项，否则分母−pending；
 *   正式完成数需 pending 中已完成分项（明细全量时由明细 finish 计数），
 *   缺分项则抑制完成率。
 * - candidate_mode=shadow：规则源正式分母为确认口径，不含 pending。
 * - 模式未返回且无 confirmed 分项：无法区隔，抑制并说明缺字段。
 * 兼容真实接口形状（indicators/list 行数组、detail patients、trend
 * months/values）与旧契约 fixture 形状。
 */
export function mapQualitySummary(args: {
  indicators: unknown;
  detail: unknown;
  trend: unknown;
}): QualitySummary {
  const missingFields: string[] = [];
  const detailRoot = asRecord(args.detail) ?? {};
  const indicatorsRoot = asRecord(args.indicators);
  const indicatorRows = Array.isArray(args.indicators)
    ? args.indicators.map(asRecord).filter((x): x is Json => x !== null)
    : pickArray(args.indicators, ["rows", "indicators", "items", "data", "list"]);
  const codeOf = (row: Json) =>
    String(row.code ?? row.indicatorCode ?? row.id ?? "").toUpperCase();
  // 正式指标为 ICU-05-1h/3h/6h 分时窗，汇总以 1h 为主口径展示并标注；
  // 旧 fixture 的 ICU-05 单行同样接受。
  const icu05Row = indicatorRows.find((row) => codeOf(row) === "ICU-05-1H")
    ?? indicatorRows.find((row) => codeOf(row).startsWith("ICU-05"))
    ?? null;
  const diag = (keys: string[]) =>
    pickNum(detailRoot, keys) ?? (icu05Row ? pickNum(icu05Row, keys) : null)
    ?? (indicatorsRoot ? pickNum(indicatorsRoot, keys) : null);
  const diagBool = (keys: string[]) =>
    pickBool(detailRoot, keys) ?? (icu05Row ? pickBool(icu05Row, keys) : null)
    ?? (indicatorsRoot ? pickBool(indicatorsRoot, keys) : null);

  // 新透传契约（人工排除后严格口径）：任一标志字段出现即按新契约处理，
  // 不与旧区隔混算；分项不全/不一致抑制完成率。
  const denominatorComplete = diagBool(["denominatorComplete", "denominator_complete"]);
  const strictDenominator = diag(["strictDenominator", "strict_denominator"]);
  const formalCompleted = diag(["formalCompleted", "formal_completed"]);
  const formalIncomplete = diag(["formalIncomplete", "formal_incomplete"]);
  const rawDenominator = diag(["rawDenominator", "raw_denominator", "raw_den"]);
  const unknownCompletionRaw = diag(["unknownCompletion", "unknown_completion"]);
  const hasPassthrough = denominatorComplete !== null
    || strictDenominator !== null || formalCompleted !== null;

  const sourceDenominator = rawDenominator
    ?? diag(["denominator", "formalDenominator", "denom", "den", "totalCases", "caseCount"]);
  const sourceCompleted = diag(["numerator", "completed", "completedCount", "metCount", "passCount", "num"]);
  const pendingReview = diag(["pendingReview", "pending_review", "pendingReviewCount", "pending_review_count", "shadowPendingReview"]);
  const excluded = diag(["excluded", "excludedCount", "notCandidate", "not_candidate", "not_candidate_count", "exclusions"]);
  const incompleteRaw = diag(["incomplete", "incompleteCount", "uncompleted", "notCompleted"]);
  const notEvaluable = diag(["notEvaluable", "not_evaluable", "undetermined", "undeterminedCount"]);
  const missingData = diag(["missingData", "missing_data", "missingCount", "dataMissing"]);
  const highProbability = diag(["high_probability_count", "highProbabilityCount"]);
  const probable = diag(["probable_count", "probableCount"]);
  // high_probability/probable/pending 计数为人工排除前口径（审计核实），
  // 正式分母为排除后口径；仅当排除分母为 0 时分项相减才精确，
  // 否则不得用排除前分项冒充严格分母。
  const excludedDen = diag(["excluded_den", "excludedDenominator", "excludedDen"]);
  const confirmed = diag(["confirmed", "confirmedCount"])
    ?? (excludedDen === 0 && highProbability !== null && probable !== null
      ? highProbability + probable : null);
  const candidateMode = pickStr(detailRoot, ["candidate_mode", "candidateMode", "candidateEngineMode"])
    ?? (icu05Row ? pickStr(icu05Row, ["candidate_mode", "candidateMode"]) : null)
    ?? (indicatorsRoot ? pickStr(indicatorsRoot, ["candidate_mode", "candidateMode"]) : null);
  const ruleVersion = pickStr(detailRoot, [
    "ruleVersion", "rule_version", "candidateRuleVersion", "version",
  ]) ?? (icu05Row ? pickStr(icu05Row, ["ruleVersion", "version"]) : null);
  const periodLabel = pickStr(detailRoot, ["period", "periodLabel", "month", "range"])
    ?? (icu05Row ? pickStr(icu05Row, ["period"]) : null)
    ?? "统计周期未返回";

  // 源表质量缺陷检测（M3 审计实测）：脏 dept_code 汇总行、零分母写 0%
  // 违规行、data_available=false 仍带数值。命中即抑制完成率并明示，
  // 不把不可评估显 0%、脏科室行不计入正式统计。
  const dataQualityIssues: string[] = [];
  const rowDeptCode = icu05Row
    ? str(icu05Row.dept_code) ?? str(icu05Row.deptCode) : null;
  const dirtyDept = isDirtyDeptCode(rowDeptCode);
  if (dirtyDept) {
    dataQualityIssues.push(
      "dept_code 为占位/脏科室串（汇总行科室归属不可信），该行不计入正式统计，抑制完成率",
    );
  }
  const rowDenominator = icu05Row ? num(icu05Row.denominator) : null;
  const rowValue = icu05Row ? num(icu05Row.value) : null;
  const rowDataAvailable = icu05Row
    ? (typeof icu05Row.data_available === "boolean"
      ? icu05Row.data_available
      : typeof icu05Row.dataAvailable === "boolean"
        ? icu05Row.dataAvailable : null)
    : null;
  const zeroDenominatorViolation = rowDenominator === 0
    && rowValue !== null && rowDataAvailable === true;
  if (zeroDenominatorViolation) {
    dataQualityIssues.push(
      "源表违规行：denominator=0 且 value 已写数值、data_available=true，"
      + "不可评估被写成完成率，已抑制不显 0%",
    );
  }
  if (rowDataAvailable === false && rowValue !== null) {
    dataQualityIssues.push(
      "源表 data_available=false 仍带完成率数值，已抑制",
    );
  }
  const hasFormalBreakdown = hasPassthrough
    || diag(["formal_included_count", "formalIncludedCount"]) !== null;
  if (!hasFormalBreakdown) {
    dataQualityIssues.push(
      "规则源未返回 formal_* 严格分项，无法证实分母已排除 pending_review",
    );
  }

  const patientRows = pickArray(detailRoot, [
    "patients", "cases", "details", "items", "rows",
  ]);
  const patients: QualityPatientRow[] = patientRows.map((row) => {
    const v3 = asRecord(row.v3) ?? {};
    const finish = row.finish ?? v3.finish;
    return {
      patientId: str(row.patientId) ?? str(row.patient_id) ?? str(row.id) ?? str(row.mrn),
      bed: str(row.bed) ?? str(row.bedNo) ?? str(row.bed_no),
      name: str(row.name) ?? str(row.patientName),
      medicalGroup: str(row.medicalGroup) ?? str(row.group),
      candidateStatus: str(row.candidateStatus) ?? str(row.candidate_status)
        ?? str(asRecord(row.candidate_info)?.candidate_status)
        ?? str(v3.candidate_status) ?? str(row.status) ?? "未知",
      bundleSummary: str(row.bundleSummary) ?? str(row.summary)
        ?? str(row.bundleStatus)
        ?? (finish === true ? "Bundle 已完成（规则源 finish）"
          : finish === false ? "Bundle 未完成（规则源 finish）"
            : "规则源未返回 Bundle 明细"),
      completedItems: count(row.completedItems) ?? count(row.metCount)
        ?? count(v3.completedItems),
      totalItems: count(row.totalItems) ?? count(row.itemCount)
        ?? count(v3.totalItems),
      issue: str(row.issue) ?? str(row.problem) ?? str(row.reason),
    };
  });
  if (!patients.length) missingFields.push("患者明细（规则源未返回）");

  // 明细队列为候选∪旧休克确认、含人工排除者，与正式分母不一致（审计核实），
  // 不得用明细 finish 计数推算 pending 已完成分项。
  const pendingCompleted = null;

  const mode = candidateMode?.toLowerCase();
  const reconciled = reconcileIcu05Aggregate({
    sourceDenominator,
    completed: sourceCompleted,
    incomplete: mode === "shadow" ? incompleteRaw : null,
    pendingReview,
    notEvaluable,
    missingData,
    excluded,
    confirmed,
    denominatorIncludesPending: mode === "active" && excludedDen === 0 ? true
      : mode === "shadow" ? false : null,
    completedIncludesPending: mode === "active" ? true
      : mode === "shadow" ? false : null,
    pendingCompleted,
    unknownCompletion: unknownCompletionRaw,
  });
  // 新透传严格口径解析：只展示上游分项，不二次计算临床判定；
  // 仅做自洽性校验（完成+未完成+完成状态未知=严格分母），不一致抑制比率。
  interface StrictResult {
    denominator: number | null; completed: number | null;
    incomplete: number | null; pendingReview: number | null;
    notEvaluable: number | null; missingData: number | null;
    unknownCompletion: number | null;
    rate: number | null; rateSuppressed: boolean; rateNote: string;
    basis: string;
  }
  let strict: StrictResult | null = null;
  if (hasPassthrough) {
    const counts: [string, number | null][] = [
      ["strictDenominator", strictDenominator],
      ["formalCompleted", formalCompleted],
      ["formalIncomplete", formalIncomplete],
      ["unknownCompletion", unknownCompletionRaw],
      ["pendingReview", pendingReview],
      ["notEvaluable", notEvaluable],
      ["dataMissing", missingData],
      ["rawDenominator", rawDenominator],
    ];
    const invalid = counts.filter(([, v]) =>
      v !== null && (!Number.isInteger(v) || v < 0)).map(([k]) => k);
    const absent = counts.filter(([, v]) => v === null).map(([k]) => k);
    const basis = "规则源新透传严格口径（人工排除后）：待复核单独统计不进分母；完成状态未知进分母、不计完成、单列";
    if (denominatorComplete !== true) {
      missingFields.push(
        "严格口径分项不全（denominatorComplete 未为 true"
        + (absent.length ? `，缺 ${absent.join("/")}` : "") + "），抑制完成率",
      );
      strict = {
        denominator: null, completed: null, incomplete: null,
        pendingReview, notEvaluable, missingData,
        unknownCompletion: count(unknownCompletionRaw),
        rate: null, rateSuppressed: true,
        rateNote: "完成率暂不展示：规则源严格口径分项不全（denominatorComplete≠true）",
        basis,
      };
    } else if (absent.length || invalid.length) {
      missingFields.push(
        `透传分项与 denominatorComplete=true 不一致（缺 ${absent.join("/") || "无"}`
        + `${invalid.length ? `；非法计数 ${invalid.join("/")}` : ""}），抑制完成率`,
      );
      strict = {
        denominator: null, completed: null, incomplete: null,
        pendingReview, notEvaluable, missingData,
        unknownCompletion: count(unknownCompletionRaw),
        rate: null, rateSuppressed: true,
        rateNote: "完成率暂不展示：透传分项缺失/非法，与 denominatorComplete 不一致",
        basis,
      };
    } else if (formalCompleted! + formalIncomplete!
      + (count(unknownCompletionRaw) ?? 0) !== strictDenominator) {
      missingFields.push(
        "分项计数不一致：正式完成＋正式未完成＋完成状态未知不等于正式分母，抑制完成率",
      );
      strict = {
        denominator: strictDenominator, completed: formalCompleted,
        incomplete: formalIncomplete, pendingReview, notEvaluable, missingData,
        unknownCompletion: count(unknownCompletionRaw),
        rate: null, rateSuppressed: true,
        rateNote: "完成率暂不展示：透传分项计数不一致，待规则源核对",
        basis,
      };
    } else if (strictDenominator === 0) {
      strict = {
        denominator: 0, completed: formalCompleted,
        incomplete: formalIncomplete, pendingReview, notEvaluable, missingData,
        unknownCompletion: count(unknownCompletionRaw),
        rate: null, rateSuppressed: false,
        rateNote: "正式分母为 0，完成率不可评估（不等于质量达标）",
        basis,
      };
    } else {
      strict = {
        denominator: strictDenominator, completed: formalCompleted,
        incomplete: formalIncomplete, pendingReview, notEvaluable, missingData,
        unknownCompletion: count(unknownCompletionRaw),
        rate: Math.round((formalCompleted! / strictDenominator!) * 1000) / 10,
        rateSuppressed: false,
        rateNote: "严格口径：待复核不进正式分母、单独统计；完成状态未知进分母、不计完成、单列（规则源透传分项）",
        basis,
      };
    }
  } else {
    missingFields.push(...reconciled.missingFields);
    if (mode === "active" && excludedDen !== 0 && confirmed === null) {
      missingFields.push(
        "人工排除后分项计数（pending/high/probable 为排除前计数，"
        + "正式分母为排除后口径，无排除后分项无法精确区隔严格分母）",
      );
    }
    if (notEvaluable === null) {
      missingFields.push("不可评估数（规则源未单独返回 undetermined 分项）");
    }
    if (missingData === null) {
      missingFields.push("数据缺失数（规则源未单独返回）");
    }
  }
  if (!ruleVersion) missingFields.push("规则版本（规则源未返回，版本不可追溯）");

  const bundleRows = pickArray(detailRoot, ["bundleItems", "bundle", "items_detail", "measures"]);
  const bundleItems: QualityBundleItem[] = bundleRows
    .filter((row) => str(row.label) ?? str(row.name) ?? str(row.code))
    .map((row) => ({
      label: str(row.label) ?? str(row.name) ?? str(row.code) ?? "未命名指标",
      completed: count(row.completed) ?? count(row.numerator) ?? count(row.metCount),
      applicable: count(row.applicable) ?? count(row.denominator) ?? count(row.total),
      note: str(row.note),
    }));
  if (!bundleItems.length) missingFields.push("Bundle 分项指标（规则源未返回）");

  const trendRoot = asRecord(args.trend);
  const trendRows = Array.isArray(args.trend)
    ? args.trend.map(asRecord).filter((x): x is Json => x !== null)
    : pickArray(args.trend, ["trend", "points", "items", "data"]);
  let trend: QualityTrendPoint[] = trendRows.map((row) => ({
    label: str(row.label) ?? str(row.period) ?? str(row.month) ?? str(row.date) ?? "未知周期",
    // 规则源趋势比率含 pending 口径，严格口径下抑制比率，只展示计数
    rate: null,
    denominator: count(row.denominator) ?? count(row.denom),
    completed: count(row.completed) ?? count(row.numerator),
  }));
  if (!trend.length && trendRoot
    && Array.isArray(trendRoot.months) && Array.isArray(trendRoot.values)) {
    // 真实 trend 接口只返回 months/values 比率，无分项计数，无法区隔
    trend = trendRoot.months.map((month) => ({
      label: String(month), rate: null, denominator: null, completed: null,
    }));
    missingFields.push("趋势分项计数（trend 接口只返回比率，无分子/分母，严格口径下不展示比率）");
  }
  if (!trend.length) missingFields.push("时间趋势（规则源未返回）");

  const groupRows = pickArray(detailRoot, ["groups", "medicalGroups", "byGroup"]);
  const groups: QualityGroupRow[] = groupRows.map((row) => {
    const gPending = count(row.pendingReview) ?? count(row.pending_review);
    const gDen = count(row.denominator) ?? count(row.denom);
    const gConfirmed = count(row.confirmed) ?? count(row.confirmedCount);
    const groupLabel = cleanGroupLabel(row.group)
      ?? cleanGroupLabel(row.medicalGroup) ?? cleanGroupLabel(row.name);
    const gRec = reconcileIcu05Aggregate({
      sourceDenominator: gDen,
      completed: count(row.completed) ?? count(row.numerator),
      pendingReview: gPending,
      confirmed: gConfirmed,
      // 与汇总同条件：active 且无人工排除才可区隔；完成数口径未知时抑制
      denominatorIncludesPending: mode === "active" && excludedDen === 0 ? true
        : mode === "shadow" ? false : null,
      completedIncludesPending: mode === "active" ? true
        : mode === "shadow" ? false : null,
      pendingCompleted: count(row.pendingCompleted)
        ?? count(row.pending_completed),
    });
    return {
      group: groupLabel ?? "医疗组未知",
      denominator: gRec.denominator,
      completed: gRec.completed,
      pendingReview: gPending,
      rate: groupLabel ? gRec.rate : null,
      rateSuppressed: !groupLabel || gRec.rateSuppressed,
      note: str(row.note)
        ?? (groupLabel ? gRec.basis
          : "医疗组未知/脏值聚合，不展示分组完成率"),
    };
  });
  if (!groups.length) missingFields.push("医疗组对比（规则源未返回）");

  const issues = patients
    .filter((p) => p.issue)
    .map((p) => `${p.bed ?? "床位未知"} ${p.name ?? "姓名未知"}：${p.issue}`);

  // 完成率状态汇总：源表缺陷/无 ruleVersion 优先抑制，其次分项不全，
  // 旧响应无 formal_* 标口径未证实（shadow 旧口径率保留但明示）。
  let rate = strict ? strict.rate : reconciled.rate;
  let rateSuppressed = strict ? strict.rateSuppressed : reconciled.rateSuppressed;
  let rateNote = strict ? strict.rateNote : reconciled.rateNote;
  let denominator = strict ? strict.denominator : reconciled.denominator;
  let completed = strict ? strict.completed : reconciled.completed;
  let incomplete = strict ? strict.incomplete : reconciled.incomplete;
  let rateStatus: QualitySummary["rateStatus"];
  const denominatorZero = denominator === 0
    || (strict !== null && strict.denominator === 0);
  if (dirtyDept || rowDataAvailable === false) {
    rate = null; rateSuppressed = true;
    denominator = null; completed = null; incomplete = null;
    rateStatus = "data_quality_violation";
    rateNote = "完成率暂不展示：源表科室归属/数据可用标记异常（见数据质量问题）";
  } else if (zeroDenominatorViolation || denominatorZero) {
    rate = null;
    rateStatus = "not_evaluable_zero_denominator";
    rateNote = "正式分母为 0，完成率不可评估（不等于质量达标，不显 0%）";
  } else if (hasPassthrough && !ruleVersion) {
    // 严格分项齐全但无规则版本：完成率不可追溯，抑制（M3）
    rate = null; rateSuppressed = true;
    rateStatus = "incomplete_breakdown";
    rateNote = "完成率暂不展示：规则源未返回 ruleVersion，完成率不可追溯";
  } else if (rateSuppressed || rate === null) {
    rateStatus = "incomplete_breakdown";
  } else if (!hasFormalBreakdown) {
    rateStatus = "legacy_unverified";
    rateNote += "（旧响应无 formal_* 严格分项，口径未证实）";
  } else {
    rateStatus = "ok";
  }

  return {
    source: "quality-dashboard",
    ruleVersion,
    periodLabel,
    denominator,
    completed,
    incomplete,
    pendingReview: strict ? strict.pendingReview : reconciled.pendingReview,
    notEvaluable: strict ? strict.notEvaluable : reconciled.notEvaluable,
    missingData: strict ? strict.missingData : reconciled.missingData,
    unknownCompletion: strict ? strict.unknownCompletion : reconciled.unknownCompletion,
    sourceDenominator,
    sourceCompleted: strict ? strict.completed : sourceCompleted,
    candidateMode,
    rawDenominator,
    denominatorComplete,
    denominatorBasis: strict ? strict.basis : reconciled.basis,
    excluded: reconciled.excluded,
    rate,
    rateSuppressed,
    rateNote,
    rateStatus,
    dataQualityIssues,
    patients,
    bundleItems,
    trend,
    groups,
    issues,
    missingFields: [...new Set(missingFields)],
    // 规则源不返回分项完成时间，时效复盘未接入，不编造耗时
    bundleReview: null,
  };
}


export interface QualityAdapterOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 统计周期 YYYY-MM；默认当前月（QUALITY_PERIOD 可覆盖） */
  period?: string;
  /** ICU 单元，默认 all（QUALITY_ICU_UNIT 可覆盖） */
  icuUnit?: string;
  /** 主口径时窗指标，默认 ICU-05-1h */
  indicatorCode?: string;
}

/**
 * 服务端转发客户端：只在服务端调用（Route Handler / Server Component）。
 * 接口路径依据实际读 quality main.py 核对（必填参数不可省）：
 * GET /api/indicators/list?period=YYYY-MM、
 * GET /api/indicators/{code}/detail?period&part=denominator、
 * GET /api/indicators/{code}/trend?year。未真实联调，字段映射容忍命名差异，
 * 缺字段明说；任一请求失败明确抛错，不回退演示数据。
 */
export class QualityAdapter {
  private fetchImpl: typeof fetch;
  private timeoutMs: number;
  constructor(private options: QualityAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs
      ?? timeoutEnvMs("QUALITY_API_TIMEOUT_MS");
  }

  private async request(path: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(
        `${this.options.baseUrl.replace(/\/+$/, "")}${path}`,
        {
          headers: {
            Accept: "application/json",
            ...(this.options.token
              ? { Authorization: `Bearer ${this.options.token}` } : {}),
          },
          redirect: "error",
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        throw new QualityUnavailableError(
          `质控规则源接口返回 ${response.status}，不回退演示数据`,
          response.status === 401 || response.status === 403 ? 502 : 503,
        );
      }
      if (typeof response.text === "function") {
        const text = await response.text();
        if (text.length > 16_000_000) {
          throw new QualityUnavailableError("质控规则源响应过大，已拒绝");
        }
        return JSON.parse(text) as unknown;
      }
      return await response.json() as unknown;
    } catch (error) {
      if (error instanceof QualityUnavailableError) throw error;
      const timedOut = error instanceof Error && error.name === "AbortError";
      throw new QualityUnavailableError(
        timedOut
          ? `质控规则源请求超时（${this.timeoutMs}ms），不回退演示数据`
          : "质控规则源连接失败，不回退演示数据",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async getIcu05Summary(): Promise<QualitySummary> {
    const now = new Date();
    const period = this.options.period
      ?? process.env.QUALITY_PERIOD?.trim()
      ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new QualityUnavailableError("QUALITY_PERIOD 须为 YYYY-MM 格式（月份 01–12）");
    }
    const icuUnit = this.options.icuUnit
      ?? process.env.QUALITY_ICU_UNIT?.trim() ?? "all";
    const code = this.options.indicatorCode ?? "ICU-05-1h";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(icuUnit)
      || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) {
      throw new QualityUnavailableError("质控单元/指标编码格式非法");
    }
    const year = period.slice(0, 4);
    const q = (params: Record<string, string>) =>
      `?${new URLSearchParams(params).toString()}`;
    const [indicators, detail, trend] = await Promise.all([
      this.request(`/api/indicators/list${q({ period, icu_unit: icuUnit })}`),
      this.request(`/api/indicators/${encodeURIComponent(code)}/detail${q({
        period, part: "denominator", icu_unit: icuUnit, limit: "1000",
      })}`),
      this.request(`/api/indicators/${encodeURIComponent(code)}/trend${q({ year, icu_unit: icuUnit })}`),
    ]);
    const summary = mapQualitySummary({ indicators, detail, trend });
    if (summary.periodLabel === "统计周期未返回") summary.periodLabel = period;
    return summary;
  }
}


/**
 * Java 后端 ICU-05 汇总映射（单服务：quality Python 并入 Java）。
 * 判定与严格分母认 Java board 透传分项；pendingReview 不进分母；
 * denominatorComplete 非 true 或分项不自洽时抑制完成率。
 */
export function mapJavaIcu05Summary(body: unknown): QualitySummary {
  const root = asRecord(body);
  const data = asRecord(root?.data) ?? root ?? {};
  // 严格分母只认 strictDenominator，禁止回退通用 denominator 冒充
  const denominator = count(data.strictDenominator);
  const completed = count(data.formalCompleted);
  const incomplete = count(data.formalIncomplete);
  const unknownCompletion = count(data.unknownCompletion);
  const denominatorComplete = typeof data.denominatorComplete === "boolean"
    ? data.denominatorComplete : null;
  const coherent = denominator !== null && completed !== null
    && incomplete !== null && unknownCompletion !== null
    && completed + incomplete + unknownCompletion === denominator;
  const daysRaw = count(data.days);
  const days = daysRaw !== null && daysRaw >= 1 && daysRaw <= 31 ? daysRaw : null;
  let rate: number | null = null;
  let rateStatus: QualitySummary["rateStatus"] = "incomplete_breakdown";
  let rateNote = "Java 后端分项不全或来源不完整，完成率抑制展示；待复核不进分母。";
  if (denominator === 0) {
    rateStatus = "not_evaluable_zero_denominator";
    rateNote = "严格分母为 0，不可评估，不显 0%；待复核单独统计。";
  } else if (denominatorComplete === true && coherent && denominator !== null
    && completed !== null && !str(data.ruleVersion)) {
    // 与透传契约同口径：无规则版本完成率不可追溯，抑制
    rateStatus = "incomplete_breakdown";
    rateNote = "完成率暂不展示：Java 后端未返回 ruleVersion，完成率不可追溯；待复核不进分母。";
  } else if (denominatorComplete === true && coherent && denominator !== null
    && completed !== null) {
    rate = Math.round((completed / denominator) * 1000) / 10;
    rateStatus = "ok";
    rateNote = "严格口径：待复核不进分母；完成状态未知进分母、不计完成、单列。";
  }
  const cases = pickArray(data, ["cases"]);
  const patients: QualityPatientRow[] = cases.map((c) => {
    const ws = pickArray(c, ["windows"]);
    const met = ws.filter((w) => w.state === "met").length;
    const candidate = str(c.candidateStatus) ?? "unknown";
    return {
      patientId: str(c.patientId),
      bed: str(c.bed),
      name: str(c.label),
      medicalGroup: null,
      candidateStatus: candidate,
      bundleSummary: ws.length
        ? `Bundle 窗口 ${met}/${ws.length} 达标`
          + (Array.isArray(c.failReasons) && c.failReasons.length
            ? `；未达标：${(c.failReasons as unknown[]).join("、")}` : "")
        : "Bundle 窗口未返回",
      completedItems: ws.length ? met : null,
      totalItems: ws.length || null,
      issue: candidate === "pending_review"
        ? "待人工复核确认是否纳入"
        : Array.isArray(c.failReasons) && c.failReasons.length
          ? `未达标：${(c.failReasons as unknown[]).join("、")}` : null,
    };
  });
  const bundleItems: QualityBundleItem[] = pickArray(data, ["windows"]).map((w) => {
    const met = count(w.met);
    const notMet = count(w.notMet);
    return {
      label: `${str(w.key) ?? "窗口"} 窗口达标`,
      completed: met,
      applicable: met !== null && notMet !== null ? met + notMet : null,
      note: `未知 ${count(w.unknown) ?? "—"}、进行中 ${count(w.inProgress) ?? "—"} 单列`,
    };
  });
  return {
    source: "sepsis-java",
    ruleVersion: str(data.ruleVersion),
    periodLabel: days !== null ? `近 ${days} 天（按入科时间，Java 后端内算）` : "Java 后端内算",
    denominator,
    completed,
    incomplete,
    pendingReview: count(data.pendingReview) ?? count(data.suspected),
    notEvaluable: count(data.notEvaluable),
    missingData: count(data.dataMissing) ?? count(data.unavailable),
    unknownCompletion,
    sourceDenominator: count(data.rawDenominator) ?? count(data.screened),
    sourceCompleted: completed,
    candidateMode: null,
    rawDenominator: count(data.rawDenominator) ?? count(data.screened),
    denominatorComplete,
    denominatorBasis: "Java 后端严格口径：确认纳入进分母，待复核单独统计不进分母；完成状态未知进分母、不计完成、单列",
    excluded: count(data.excluded),
    rate,
    rateSuppressed: rate === null,
    rateNote,
    rateStatus,
    dataQualityIssues: denominatorComplete === false
      ? ["来源读取不完整，分项完整性未确认"] : [],
    patients,
    bundleItems,
    trend: [],
    groups: [],
    issues: patients.filter((x) => x.issue)
      .map((x) => `${x.bed ?? "床位未知"} ${x.name ?? "姓名未知"}：${x.issue}`),
    missingFields: [
      "月度趋势（Java 后端未提供，不编造）", "医疗组分组（未返回）",
      ...(denominator === null
        ? ["严格分母（Java 未返回 strictDenominator，不回退通用分母）"] : []),
    ],
    bundleReview: null,
  };
}

/** Java 单服务质控客户端：与临床后端同址同令牌，不依赖 quality Python。 */
export class JavaQualityAdapter {
  private fetchImpl: typeof fetch;
  constructor(private options: {
    baseUrl: string; token?: string | null; fetchImpl?: typeof fetch;
    timeoutMs?: number; days?: number;
  }) { this.fetchImpl = options.fetchImpl ?? fetch; }

  async getIcu05Summary(): Promise<QualitySummary> {
    const rawDays = Number(process.env.QUALITY_DAYS);
    // 入参与环境变量同口径钳制：非法/越界不原样发给 Java（其 @Min(1)@Max(31) 会 400）
    const clampDays = (v: number | undefined) =>
      v !== undefined && Number.isInteger(v) && v > 0 ? Math.min(31, v) : undefined;
    const days = clampDays(this.options.days) ?? clampDays(rawDays) ?? 7;
    const controller = new AbortController();
    const timeoutMs = this.options.timeoutMs
      ?? timeoutEnvMs("QUALITY_API_TIMEOUT_MS");
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(
        `${this.options.baseUrl.replace(/\/+$/, "")}/api/v1/quality/icu05-summary?days=${days}`,
        {
          headers: {
            Accept: "application/json",
            ...(this.options.token
              ? { Authorization: `Bearer ${this.options.token}` } : {}),
          },
          redirect: "error",
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        throw new QualityUnavailableError(
          `Java 后端 ICU-05 汇总返回 ${response.status}，不回退演示数据`,
          response.status === 401 || response.status === 403 ? 502 : 503,
        );
      }
      if (typeof response.text === "function") {
        const text = await response.text();
        if (text.length > 16_000_000) {
          throw new QualityUnavailableError("Java 后端 ICU-05 响应过大，已拒绝");
        }
        return mapJavaIcu05Summary(JSON.parse(text) as unknown);
      }
      return mapJavaIcu05Summary(await response.json());
    } catch (error) {
      if (error instanceof QualityUnavailableError) throw error;
      throw new QualityUnavailableError("Java 后端 ICU-05 汇总连接失败，不回退演示数据");
    } finally {
      clearTimeout(timer);
    }
  }
}

export function getQualityAdapter(period?: string): QualityAdapter | JavaQualityAdapter | null {
  const base = process.env.QUALITY_API_BASE_URL?.trim();
  if (!base) {
    // 单服务：质控走 Java 临床后端同址内算，不再依赖 quality Python
    const clinical = process.env.CLINICAL_API_BASE_URL?.trim();
    if (!clinical) return null;
    try {
      if (clinicalApiKind() !== "sepsis-java") return null;
    } catch { return null; }
    return new JavaQualityAdapter({
      baseUrl: clinical,
      token: process.env.CLINICAL_API_TOKEN?.trim() || null,
    });
  }
  return new QualityAdapter({
    baseUrl: base,
    token: process.env.QUALITY_API_TOKEN?.trim() || null,
    period: period ?? (process.env.QUALITY_PERIOD?.trim() || undefined),
    icuUnit: process.env.QUALITY_ICU_UNIT?.trim() || undefined,
  });
}

/** 演示质控派生输入（种子患者截面 + 干预记录） */
export interface DemoQualityPatientInput {
  patientId: string;
  bed: string | null;
  name: string | null;
  medicalGroup: string | null;
  diagnosis: string | null;
  sepsisTriggered: boolean;
  infectionPaired: boolean;
  hasInfectionEpisode: boolean;
  lactate: number | null;
  map: number | null;
  interventions: { type: string; startHour: number; endHour: number | null }[];
  snapshotHour: number;
  /** 识别参考时刻（疑似感染事件小时）；缺省未知，不进时效复盘 */
  episodeHour?: number | null;
  /** 识别时刻所在月（人话）；缺省未知，不进月度分布 */
  episodeMonth?: string | null;
  /** 乳酸观测（时效复盘测乳酸/复测）；缺省为空 */
  lactatePoints?: { hour: number; value: number }[];
}

const BUNDLE_DEFS: { label: string; check: (p: DemoQualityPatientInput) => boolean | null }[] = [
  {
    label: "血培养（抗生素前）",
    check: (p) => p.interventions.some((i) => i.type === "culture"),
  },
  {
    label: "广谱抗生素",
    check: (p) => p.interventions.some((i) => i.type === "antibiotic"),
  },
  {
    label: "乳酸检测",
    check: (p) => p.lactate !== null,
  },
  {
    label: "液体复苏",
    check: (p) => p.interventions.some((i) => i.type === "fluid"),
  },
  {
    label: "血管活性药（MAP<65 时）",
    check: (p) => (p.map !== null && p.map < 65
      ? p.interventions.some((i) => [
        "norepinephrine", "epinephrine", "dopamine",
      ].includes(i.type))
      : null), // 不适用
  },
];

/**
 * 演示 ICU-05 质控：由种子确定性派生，标 DEMO 非正式统计。
 * 演示口径按任务口径演示：confirmed 进分母，pending_review 单独统计
 * 不进分母，not_candidate 不纳入；与现行 quality 代码 active 模式不同，
 * 页面须与 K-01 冲突提示一并展示。
 */
export function buildDemoQuality(
  inputs: DemoQualityPatientInput[],
): QualitySummary {
  const patients: QualityPatientRow[] = inputs.map((p) => {
    const candidateStatus = p.sepsisTriggered
      ? "confirmed"
      : p.infectionPaired || p.hasInfectionEpisode
        || /感染|脓毒症|休克/.test(p.diagnosis ?? "")
        ? "pending_review"
        : "not_candidate";
    const checks = BUNDLE_DEFS.map((d) => ({ label: d.label, met: d.check(p) }));
    const applicable = checks.filter((c) => c.met !== null);
    const completedItems = applicable.filter((c) => c.met).length;
    const unmet = applicable.filter((c) => !c.met).map((c) => c.label);
    return {
      patientId: p.patientId,
      bed: p.bed,
      name: p.name,
      medicalGroup: p.medicalGroup,
      candidateStatus,
      bundleSummary: candidateStatus === "not_candidate"
        ? "不纳入（DEMO 派生：无感染性休克候选证据）"
        : `Bundle ${completedItems}/${applicable.length}（DEMO 派生）`
          + (unmet.length ? `；未完成：${unmet.join("、")}` : "；全部完成"),
      completedItems: candidateStatus === "not_candidate" ? null : completedItems,
      totalItems: candidateStatus === "not_candidate" ? null : applicable.length,
      issue: candidateStatus === "pending_review"
        ? "待人工复核确认是否纳入（DEMO）"
        : candidateStatus === "confirmed" && unmet.length
          ? `Bundle 未完成项：${unmet.join("、")}（DEMO）`
          : null,
    };
  });

  const confirmed = inputs.filter((_, i) => patients[i].candidateStatus === "confirmed");
  const denominator = confirmed.length;
  const completed = patients.filter((p) =>
    p.candidateStatus === "confirmed"
    && p.completedItems !== null && p.totalItems !== null
    && p.completedItems >= p.totalItems).length;
  const pendingReview = patients.filter((p) => p.candidateStatus === "pending_review").length;
  const excluded = patients.filter((p) => p.candidateStatus === "not_candidate").length;

  const bundleItems: QualityBundleItem[] = BUNDLE_DEFS.map((def) => {
    const applicable = confirmed
      .map((p) => def.check(p))
      .filter((v): v is boolean => v !== null);
    return {
      label: def.label,
      completed: applicable.filter(Boolean).length,
      applicable: applicable.length,
      note: "DEMO 派生",
    };
  });

  const groupMap = new Map<string, QualityGroupRow>();
  patients.forEach((p) => {
    const group = p.medicalGroup ?? "医疗组未知";
    const row = groupMap.get(group) ?? {
      group, denominator: 0, completed: 0, pendingReview: 0,
      note: "DEMO 派生",
    };
    if (p.candidateStatus === "confirmed") {
      row.denominator = (row.denominator ?? 0) + 1;
      if (p.completedItems !== null && p.totalItems !== null
        && p.completedItems >= p.totalItems) {
        row.completed = (row.completed ?? 0) + 1;
      }
    } else if (p.candidateStatus === "pending_review") {
      row.pendingReview = (row.pendingReview ?? 0) + 1;
    }
    groupMap.set(group, row);
  });

  // DEMO 趋势：以当前演示完成数为终点确定性回推 6 个周期，明确模拟；
  // 完成率一位小数且与完成/分母计数自洽（先定计数再算率）
  const currentRate = denominator > 0
    ? Math.round((completed / denominator) * 1000) / 10 : null;
  const trend: QualityTrendPoint[] = currentRate === null ? [] : [0, 1, 2, 3, 4, 5].map((i) => {
    const targetRate = Math.max(0, Math.min(100, currentRate - (5 - i) * 4 + (i % 2) * 3));
    const trendCompleted = i === 5 ? completed
      : Math.round((targetRate / 100) * denominator);
    return {
      label: `演示周期 ${i + 1}`,
      rate: denominator > 0
        ? Math.round((trendCompleted / denominator) * 1000) / 10 : null,
      denominator,
      completed: trendCompleted,
    };
  });

  const demoCounts = summarizeIcu05Cases(patients.map((p) => ({
    candidateStatus: p.candidateStatus,
    bundleCompleted: p.completedItems !== null && p.totalItems !== null
      ? p.completedItems >= p.totalItems : null,
  })));
  return {
    source: "demo",
    ruleVersion: "DEMO 派生（非规则源版本）",
    periodLabel: "演示截面（种子数据）",
    denominator: demoCounts.denominator,
    completed: demoCounts.completed,
    incomplete: demoCounts.incomplete,
    pendingReview: demoCounts.pendingReview,
    notEvaluable: demoCounts.notEvaluable,
    missingData: demoCounts.missingData,
    unknownCompletion: demoCounts.unknownCompletion,
    sourceDenominator: denominator + pendingReview + excluded,
    sourceCompleted: completed,
    candidateMode: null,
    rawDenominator: denominator + pendingReview + excluded,
    denominatorComplete: true,
    denominatorBasis: "演示派生按严格口径演示：已确认纳入进分母，待复核单独统计不进分母；完成状态未知进分母、不计完成、单列",
    excluded,
    rate: currentRate,
    rateSuppressed: false,
    rateNote: "演示数据，非正式统计；待复核不进分母；完成状态未知进分母、不计完成、单列",
    rateStatus: "demo",
    dataQualityIssues: [],
    patients,
    bundleItems,
    trend,
    groups: [...groupMap.values()].map((g) => ({
      ...g,
      rate: g.group !== "医疗组未知" && g.denominator
        ? Math.round(((g.completed ?? 0) / g.denominator) * 1000) / 10 : null,
      rateSuppressed: g.group === "医疗组未知" || !g.denominator,
    })),
    issues: patients.filter((p) => p.issue)
      .map((p) => `${p.bed} ${p.name}：${p.issue}`),
    missingFields: [],
    bundleReview: buildBundleReview(inputs.map((p, i) => ({
      candidateStatus: patients[i].candidateStatus,
      episodeHour: p.episodeHour ?? null,
      episodeMonth: p.episodeMonth ?? null,
      nowHour: p.snapshotHour,
      interventions: p.interventions,
      lactatePoints: p.lactatePoints ?? [],
      mapLatest: p.map,
    }))),
  };
}
