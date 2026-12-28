/**
 * iframe 单页嵌入模式判定（纯逻辑）：
 * - URL 显式 embed=1 开、embed=0 关，随 URL 变化即时生效；
 * - URL 未带 embed 时沿用本次页面会话已确认状态，站内跳转（链接不带
 *   embed 参数）不丢失嵌入形态；新会话无记录默认不嵌入。
 * 隐藏 chrome 不是授权，宿主授权流程不变。
 */
export function resolveEmbedMode(
  search: string,
  stored: string | null,
): boolean {
  const embed = new URLSearchParams(search).get("embed");
  if (embed === "1") return true;
  if (embed === "0") return false;
  return stored === "1";
}
