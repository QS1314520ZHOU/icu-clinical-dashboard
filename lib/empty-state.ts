/**
 * 空状态/错误态文案口径（纯逻辑，可测）：
 * 区分无数据 / 数据缺失不可评估 / 未开通未接入 / 接口失败 / 不存在，
 * 用户可见文案只出中文人话，不直出英文报错、字段名、环境变量名与状态码。
 * 缺失不显正常：缺失类文案必须明示不按正常处理。
 */

export type EmptyKind =
  | "empty" // 无数据：查过，确实没有（如筛选无结果、暂无预警）
  | "missing" // 缺失/不可评估：本应有但没采到或算不出，不算正常
  | "unavailable" // 未开通/未接入：功能或接口尚未接通
  | "error" // 接口失败：请求出错，可重试
  | "not-found" // 页面/患者不存在
  | "loading"; // 加载中

/** 临床通用缩略语白名单：这些不是字段名，允许出现在人话文案里 */
const ALLOWED_TOKENS =
  /\b(?:AI|SOFA|qSOFA|MAP|SpO2|Bundle|ICU-05|mmHg|mmol|CRRT|ECMO)\b/g;

/**
 * 把后端/浏览器原始错误转成人话：
 * - 去掉尾部状态码「（503）」；
 * - 「未配置 XXX_YYY」类环境变量名去掉，只留「尚未配置」；
 * - 仍含英文单词/字段名（camelCase、snake_case）或为空时，用 fallback，
 *   不把原始报错直出给医护。
 */
export function humanizeErrorText(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (!raw) return fallback;
  let text = raw.trim();
  if (!text) return fallback;
  // 尾部状态码不给医护看
  text = text.replace(/[（(]\s*\d{3}\s*[）)]\s*$/, "").trim();
  // 环境变量名（全大写下划线）去掉：未配置 QUALITY_API_BASE_URL → 尚未配置
  text = text.replace(/未配置\s*[A-Z][A-Z0-9_]*\s*/g, "尚未配置");
  text = text.replace(/[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\s*/g, "");
  text = text.replace(/\s{2,}/g, " ").replace(/^[，,、；;：:\s]+/, "").trim();
  if (!text) return fallback;
  // 白名单外仍有英文单词或字段名式标识 → 整句不可信，用人话兜底
  const rest = text.replace(ALLOWED_TOKENS, "").replace(/SpO₂/g, "");
  if (/[A-Za-z]{2,}/.test(rest)) return fallback;
  if (/null|undefined|NaN/.test(text)) return fallback;
  return text;
}

/** 按接口状态归类错误态：未授权/未开通/不存在与普通失败分开说 */
export function classifyLoadError(status: number): {
  kind: EmptyKind; title: string; detail: string;
} {
  if (status === 401 || status === 403) {
    return {
      kind: "unavailable",
      title: "暂无查看权限",
      detail: "宿主未授予该页面数据查看权限，请在宿主重新进入或联系管理员开通。",
    };
  }
  if (status === 404) {
    return {
      kind: "not-found",
      title: "页面或患者不存在",
      detail: "该内容不存在或已不在当前科室范围，请返回总览重新选择。",
    };
  }
  if (status === 503) {
    return {
      kind: "unavailable",
      title: "数据服务未接通",
      detail: "该数据服务尚未接通，暂无数据可显示，不按正常处理。",
    };
  }
  return {
    kind: "error",
    title: "数据加载失败",
    detail: "接口请求失败，暂无数据可显示，不按正常处理。请重试，仍失败请联系管理员。",
  };
}
