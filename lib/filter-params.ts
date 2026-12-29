/**
 * 筛选条件 URL 同步的纯逻辑：只读写本页声明的筛选参数，
 * 保留 patient/embed/tab 等既有参数；默认值不写进 URL，
 * 刷新/分享链接后筛选状态可恢复。非法值回退默认值，不猜。
 */
export type FilterSpec = Record<string, { defaultValue: string; allowed?: readonly string[] }>;

export function parseFilterParams(
  search: string, spec: FilterSpec,
): Record<string, string> {
  const params = new URLSearchParams(search);
  const out: Record<string, string> = {};
  for (const [key, rule] of Object.entries(spec)) {
    const raw = params.get(key);
    out[key] = raw !== null && (!rule.allowed || rule.allowed.includes(raw))
      ? raw : rule.defaultValue;
  }
  return out;
}

export function applyFilterParams(
  href: string, spec: FilterSpec, values: Record<string, string>,
): string {
  const url = new URL(href);
  for (const [key, rule] of Object.entries(spec)) {
    const value = values[key] ?? rule.defaultValue;
    if (value === rule.defaultValue || value === "") url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return url.toString();
}

export function countActiveFilters(
  spec: FilterSpec, values: Record<string, string>,
): number {
  return Object.entries(spec)
    .filter(([key, rule]) => (values[key] ?? rule.defaultValue) !== rule.defaultValue)
    .length;
}
