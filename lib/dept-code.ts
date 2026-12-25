/**
 * 科室编码脏值判定（M3/M4/M16 防御）。
 *
 * 审计实测：源表 dept_code 存在占位串「配置时认真选择正确的科室」
 * 混入逗号拼接的汇总行（57/153 行），department 表含占位脏行。
 * 脏科室行不得计入科室统计、不得作为科室范围查询参数；
 * 合法的多科室汇总键为逗号拼接的干净编码（如 "3439,2927"），
 * 逐 token 校验，任一 token 非编码形态即整串判脏。
 * 本模块只判形态，不做科室编码映射（映射表待现场确认，M16）。
 */

const PLACEHOLDER_MARKERS = [
  "配置时认真选择", "请选择", "占位", "placeholder", "待配置", "未配置科室",
];

/** 单个科室编码形态：字母/数字开头，仅字母数字与 -_（如 3439、JJL000282） */
const DEPT_CODE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function isDirtyDeptCode(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const raw = value.trim();
  if (!raw) return false;
  if (PLACEHOLDER_MARKERS.some((m) => raw.includes(m))) return true;
  // 逗号串逐 token 校验：含空格/中文/空 token 即脏（占位串混入的典型形态）
  return raw.split(",").some((token) => !DEPT_CODE_TOKEN.test(token.trim()));
}

/** 过滤脏编码，保留干净编码原序去重；全脏返回空数组（调用方须明示未知） */
export function cleanDeptCodes(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const code = value.trim();
    if (!code || isDirtyDeptCode(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

/**
 * 医疗组/科室名称脏值清洗：占位串返回 null（显示未知、不计入分组统计），
 * 正常名称原样返回。名称可含中文，故只判占位标记与逗号串形态。
 */
export function cleanGroupLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim();
  if (!label) return null;
  if (PLACEHOLDER_MARKERS.some((m) => label.includes(m))) return null;
  if (label.includes(",") && isDirtyDeptCode(label)) return null;
  return label;
}
