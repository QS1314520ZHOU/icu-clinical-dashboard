/**
 * ICU-05 质控适配层：正式统计只消费 icu-quality-dashboard 规则源接口。
 *
 * 严格口径（docs/SIX_REPOSITORY_ARCHITECTURE_AUDIT.md §6 +
 * docs/KNOWN_ISSUES_BACKLOG.md K-01/K-02/K-09）：
 * - 前端/主项目永不重算正式分母；本文件只做服务端转发与字段映射，
 *   分母/分子/完成率一律取规则源返回值，缺字段显示未知，不推算。
 * - pending_review 任务口径不进正式分母，但现行 quality 代码
 *   CANDIDATE_ENGINE_MODE=active 使其实际计入分母（K-01 未决冲突），
 *   且 Java 移植版已分叉（K-02）。未决策前：页面显式提示冲突，
 *   不展示冒充正式的完成率（rateSuppressed=true，rate 置 null），
 *   规则源返回的计数只作「口径未决的返回値」展示并标注。
 * - quality API 未见鉴权（K-09）：只允许服务端转发（本文件仅在
 *   Server Component / Route Handler 中调用），浏览器不直连；
 *   base URL 与可选令牌走环境变量 QUALITY_API_BASE_URL / QUALITY_API_TOKEN，
 *   永不回显地址与令牌。
 * - 演示模式：buildDemoQuality 由种子患者确定性派生，明确标
 *   「演示数据，非正式统计」，与正式区隔；演示分母按任务口径
 *   （pending_review 不进分母）演示目标口径，并注明与现行代码差异。
 * - 真实模式未配置 QUALITY_API_BASE_URL：明确未接通，不回退演示数据。
 */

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
}

export interface QualitySummary {
  source: "quality-dashboard" | "demo";
  /** 规则版本（可追溯）；未知为 null 显示未知 */
  ruleVersion: string | null;
  periodLabel: string;
  /** 正式分母（规则源返回；演示为 DEMO 分母） */
  denominator: number | null;
  completed: number | null;
  incomplete: number | null;
  /** 待复核 pending_review（单独统计，不进任务口径正式分母） */
  pendingReview: number | null;
  /** 不纳入（not_candidate / 排除） */
  excluded: number | null;
  /**
   * 完成率（%）。正式模式因 K-01 未决恒为 null（不展示冒充正式的完成率）；
   * 演示模式为 DEMO 完成率并明确标注非正式。
   */
  rate: number | null;
  rateSuppressed: boolean;
  rateNote: string;
  patients: QualityPatientRow[];
  bundleItems: QualityBundleItem[];
  trend: QualityTrendPoint[];
  groups: QualityGroupRow[];
  issues: string[];
  /** 字段级缺失说明（规则源未返回的字段明说，不推算） */
  missingFields: string[];
}

export const K01_CONFLICT_NOTICE =
  "未决冲突 K-01：任务口径要求 pending_review（待复核）不进正式分母，"
  + "但 icu-quality-dashboard 现行代码 CANDIDATE_ENGINE_MODE=active 使 "
  + "pending_review 实际计入正式分母（summary.py _compute_icu05 / db.py），"
  + "且 Java 移植版（Icu05Rules v3-local）阈值与候选分级已分叉（K-02）。"
  + "口径未决策、两套实现未对账前，本页不展示冒充正式的完成率；"
  + "规则源返回的计数仅作口径未决的返回值展示，前端不重算分母。";

export function qualityConfigured(): boolean {
  return Boolean(process.env.QUALITY_API_BASE_URL?.trim());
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

/** 在嵌套对象中按候选键名查找数值（容忍规则源字段命名差异，不推算） */
function pickNum(root: unknown, keys: string[], depth = 0): number | null {
  const record = asRecord(root);
  if (!record || depth > 3) return null;
  for (const key of keys) {
    const value = num(record[key]);
    if (value !== null) return value;
  }
  for (const value of Object.values(record)) {
    const found = pickNum(value, keys, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

function pickStr(root: unknown, keys: string[], depth = 0): string | null {
  const record = asRecord(root);
  if (!record || depth > 3) return null;
  for (const key of keys) {
    const value = str(record[key]);
    if (value) return value;
  }
  for (const value of Object.values(record)) {
    const found = pickStr(value, keys, depth + 1);
    if (found) return found;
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
 * 只搬运返回值：分母/分子/待复核/不纳入缺字段即 null 并记 missingFields，
 * 完成率因 K-01 抑制，不用分子/分母自行计算。
 */
export function mapQualitySummary(args: {
  indicators: unknown;
  detail: unknown;
  trend: unknown;
}): QualitySummary {
  const missingFields: string[] = [];
  const detailRoot = asRecord(args.detail) ?? {};
  const indicatorRows = Array.isArray(args.indicators)
    ? args.indicators.map(asRecord).filter((x): x is Json => x !== null)
    : pickArray(args.indicators, ["indicators", "items", "data", "list"]);
  const icu05Row = indicatorRows.find((row) =>
    String(row.code ?? row.indicatorCode ?? row.id ?? "").toUpperCase().includes("ICU-05")
    || String(row.code ?? "").toUpperCase() === "ICU05") ?? null;

  const denominator = pickNum(detailRoot, [
    "denominator", "formalDenominator", "denom", "totalCases", "caseCount",
  ]) ?? (icu05Row ? pickNum(icu05Row, ["denominator", "denom"]) : null);
  const completed = pickNum(detailRoot, [
    "numerator", "completed", "completedCount", "metCount", "passCount",
  ]) ?? (icu05Row ? pickNum(icu05Row, ["numerator", "completed"]) : null);
  const pendingReview = pickNum(detailRoot, [
    "pendingReview", "pending_review", "pendingReviewCount", "shadowPendingReview",
  ]);
  const excluded = pickNum(detailRoot, [
    "excluded", "excludedCount", "notCandidate", "not_candidate", "exclusions",
  ]);
  const incomplete = pickNum(detailRoot, [
    "incomplete", "incompleteCount", "uncompleted", "notCompleted",
  ]);
  const ruleVersion = pickStr(detailRoot, [
    "ruleVersion", "rule_version", "candidateRuleVersion", "version",
  ]) ?? (icu05Row ? pickStr(icu05Row, ["ruleVersion", "version"]) : null);
  const periodLabel = pickStr(detailRoot, ["period", "periodLabel", "month", "range"])
    ?? "统计周期未返回";

  if (denominator === null) missingFields.push("正式分母（规则源未返回，前端不重算）");
  if (completed === null) missingFields.push("完成数（规则源未返回）");
  if (pendingReview === null) {
    missingFields.push("pending_review 待复核数（规则源未单独返回，无法与正式分母区隔）");
  }
  if (excluded === null) missingFields.push("不纳入数（规则源未返回）");
  if (!ruleVersion) missingFields.push("规则版本（规则源未返回，版本不可追溯）");

  const patientRows = pickArray(detailRoot, [
    "patients", "cases", "details", "items", "rows",
  ]);
  const patients: QualityPatientRow[] = patientRows.map((row) => ({
    patientId: str(row.patientId) ?? str(row.id),
    bed: str(row.bed) ?? str(row.bedNo),
    name: str(row.name) ?? str(row.patientName),
    medicalGroup: str(row.medicalGroup) ?? str(row.group),
    candidateStatus: str(row.candidateStatus) ?? str(row.candidate_status)
      ?? str(row.status) ?? "未知",
    bundleSummary: str(row.bundleSummary) ?? str(row.summary)
      ?? str(row.bundleStatus) ?? "规则源未返回 Bundle 明细",
    completedItems: pickNum(row, ["completedItems", "metCount", "completed"]),
    totalItems: pickNum(row, ["totalItems", "itemCount", "total"]),
    issue: str(row.issue) ?? str(row.problem) ?? str(row.reason),
  }));
  if (!patients.length) missingFields.push("患者明细（规则源未返回）");

  const bundleRows = pickArray(detailRoot, ["bundleItems", "bundle", "items_detail", "measures"]);
  const bundleItems: QualityBundleItem[] = bundleRows
    .filter((row) => str(row.label) ?? str(row.name) ?? str(row.code))
    .map((row) => ({
      label: str(row.label) ?? str(row.name) ?? str(row.code) ?? "未命名指标",
      completed: pickNum(row, ["completed", "numerator", "metCount"]),
      applicable: pickNum(row, ["applicable", "denominator", "total"]),
      note: str(row.note),
    }));
  if (!bundleItems.length) missingFields.push("Bundle 分项指标（规则源未返回）");

  const trendRows = Array.isArray(args.trend)
    ? args.trend.map(asRecord).filter((x): x is Json => x !== null)
    : pickArray(args.trend, ["trend", "points", "items", "data"]);
  const trend: QualityTrendPoint[] = trendRows.map((row) => ({
    label: str(row.label) ?? str(row.period) ?? str(row.month) ?? str(row.date) ?? "未知周期",
    // K-01 未决：正式完成率趋势同样抑制，不展示冒充正式的比率
    rate: null,
    denominator: pickNum(row, ["denominator", "denom"]),
    completed: pickNum(row, ["completed", "numerator"]),
  }));
  if (!trend.length) missingFields.push("时间趋势（规则源未返回）");

  const groupRows = pickArray(detailRoot, ["groups", "medicalGroups", "byGroup"]);
  const groups: QualityGroupRow[] = groupRows.map((row) => ({
    group: str(row.group) ?? str(row.medicalGroup) ?? str(row.name) ?? "医疗组未知",
    denominator: pickNum(row, ["denominator", "denom"]),
    completed: pickNum(row, ["completed", "numerator"]),
    pendingReview: pickNum(row, ["pendingReview", "pending_review"]),
    note: str(row.note),
  }));
  if (!groups.length) missingFields.push("医疗组对比（规则源未返回）");

  const issues = patients
    .filter((p) => p.issue)
    .map((p) => `${p.bed ?? "床位未知"} ${p.name ?? "姓名未知"}：${p.issue}`);

  return {
    source: "quality-dashboard",
    ruleVersion,
    periodLabel,
    denominator,
    completed,
    incomplete,
    pendingReview,
    excluded,
    rate: null,
    rateSuppressed: true,
    rateNote: "完成率暂不展示：K-01 pending_review 分母口径未决，展示即冒充正式统计",
    patients,
    bundleItems,
    trend,
    groups,
    issues,
    missingFields,
  };
}

export interface QualityAdapterOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * 服务端转发客户端：只在服务端调用（Route Handler / Server Component）。
 * 接口路径依据审计记录的 quality API：
 * GET /api/indicators、GET /api/indicators/ICU-05/detail、
 * GET /api/indicators/ICU-05/trend。未真实联调，字段映射容忍命名差异，
 * 缺字段明说；任一请求失败明确抛错，不回退演示数据。
 */
export class QualityAdapter {
  private fetchImpl: typeof fetch;
  private timeoutMs: number;
  constructor(private options: QualityAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs
      ?? Number(process.env.QUALITY_API_TIMEOUT_MS ?? 8000);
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
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        throw new QualityUnavailableError(
          `质控规则源 ${path} 返回 ${response.status}，不回退演示数据`,
          response.status === 401 || response.status === 403 ? 502 : 503,
        );
      }
      return await response.json();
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
    const [indicators, detail, trend] = await Promise.all([
      this.request("/api/indicators"),
      this.request("/api/indicators/ICU-05/detail"),
      this.request("/api/indicators/ICU-05/trend"),
    ]);
    return mapQualitySummary({ indicators, detail, trend });
  }
}

export function getQualityAdapter(): QualityAdapter | null {
  const base = process.env.QUALITY_API_BASE_URL?.trim();
  if (!base) return null;
  return new QualityAdapter({
    baseUrl: base,
    token: process.env.QUALITY_API_TOKEN?.trim() || null,
  });
}

/** 演示质控派生输入（种子患者截面 + 干预记录） */
export interface DemoQualityPatientInput {
  patientId: string;
  bed: string;
  name: string;
  medicalGroup: string | null;
  diagnosis: string;
  sepsisTriggered: boolean;
  infectionPaired: boolean;
  hasInfectionEpisode: boolean;
  lactate: number | null;
  map: number | null;
  interventions: { type: string; startHour: number; endHour: number | null }[];
  snapshotHour: number;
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
        "norepinephrine", "epinephrine", "dopamine", "dobutamine",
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
        || /感染|脓毒症|休克/.test(p.diagnosis)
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
      note: "DEMO 派生，仅 confirmed 患者",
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

  // DEMO 趋势：以当前演示完成率为终点确定性回推 6 个周期，明确模拟
  const currentRate = denominator > 0 ? Math.round((completed / denominator) * 100) : null;
  const trend: QualityTrendPoint[] = currentRate === null ? [] : [0, 1, 2, 3, 4, 5].map((i) => {
    const rate = Math.max(0, Math.min(100, currentRate - (5 - i) * 4 + (i % 2) * 3));
    return {
      label: `演示周期 ${i + 1}`,
      rate,
      denominator,
      completed: Math.round((rate / 100) * denominator),
    };
  });

  return {
    source: "demo",
    ruleVersion: "DEMO 派生（非规则源版本）",
    periodLabel: "演示截面（种子数据）",
    denominator,
    completed,
    incomplete: denominator - completed,
    pendingReview,
    excluded,
    rate: currentRate,
    rateSuppressed: false,
    rateNote: "演示数据，非正式统计；演示分母按任务口径（pending_review 不进分母），与现行 quality 代码 active 模式不同",
    patients,
    bundleItems,
    trend,
    groups: [...groupMap.values()],
    issues: patients.filter((p) => p.issue)
      .map((p) => `${p.bed} ${p.name}：${p.issue}`),
    missingFields: [],
  };
}
