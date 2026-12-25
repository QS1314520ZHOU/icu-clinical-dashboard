/**
 * 统一中文临床缺失展示：禁止页面出现 null/undefined/NaN/Infinity、
 * 缺失显示 0、未知显示正常。按语义选词，不一律「暂无数据」。
 */

export type MissingKind =
  | "unknown" // 未知（字段存在但值未知，如年龄）
  | "not_collected" // 未采集
  | "no_data" // 暂无数据
  | "not_evaluable" // 不可评估
  | "pending_review" // 待人工审核
  | "not_returned"; // 规则源/后端未返回

const MISSING_LABEL: Record<MissingKind, string> = {
  unknown: "未知",
  not_collected: "未采集",
  no_data: "暂无数据",
  not_evaluable: "不可评估",
  pending_review: "待人工审核",
  not_returned: "未知（未返回）",
};

export function missingText(kind: MissingKind = "unknown"): string {
  return MISSING_LABEL[kind];
}

/** 数值展示：null/undefined/NaN/Infinity 一律中文缺失状态，不显示 0。 */
export function numText(
  value: number | null | undefined,
  kind: MissingKind = "not_returned",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return missingText(kind);
  }
  return String(value);
}

/** 带单位数值：缺失时只显示缺失状态，不拼单位冒充测量值。 */
export function valueWithUnit(
  value: number | null | undefined,
  unit: string,
  kind: MissingKind = "not_collected",
  format?: (v: number) => string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return missingText(kind);
  }
  return `${format ? format(value) : value} ${unit}`;
}

/** 文本展示：空/null/字面 "null"/"undefined"/"NaN" 一律中文缺失状态。 */
export function textOrMissing(
  value: string | null | undefined,
  kind: MissingKind = "unknown",
): string {
  if (value === null || value === undefined) return missingText(kind);
  const trimmed = value.trim();
  if (!trimmed || ["null", "undefined", "nan", "infinity", "-infinity"]
    .includes(trimmed.toLowerCase())) {
    return missingText(kind);
  }
  return value;
}

/** 年龄展示：未知显示「未知」，不显示 0 岁。 */
export function ageText(age: number | null | undefined): string {
  if (age === null || age === undefined || !Number.isFinite(age) || age < 0) {
    return "未知";
  }
  return `${Math.floor(age)}岁`;
}

/** 姓名展示：缺失显示「姓名未知」，不伪造「未命名」 */
export function nameText(name: string | null | undefined): string {
  return textOrMissing(name) === "未知" ? "姓名未知" : (name as string);
}
/** 床位展示：缺失显示「床位未知」 */
export function bedText(bed: string | null | undefined): string {
  return textOrMissing(bed) === "未知" ? "床位未知" : (bed as string);
}
/** 诊断展示：缺失显示「诊断未知」 */
export function diagnosisText(diagnosis: string | null | undefined): string {
  return textOrMissing(diagnosis) === "未知" ? "诊断未知" : (diagnosis as string);
}
