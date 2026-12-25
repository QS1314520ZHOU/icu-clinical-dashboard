/**
 * ICU-05 窗口取值与补液/诊断契约纯函数（TEST 固化期望行为）。
 *
 * 依据 quality 原版审计（docs/CLINICAL_RULES_UNIFICATION.md）：
 * - MAP：窗口内最低值（map_min），阈值 Bundle 侧 <70、候选休克信号 <65，
 *   两套阈值用途不同，不得混用；无同时刻/间隔约束是原版现状，标待确认。
 * - 乳酸：初始乳酸取 ≤T0+1h 区间内最新值，无则取 [T0,T0+6h] 内第一个；
 *   K1 ≥2，候选强休克 >2，C2 窗口最大值 ≥4。
 * - 补液：原版量缺失按 0 判不足（缺失≠阴性原则下属分叉，见差异表）；
 *   本模块三态：有医嘱且量达标=met，有医嘱量不足=not_met，
 *   数据缺失=undetermined（不判阴性），无医嘱且数据完整=not_met。
 * 本模块不做正式判定，正式判定认规则源；供演示派生与契约测试使用。
 */

export interface TimedValue {
  /** 相对 T0 小时数，可为负 */
  hour: number;
  value: number | null;
}

function valid(points: TimedValue[]): { hour: number; value: number }[] {
  return points.filter(
    (p): p is { hour: number; value: number } =>
      Number.isFinite(p.hour) && p.value !== null && Number.isFinite(p.value),
  );
}

/** 窗口 [from,to] 闭区间内最低值；无有效值返回 null（缺失不判正常）。 */
export function windowMin(
  points: TimedValue[], from: number, to: number,
): { hour: number; value: number } | null {
  const inWindow = valid(points).filter((p) => p.hour >= from && p.hour <= to);
  if (!inWindow.length) return null;
  return inWindow.reduce((a, b) => (b.value < a.value ? b : a));
}

export function windowMax(
  points: TimedValue[], from: number, to: number,
): { hour: number; value: number } | null {
  const inWindow = valid(points).filter((p) => p.hour >= from && p.hour <= to);
  if (!inWindow.length) return null;
  return inWindow.reduce((a, b) => (b.value > a.value ? b : a));
}

/** 窗口内最新值（时间最大；同刻重复取最后一条）；无有效值 null。 */
export function windowLatest(
  points: TimedValue[], from: number, to: number,
): { hour: number; value: number } | null {
  const inWindow = valid(points).filter((p) => p.hour >= from && p.hour <= to);
  if (!inWindow.length) return null;
  return inWindow.reduce((a, b) => (b.hour >= a.hour ? b : a));
}

/** 窗口内第一个值（时间最小）；无有效值 null。 */
export function windowFirst(
  points: TimedValue[], from: number, to: number,
): { hour: number; value: number } | null {
  const inWindow = valid(points).filter((p) => p.hour >= from && p.hour <= to);
  if (!inWindow.length) return null;
  return inWindow.reduce((a, b) => (b.hour < a.hour ? b : a));
}

/**
 * 初始乳酸（原版口径）：查询窗 [T0−2h,T0+6h]，取 ≤T0+1h 的最新值；
 * 无则取 [T0,T0+6h] 内第一个。MAP 与乳酸分别取值，不要求同时刻。
 */
export function initialLactate(
  points: TimedValue[],
): { hour: number; value: number } | null {
  return windowLatest(points, -2, 1) ?? windowFirst(points, 0, 6);
}

/** MAP 窗口最低值（原版 [T0,T0+6h] map_min）。 */
export function mapWindowMin(
  points: TimedValue[], windowHours = 6,
): { hour: number; value: number } | null {
  return windowMin(points, 0, windowHours);
}

export type TriState = "met" | "not_met" | "undetermined";

export interface FluidAssessmentInput {
  /** 补液医嘱/执行记录是否存在；null=数据缺失未知 */
  hasFluidOrder: boolean | null;
  /** 窗口内累计量 mL；null=量缺失 */
  volumeMl: number | null;
  /** 目标量 mL（原版 3h/6h 固定 1500，无体重换算） */
  targetMl?: number;
  /** 乳酸与 MAP 是否均正常（既有规则：均正常时补液不触发，见差异表待确认） */
  lactateAndMapNormal?: boolean | null;
}

/**
 * 补液三态：缺失不判阴性。
 * - 数据缺失（医嘱未知或量未知且有医嘱）→ undetermined
 * - 无医嘱且数据完整 → not_met
 * - 有医嘱量达标 → met；量不足 → not_met
 * - 乳酸与血压均正常时按既有规则视为不触发（met/不适用由调用方标注），
 *   此处返回 met 并在 reason 说明，口径待临床确认见差异表。
 */
export function assessFluid(input: FluidAssessmentInput): {
  state: TriState; reason: string;
} {
  const target = input.targetMl ?? 1500;
  if (input.lactateAndMapNormal === true) {
    return { state: "met", reason: "乳酸与 MAP 均正常，补液未触发（既有规则，待确认）" };
  }
  if (input.hasFluidOrder === null) {
    return { state: "undetermined", reason: "补液医嘱数据缺失，不可评估" };
  }
  if (input.hasFluidOrder === false) {
    return { state: "not_met", reason: "无补液医嘱/执行记录" };
  }
  if (input.volumeMl === null || !Number.isFinite(input.volumeMl)) {
    return { state: "undetermined", reason: "补液量缺失，不可评估（不按 0 判不足）" };
  }
  return input.volumeMl >= target
    ? { state: "met", reason: `累计 ${input.volumeMl}mL ≥ ${target}mL` }
    : { state: "not_met", reason: `累计 ${input.volumeMl}mL < ${target}mL` };
}

export interface DiagnosisEntry {
  text: string | null;
  /** 诊断时间相对 T0 小时；null=时间未知 */
  hour: number | null;
}

/**
 * 诊断匹配契约：只匹配有效时间范围内的诊断，历史诊断缺失/时间未知
 * 不命中也不判阴性（返回 undetermined）。maxEntries 为可选截断
 * （原版 quality 无前五条截断；Java 如有以差异表为准，调用方显式传）。
 */
export function matchDiagnosis(
  entries: DiagnosisEntry[] | null,
  keywords: string[],
  options: { fromHour?: number; toHour?: number; maxEntries?: number } = {},
): { state: TriState; matched: string | null; reason: string } {
  if (entries === null) {
    return { state: "undetermined", matched: null, reason: "历史诊断数据缺失，不可评估" };
  }
  const scoped = options.maxEntries !== undefined
    ? entries.slice(0, options.maxEntries) : entries;
  let sawUnknownTime = false;
  for (const entry of scoped) {
    if (!entry.text) continue;
    if (entry.hour === null) { sawUnknownTime = true; continue; }
    if (options.fromHour !== undefined && entry.hour < options.fromHour) continue;
    if (options.toHour !== undefined && entry.hour > options.toHour) continue;
    if (keywords.some((k) => entry.text!.includes(k))) {
      return { state: "met", matched: entry.text, reason: "诊断命中且在有效时间范围" };
    }
  }
  if (sawUnknownTime) {
    return { state: "undetermined", matched: null, reason: "诊断时间未知，无法确认是否在有效范围" };
  }
  return { state: "not_met", matched: null, reason: "有效范围内诊断未命中" };
}
