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

/** 检索词类参数永不保留/入 URL（隐私与分享链接安全） */
export const SEARCH_PARAM_KEYS = ["q", "search", "keyword", "question", "query"];

/**
 * 构造保留参数的链接：导航保留 patient/embed/stay；
 * 患者切换保留筛选与 embed、丢 stay/alertId（属旧患者）。
 */
export function preservedHref(
  basePath: string,
  currentSearch: string,
  options: {
    preserve: readonly string[];
    overrides?: Record<string, string | null>;
  },
): string {
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams();
  for (const key of options.preserve) {
    if (SEARCH_PARAM_KEYS.includes(key)) continue;
    const value = current.get(key);
    if (value) next.set(key, value);
  }
  for (const [key, value] of Object.entries(options.overrides ?? {})) {
    if (value === null || value === "") next.delete(key);
    else next.set(key, value);
  }
  const query = next.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** 当前 URL 中可保留的筛选参数键（排除检索词与患者专属参数） */
export function preservableFilterKeys(currentSearch: string): string[] {
  const drop = new Set([...SEARCH_PARAM_KEYS, "patient", "stay", "alertId"]);
  return [...new URLSearchParams(currentSearch).keys()]
    .filter((key) => !drop.has(key));
}
