/**
 * Java 后端进程探活（单包两进程健康检查）。
 * 只报可达状态，不回显地址/令牌/响应体；任何 HTTP 响应（含 401）
 * 都证明 Java 进程在监听，鉴权是否通过由逐域联调状态另行反映。
 */
export interface BackendProbe {
  /** not-configured=未配地址；reachable=进程可达；unreachable=连不上 */
  state: "not-configured" | "reachable" | "unreachable";
  detail: string;
}

type FetchFn = typeof fetch;

export async function probeJavaBackend(
  env: Record<string, string | undefined> = process.env,
  fetchFn: FetchFn = fetch,
): Promise<BackendProbe> {
  const raw = env.CLINICAL_API_BASE_URL?.trim();
  if (!raw) return { state: "not-configured", detail: "未配置 Java 后端地址，未探活" };
  let url: URL;
  try {
    url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("scheme");
  } catch {
    return { state: "unreachable", detail: "Java 后端地址不合法，无法探活" };
  }
  const kind = (env.CLINICAL_API_KIND ?? "clinical").trim();
  const path = kind === "sepsis-java" ? "/api/v1/system/health" : "/";
  const timeoutMs = Math.min(
    Math.max(Number(env.CLINICAL_API_TIMEOUT_MS) || 3000, 500), 8000);
  try {
    const res = await fetchFn(`${raw.replace(/\/+$/, "")}${path}`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
      headers: env.CLINICAL_API_TOKEN?.trim()
        ? { authorization: `Bearer ${env.CLINICAL_API_TOKEN.trim()}` } : undefined,
    });
    // 不读响应体，避免内部细节进入健康检查输出
    return res.status === 401 || res.status === 403
      ? { state: "reachable", detail: "Java 进程可达，但鉴权未通过（令牌待核对）" }
      : { state: "reachable", detail: "Java 进程可达" };
  } catch {
    return { state: "unreachable", detail: "Java 后端连不上（进程未启动或端口不通）" };
  }
}
