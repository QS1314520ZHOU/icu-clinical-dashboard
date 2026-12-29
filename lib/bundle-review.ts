/**
 * Bundle 时效复盘（规则聚合，非 AI）：每项实际耗时、卡点步骤、
 * 科室月度时效分布。嵌质控页，与正式完成率分开看。
 *
 * 口径（硬边界）：
 * - 复盘样本只含已确认纳入病例；待人工审核不进复盘分母、
 *   单独计数明示，严格分母口径不变（K-01），本模块不重算
 *   正式完成率，只聚合时效。
 * - 时效窗与 clinical-checks bundleCountdown 一致：乳酸/血培养/
 *   抗生素/升压药（MAP<65 时适用）1 小时，补液启动 3 小时；
 *   乳酸复测：初次乳酸 >2 mmol/L 时适用，目标初次后 4 小时内
 *   复测（SSC 2–4 小时窗，取窗上限判定超时）。
 * - 耗时 = 完成时刻 − 识别参考时刻（疑似感染事件，参考口径，
 *   非 ICU-05 正式判定 T0）；识别前已完成按 0 分钟计并在
 *   说明中明示。未记录项不编造耗时，计入缺失并单独统计超时。
 * - 识别时刻未知病例不进时效聚合，单独计数明示。
 * - 真实模式规则源当前不返回分项完成时间，复盘为 null 并由
 *   界面明示未接入，不用演示数据冒充。
 */

export interface BundleReviewCase {
  /** 候选状态；只有 confirmed 进复盘分母 */
  candidateStatus: string;
  /** 识别参考时刻（内部小时轴）；null=未知，不进时效聚合 */
  episodeHour: number | null;
  /** 识别时刻所在月（人话，如 2026年12月）；null=月份未知 */
  episodeMonth: string | null;
  /** 截面时刻（内部小时轴，与 episodeHour 同轴） */
  nowHour: number;
  interventions: { type: string; startHour: number }[];
  /** 乳酸观测（小时轴 + 值），用于测乳酸与乳酸复测 */
  lactatePoints: { hour: number; value: number }[];
  mapLatest: number | null;
}

export interface BundleItemReview {
  code: string;
  label: string;
  windowHours: number;
  /** 适用病例数（复盘分母内） */
  applicable: number;
  /** 目标内完成 */
  withinTarget: number;
  /** 已完成但超窗 */
  late: number;
  /** 未记录（缺失，不编造耗时） */
  missing: number;
  /** 目标内占比（%）；适用为 0 时 null */
  withinRate: number | null;
  /** 已完成病例中位耗时（分钟）；无完成为 null */
  medianMinutes: number | null;
  /** 超时病例平均超时（分钟，含未记录已超窗者）；无超时为 null */
  avgOverdueMinutes: number | null;
}

export interface BundleMonthReview {
  month: string;
  cases: number;
  items: {
    code: string;
    label: string;
    applicable: number;
    withinRate: number | null;
    medianMinutes: number | null;
  }[];
}

export interface BundleReview {
  /** 复盘病例数（已确认纳入且识别时刻已知） */
  cases: number;
  /** 待人工审核数（不进复盘分母，单独明示） */
  pendingReview: number;
  /** 已确认但识别时刻未知、未进时效聚合数 */
  unknownEpisode: number;
  items: BundleItemReview[];
  /** 卡点排序：未达标（超窗+缺失）占比高者先，同占比平均超时长者先 */
  bottlenecks: BundleItemReview[];
  months: BundleMonthReview[];
  /** 口径说明（人话） */
  notes: string[];
}

interface ItemDef {
  code: string;
  label: string;
  windowHours: number;
  /** 适用判定 + 完成时刻（相对识别时刻的小时偏移基准见下） */
  evaluate: (c: BundleReviewCase) => { applicable: boolean; doneHour: number | null; baseHour: number };
}

const firstAtOrAfter = (hours: number[], from: number, now: number): number | null => {
  const candidates = hours.filter((h) => h >= from - 2 && h <= now);
  return candidates.length ? Math.min(...candidates) : null;
};

const interventionHours = (c: BundleReviewCase, types: string[]) =>
  c.interventions.filter((i) => types.includes(i.type)).map((i) => i.startHour);

const ITEM_DEFS: ItemDef[] = [
  {
    code: "lactate", label: "测乳酸", windowHours: 1,
    evaluate: (c) => ({
      applicable: true,
      doneHour: firstAtOrAfter(c.lactatePoints.map((p) => p.hour), c.episodeHour!, c.nowHour),
      baseHour: c.episodeHour!,
    }),
  },
  {
    code: "culture", label: "血培养（抗生素前）", windowHours: 1,
    evaluate: (c) => ({
      applicable: true,
      doneHour: firstAtOrAfter(interventionHours(c, ["culture"]), c.episodeHour!, c.nowHour),
      baseHour: c.episodeHour!,
    }),
  },
  {
    code: "antibiotic", label: "广谱抗生素", windowHours: 1,
    evaluate: (c) => ({
      applicable: true,
      doneHour: firstAtOrAfter(interventionHours(c, ["antibiotic"]), c.episodeHour!, c.nowHour),
      baseHour: c.episodeHour!,
    }),
  },
  {
    code: "fluid", label: "液体复苏启动", windowHours: 3,
    evaluate: (c) => ({
      applicable: true,
      doneHour: firstAtOrAfter(interventionHours(c, ["fluid"]), c.episodeHour!, c.nowHour),
      baseHour: c.episodeHour!,
    }),
  },
  {
    code: "vasopressor", label: "血管活性药（MAP<65 时）", windowHours: 1,
    evaluate: (c) => {
      const doneHour = firstAtOrAfter(
        interventionHours(c, ["norepinephrine", "epinephrine", "dopamine"]),
        c.episodeHour!, c.nowHour);
      return {
        applicable: doneHour !== null || (c.mapLatest !== null && c.mapLatest < 65),
        doneHour,
        baseHour: c.episodeHour!,
      };
    },
  },
  {
    code: "lactate-recheck", label: "乳酸复测（初乳酸>2 时）", windowHours: 4,
    evaluate: (c) => {
      const points = [...c.lactatePoints]
        .filter((p) => p.hour >= c.episodeHour! - 2 && p.hour <= c.nowHour)
        .sort((a, b) => a.hour - b.hour);
      const initial = points[0] ?? null;
      if (!initial || initial.value <= 2) {
        return { applicable: false, doneHour: null, baseHour: c.episodeHour! };
      }
      const recheck = points.find((p) => p.hour > initial.hour) ?? null;
      return { applicable: true, doneHour: recheck?.hour ?? null, baseHour: initial.hour };
    },
  },
];

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

interface ItemOutcome {
  applicable: boolean;
  within: boolean;
  late: boolean;
  missing: boolean;
  durationMinutes: number | null;
  overdueMinutes: number | null;
}

function evaluateItem(def: ItemDef, c: BundleReviewCase): ItemOutcome {
  const { applicable, doneHour, baseHour } = def.evaluate(c);
  if (!applicable) {
    return { applicable: false, within: false, late: false, missing: false, durationMinutes: null, overdueMinutes: null };
  }
  const deadline = baseHour + def.windowHours;
  if (doneHour !== null) {
    const duration = Math.max(0, Math.round((doneHour - baseHour) * 60));
    const late = doneHour > deadline;
    return {
      applicable: true,
      within: !late,
      late,
      missing: false,
      durationMinutes: duration,
      overdueMinutes: late ? Math.round((doneHour - deadline) * 60) : null,
    };
  }
  return {
    applicable: true,
    within: false,
    late: false,
    missing: true,
    durationMinutes: null,
    overdueMinutes: c.nowHour > deadline
      ? Math.round((c.nowHour - deadline) * 60) : null,
  };
}

function summarizeItem(def: ItemDef, cases: BundleReviewCase[]): BundleItemReview {
  const outcomes = cases.map((c) => evaluateItem(def, c)).filter((o) => o.applicable);
  const within = outcomes.filter((o) => o.within).length;
  const overdue = outcomes
    .map((o) => o.overdueMinutes)
    .filter((v): v is number => v !== null);
  return {
    code: def.code,
    label: def.label,
    windowHours: def.windowHours,
    applicable: outcomes.length,
    withinTarget: within,
    late: outcomes.filter((o) => o.late).length,
    missing: outcomes.filter((o) => o.missing).length,
    withinRate: outcomes.length
      ? Math.round((within / outcomes.length) * 100) : null,
    medianMinutes: median(outcomes
      .map((o) => o.durationMinutes)
      .filter((v): v is number => v !== null)),
    avgOverdueMinutes: overdue.length
      ? Math.round(overdue.reduce((s, v) => s + v, 0) / overdue.length) : null,
  };
}

export function buildBundleReview(cases: BundleReviewCase[]): BundleReview {
  const pendingReview = cases.filter((c) => c.candidateStatus === "pending_review").length;
  const confirmed = cases.filter((c) => c.candidateStatus === "confirmed");
  const usable = confirmed.filter((c) => c.episodeHour !== null);
  const unknownEpisode = confirmed.length - usable.length;

  const items = ITEM_DEFS.map((def) => summarizeItem(def, usable));
  const bottlenecks = [...items]
    .filter((i) => i.applicable > 0 && (i.late + i.missing) > 0)
    .sort((a, b) => {
      const rateA = (a.late + a.missing) / a.applicable;
      const rateB = (b.late + b.missing) / b.applicable;
      if (rateB !== rateA) return rateB - rateA;
      return (b.avgOverdueMinutes ?? 0) - (a.avgOverdueMinutes ?? 0);
    });

  const monthMap = new Map<string, BundleReviewCase[]>();
  for (const c of usable) {
    if (!c.episodeMonth) continue;
    const list = monthMap.get(c.episodeMonth) ?? [];
    list.push(c);
    monthMap.set(c.episodeMonth, list);
  }
  const months: BundleMonthReview[] = [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, monthCases]) => ({
      month,
      cases: monthCases.length,
      items: ITEM_DEFS.map((def) => {
        const summary = summarizeItem(def, monthCases);
        return {
          code: def.code,
          label: def.label,
          applicable: summary.applicable,
          withinRate: summary.withinRate,
          medianMinutes: summary.medianMinutes,
        };
      }),
    }));

  const notes = [
    "复盘样本只含已确认纳入病例，待人工审核不进复盘分母；识别时刻为疑似感染事件参考口径，非正式判定。",
    "识别前已完成的项目耗时按 0 分钟计；未记录项计入缺失、不编造耗时。",
    "补液复盘耗时只核启动时点；量达标以 ICU-05 判定为准（护理静脉入量累计）。",
  ];
  if (unknownEpisode > 0) {
    notes.push(`${unknownEpisode} 例已确认病例识别时刻未知，未进时效聚合。`);
  }
  if (usable.some((c) => !c.episodeMonth)) {
    notes.push("部分病例识别月份未知，未进月度分布。");
  }

  return {
    cases: usable.length,
    pendingReview,
    unknownEpisode,
    items,
    bottlenecks,
    months,
    notes,
  };
}
