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

/**
 * 用户可见文本人话化：上游/规则源原文常带状态码、字段名、环境变量名，
 * 直出会让医护看不懂。已知标识映射中文，未知标识（snake_case/camelCase/
 * 全大写环境变量）剥除；临床缩略语（SOFA/Bundle/ICU-05 等）保留。
 * 内部审计原文不改，只在渲染层调用。
 */
const IDENTIFIER_LABEL: Record<string, string> = {
  pending_review: "待人工审核",
  pendingReview: "待人工审核",
  high_probability: "高概率",
  probable: "很可能",
  confirmed: "已确认纳入",
  not_candidate: "不纳入",
  undetermined: "不可评估",
  dept_code: "科室代码",
  deptCode: "科室代码",
  data_available: "数据可用标记",
  dataAvailable: "数据可用标记",
  denominator: "分母",
  denominatorComplete: "分项完整标记",
  strictDenominator: "正式分母",
  rawDenominator: "原始分母",
  formalCompleted: "正式完成数",
  formalIncomplete: "正式未完成数",
  unknownCompletion: "完成状态未知数",
  formal_included_count: "正式纳入数",
  notEvaluable: "不可评估数",
  dataMissing: "数据缺失数",
  missingData: "数据缺失数",
  ruleVersion: "规则版本",
  candidate_mode: "候选判定模式",
  candidateMode: "候选判定模式",
  finish: "完成标记",
  value: "完成率数值",
  DEMO: "演示",
  demo: "演示",
};

export function humanizeClinicalText(
  raw: string | null | undefined,
  fallback = "",
): string {
  if (!raw) return fallback;
  let text = raw.trim();
  if (!text) return fallback;
  // formal_* 类通配先换成人话
  text = text.replace(/formal_\*/g, "正式口径分项");
  for (const [token, label] of Object.entries(IDENTIFIER_LABEL)) {
    text = text.replace(new RegExp(`\\b${token}\\b`, "g"), label);
  }
  // 环境变量名（全大写下划线）整段剥除：未配置 QUALITY_API_BASE_URL → 尚未配置
  text = text.replace(/未配置\s*[A-Z][A-Z0-9_]*\s*/g, "尚未配置");
  text = text.replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b\s*/g, "");
  // 其余 snake_case / camelCase 字段名剥除，不直出
  text = text.replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, "相关字段");
  text = text.replace(/\b[a-z]+(?:[A-Z][a-z0-9]*)+\b/g, "相关字段");
  text = text.replace(/\s{2,}/g, " ")
    // 标识替换留下的汉字间空格收拢（待人工审核 不进分母 → 待人工审核不进分母）
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/（\s*）/g, "")
    .replace(/^[，,、；;：:\s]+/, "")
    .trim();
  return text || fallback;
}

/**
 * 规则版本展示：内部版本串（如 ICU05-v3-local-20261225）不直出；
 * 简单版本号（v3 / 3.1）可显，其余只说已记录/未返回。
 */
export function ruleVersionText(
  version: string | null | undefined,
): string {
  if (!version || !version.trim()) return "规则版本未返回";
  const v = version.trim();
  if (/演示|DEMO/i.test(v)) return "演示派生，非正式规则版本";
  if (/^v?\d+(?:\.\d+){0,2}$/i.test(v)) return `规则版本 ${v}`;
  return "规则版本已记录";
}

/** 本地时间人话格式（顶栏 title 等）：非法/缺失显未知，不直出 ISO 串。 */
export function dateTimeText(iso: string | null | undefined): string {
  if (!iso) return "时间未知";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "时间未知";
  return d.toLocaleString("zh-CN", { hour12: false });
}

/**
 * datetime-local 输入值：必须用本地时间分量拼装。
 * toISOString() 是 UTC，切片回填会差一个时区偏移（深链范围错位）。
 */
export function localDateTimeInputValue(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 后端评估等级人话：已知英文等级映射中文，未知英文不直出（空串隐藏） */
export function assessmentLevelText(
  level: string | null | undefined,
): string {
  if (!level || !level.trim()) return "";
  const map: Record<string, string> = {
    high: "高风险", critical: "危急", warn: "警告", warning: "警告",
    medium: "中风险", watch: "关注", low: "低风险", stable: "稳定",
  };
  const key = level.trim().toLowerCase();
  if (map[key]) return map[key];
  return /[A-Za-z]/.test(level) ? "" : level.trim();
}

/**
 * 来源标注人话化：数据层保留完整标识（测试/API 口径不变），
 * 界面只出短中文，不逐行重复英文与括注小字。演示性质由页头统一标。
 */
export function displaySource(source: string): string {
  return source
    .replace(/DEMO\s*派生（[^）]*）/g, "演示派生")
    .replace(/DEMO\s*派生/g, "演示派生")
    .replace(/（DEMO）/g, "")
    .replace(/\bDEMO\b/g, "演示")
    .trim();
}
