/**
 * ICU-05 正式分母统一口径（单一模块，页面禁止自行计算）。
 *
 * 已定临床决策（严格口径）：pending_review 不进正式分母、单独统计、
 * 不混入完成率。明确区分：正式分母 / 正式完成 / 正式未完成 /
 * 待人工审核 / 不可评估 / 数据缺失 / 不纳入。
 *
 * 边界：候选与 Bundle 完成判定认规则源（icu-quality-dashboard /
 * Java 后端），本模块不做临床判定，只做口径区隔算术：
 * - 规则源分母若含 pending_review 且分项计数足够，区隔出严格分母；
 * - 分项不足无法区隔时严格分母为 null、完成率抑制，并说明缺哪个字段，
 *   禁止把含 pending 的数当严格分母展示；
 * - undetermined / unknown 不等于正常，按不可评估或未知单独计数；
 * - 缺失不等于阴性；分母为 0 时完成率不可评估，不出现 NaN/Infinity。
 */

export type Icu05CaseCategory =
  | "confirmed_completed" // 已确认纳入且 Bundle 完成 → 进分母、计完成
  | "confirmed_incomplete" // 已确认纳入未完成 → 进分母、计未完成
  | "confirmed_unknown_completion" // 已确认纳入但完成状态未知 → 进分母、未完成侧待确认
  | "pending_review" // 待人工审核 → 不进分母，单独统计
  | "not_evaluable" // 不可评估（undetermined 等）→ 不进分母，单独统计
  | "missing_data" // 数据缺失无法判定 → 不进分母，单独统计
  | "excluded" // 不纳入（not_candidate）→ 不进分母
  | "unknown_status"; // 状态未知/无法识别 → 不进分母，单独统计，不映射正常

export interface Icu05CaseInput {
  /** 规则源候选状态原文，如 confirmed / pending_review / not_candidate / undetermined */
  candidateStatus: string | null | undefined;
  /** Bundle 完成状态：true 完成 / false 未完成 / null 未知（规则源判定） */
  bundleCompleted: boolean | null | undefined;
  /** 明确的数据缺失标记（规则源给出时） */
  missingData?: boolean;
}

const PENDING = new Set(["pending_review", "pendingreview", "suspected_review", "review_required"]);
const NOT_EVALUABLE = new Set([
  "undetermined", "not_evaluable", "notevaluable", "insufficient_data",
  "unavailable", "no_t0", "unknown",
]);
const EXCLUDED = new Set(["not_candidate", "notcandidate", "excluded", "not_met_candidate", "not_met"]);
// quality 候选分级：high_probability/probable 为已确认纳入侧，
  // pending_review 待人工审核，not_candidate 不纳入（candidate_rules.py）
const CONFIRMED = new Set([
  "confirmed", "septic_shock", "candidate", "included",
  "high_probability", "probable",
]);
/** 已确认纳入侧状态集（NL Bundle 未完成等共用，与分类口径一致） */
export const ICU05_CONFIRMED_STATUSES: ReadonlySet<string> = CONFIRMED;

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** 单病例口径分类（纯函数）。未知状态不映射正常。 */
export function classifyIcu05Case(input: Icu05CaseInput): Icu05CaseCategory {
  const status = norm(input.candidateStatus);
  if (PENDING.has(status)) return "pending_review";
  if (EXCLUDED.has(status)) return "excluded";
  if (input.missingData) return "missing_data";
  if (NOT_EVALUABLE.has(status)) return "not_evaluable";
  if (CONFIRMED.has(status)) {
    if (input.bundleCompleted === true) return "confirmed_completed";
    if (input.bundleCompleted === false) return "confirmed_incomplete";
    return "confirmed_unknown_completion";
  }
  if (status === "") return "missing_data";
  return "unknown_status";
}

export interface Icu05DenominatorSummary {
  /** 严格口径正式分母（confirmed 可评估）；无法区隔为 null */
  denominator: number | null;
  completed: number | null;
  incomplete: number | null;
  /** 已确认纳入但完成状态未知数（在分母内，未完成侧待确认） */
  unknownCompletion: number | null;
  pendingReview: number | null;
  notEvaluable: number | null;
  missingData: number | null;
  excluded: number | null;
  unknownStatus: number | null;
  /** 完成率 %；分母 0/未知/无法区隔时 null（不可评估/抑制） */
  rate: number | null;
  rateSuppressed: boolean;
  rateNote: string;
  /** 区隔依据说明 */
  basis: string;
  /** 无法区隔时缺的字段 */
  missingFields: string[];
}

function rateOf(completed: number | null, denominator: number | null): {
  rate: number | null; suppressed: boolean; note: string;
} {
  if (denominator === null) {
    return { rate: null, suppressed: true, note: "完成率暂不展示：严格口径分母无法区隔（见缺失字段）" };
  }
  if (denominator === 0) {
    return { rate: null, suppressed: false, note: "正式分母为 0，完成率不可评估" };
  }
  if (completed === null) {
    return { rate: null, suppressed: true, note: "完成率暂不展示：规则源未返回正式完成数" };
  }
  const rate = Math.round((completed / denominator) * 1000) / 10;
  return {
    rate: Number.isFinite(rate) ? rate : null,
    suppressed: !Number.isFinite(rate),
    note: "严格口径：待复核不进正式分母、单独统计；完成状态未知进分母、不计完成、单列",
  };
}

/** 由病例级明细汇总严格口径（明细须为全量；调用方保证覆盖完整）。 */
export function summarizeIcu05Cases(cases: Icu05CaseInput[]): Icu05DenominatorSummary {
  const counts: Record<Icu05CaseCategory, number> = {
    confirmed_completed: 0, confirmed_incomplete: 0,
    confirmed_unknown_completion: 0, pending_review: 0,
    not_evaluable: 0, missing_data: 0, excluded: 0, unknown_status: 0,
  };
  for (const c of cases) counts[classifyIcu05Case(c)] += 1;
  const denominator = counts.confirmed_completed + counts.confirmed_incomplete
    + counts.confirmed_unknown_completion;
  const { rate, suppressed, note } = rateOf(counts.confirmed_completed, denominator);
  return {
    denominator,
    completed: counts.confirmed_completed,
    incomplete: counts.confirmed_incomplete,
    unknownCompletion: counts.confirmed_unknown_completion,
    pendingReview: counts.pending_review,
    notEvaluable: counts.not_evaluable,
    missingData: counts.missing_data,
    excluded: counts.excluded,
    unknownStatus: counts.unknown_status,
    rate, rateSuppressed: suppressed, rateNote: note,
    basis: "病例明细按严格口径分类汇总（待复核单独统计不进分母；完成状态未知进分母、不计完成、单列）",
    missingFields: [],
  };
}

export interface Icu05AggregateInput {
  /** 规则源返回的分母（口径见 denominatorIncludesPending） */
  sourceDenominator: number | null;
  completed: number | null;
  incomplete?: number | null;
  pendingReview: number | null;
  notEvaluable?: number | null;
  missingData?: number | null;
  excluded?: number | null;
  /** 规则源明确返回的 confirmed 数（优先于区隔推导） */
  confirmed?: number | null;
  /**
   * 规则源分母是否含 pending_review：
   * true=active 模式含；false=已是严格口径；null=未知（无法区隔）。
   * 依据规则源返回的模式字段或已核实的代码行为填写，不得猜测。
   */
  denominatorIncludesPending: boolean | null;
  /** 完成数是否含 pending_review 病例的完成（未知填 null） */
  completedIncludesPending?: boolean | null;
  /** pending 中 Bundle 已完成数（completed 含 pending 时区隔必需） */
  pendingCompleted?: number | null;
  /** 已确认纳入但完成状态未知数（在分母内；规则源返回时透传校验） */
  unknownCompletion?: number | null;
}

function validCount(v: number | null | undefined): number | null {
  // 计数必须为非负整数：小数/负数/非有限一律视为未返回（抑制而非展示）
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}
export { validCount as validIcu05Count };

/**
 * 由规则源聚合计数区隔严格口径。分项不足时抑制，不冒充。
 */
export function reconcileIcu05Aggregate(
  input: Icu05AggregateInput,
): Icu05DenominatorSummary {
  const missingFields: string[] = [];
  const sourceDenominator = validCount(input.sourceDenominator);
  const pendingReview = validCount(input.pendingReview);
  const confirmed = validCount(input.confirmed);
  let completed = validCount(input.completed);
  const notEvaluable = validCount(input.notEvaluable);
  const missingData = validCount(input.missingData);
  const excluded = validCount(input.excluded);
  let incomplete = validCount(input.incomplete);

  let denominator: number | null = null;
  let basis = "";
  if (confirmed !== null) {
    denominator = confirmed;
    basis = "规则源返回已确认纳入数即严格口径正式分母（待复核单独统计不进分母；完成状态未知进分母、不计完成、单列）";
  } else if (sourceDenominator !== null && input.denominatorIncludesPending === false) {
    denominator = sourceDenominator;
    basis = "规则源分母已是严格口径（不含待复核；完成状态未知进分母、不计完成、单列）";
  } else if (sourceDenominator !== null && input.denominatorIncludesPending === true) {
    if (pendingReview === null) {
      missingFields.push("pending_review 待复核数（规则源分母含 pending，无此分项无法区隔严格分母）");
    } else if (pendingReview > sourceDenominator) {
      missingFields.push("分项计数不一致：pending_review 大于规则源分母，无法区隔");
    } else {
      denominator = sourceDenominator - pendingReview;
      basis = "规则源分母含 pending_review（active 模式），已按严格口径区隔："
        + `严格分母 = 规则源分母 ${sourceDenominator} − 待复核 ${pendingReview}`;
    }
  } else {
    if (sourceDenominator === null) missingFields.push("正式分母（规则源未返回）");
    if (input.denominatorIncludesPending === null && confirmed === null) {
      missingFields.push(
        "规则源分母口径标识（candidateEngineMode 或 confirmed 分项，"
        + "无此字段无法判断分母是否含 pending_review）",
      );
    }
  }
  if (pendingReview === null && !missingFields.some((f) => f.includes("pending_review"))) {
    missingFields.push("pending_review 待复核数（规则源未单独返回）");
  }

  // 完成数区隔：含 pending 完成时必须有 pendingCompleted 分项
  if (completed !== null && input.completedIncludesPending === true) {
    const pendingCompleted = validCount(input.pendingCompleted);
    if (pendingCompleted === null) {
      missingFields.push("pending_review 中已完成数（完成数含 pending，无此分项无法区隔正式完成数）");
      completed = null;
    } else {
      completed = Math.max(0, completed - pendingCompleted);
      basis += "；正式完成数已扣除 pending_review 中已完成";
    }
  } else if (completed !== null && input.completedIncludesPending === null
    && input.denominatorIncludesPending === true) {
    // 分母含 pending 时完成数口径未知，不能默认不含
    missingFields.push("完成数口径标识（是否含 pending_review 完成，规则源未返回）");
    completed = null;
  }

  if (denominator !== null && completed !== null && completed > denominator) {
    missingFields.push("分项计数不一致：正式完成数大于严格分母，抑制完成率");
    completed = null;
  }
  let unknownCompletion = validCount(input.unknownCompletion);
  if (denominator !== null && completed !== null
    && incomplete !== null && unknownCompletion !== null
    && completed + incomplete + unknownCompletion !== denominator) {
    missingFields.push(
      "分项计数不一致：完成+未完成+完成状态未知不等于严格分母，抑制完成率");
    completed = null;
  }
  if (unknownCompletion !== null && denominator !== null
    && unknownCompletion > denominator) {
    missingFields.push("分项计数不一致：完成状态未知数大于严格分母");
    unknownCompletion = null;
  }
  if (incomplete === null && denominator !== null && completed !== null) {
    // 未知完成数已知时扣除；未知时差值含未知完成，标注口径不冒充纯未完成
    incomplete = denominator - completed - (unknownCompletion ?? 0);
    if (unknownCompletion === null && incomplete > 0) {
      basis += "；未完成数为分母减完成数（含完成状态未知，规则源未单独返回）";
    }
  }

  const { rate, suppressed, note } = rateOf(completed, denominator);
  return {
    denominator, completed, incomplete,
    unknownCompletion,
    pendingReview, notEvaluable, missingData, excluded,
    unknownStatus: null,
    rate, rateSuppressed: suppressed, rateNote: note,
    basis: basis || "严格口径无法区隔，抑制正式完成率",
    missingFields,
  };
}

/** 候选/评估状态 → 中文临床展示（未知不映射正常）。 */
export const ICU05_STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认纳入",
  candidate: "已确认纳入",
  included: "已确认纳入",
  pendingreview: "待人工审核",
  not_evaluable: "不可评估",
  notevaluable: "不可评估",
  excluded: "不纳入",
  notcandidate: "不纳入",
  not_met_candidate: "未达到判定标准",
  high_probability: "已确认纳入（高概率）",
  probable: "已确认纳入（很可能）",
  septic_shock: "感染性休克（已确认）",
  pending_review: "待人工审核",
  suspected_review: "待人工审核",
  review_required: "待人工审核",
  not_candidate: "不纳入",
  not_met: "未达到判定标准",
  undetermined: "不可评估",
  insufficient_data: "数据不足，不可评估",
  unavailable: "暂不可用",
  no_t0: "不可评估（无判定起点）",
  unknown: "未知",
  completed: "已完成",
  incomplete: "未完成",
};

export function icu05StatusLabel(status: string | null | undefined): string {
  const key = norm(status);
  if (!key) return "未知";
  return ICU05_STATUS_LABEL[key] ?? "未知状态（待确认）";
}
