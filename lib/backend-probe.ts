/**
 * Java 后端进程探活（单包两进程健康检查）。
 *
 * 验身份口径（防探活假健康）：sepsis-java 探
 * GET /api/v1/system/health，须 200 且响应为 JSON envelope
 * （code="OK" 或含 data 字段）才算 reachable；401/403 单列
 * auth-failed（进程在但令牌不对，真实模式不得启用）；404/5xx/
 * 非 JSON/重定向一律 unreachable——端口上是别的服务或错误路径
 * 不能冒充 Java 健康。其它 kind 无健康接口，探根路径只证明
 * 有 HTTP 服务响应，detail 明示未验身份。
 * 只报状态，不回显地址/令牌/响应体。
 */
export interface BackendProbe {
  state: "not-configured" | "reachable" | "auth-failed" | "unreachable";
  detail: string;
}

type FetchFn = typeof fetch;

const MAX_PROBE_BODY = 64 * 1024;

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
    if (url.username || url.password) throw new Error("userinfo");
  } catch {
    return { state: "unreachable", detail: "Java 后端地址不合法，无法探活" };
  }
  const kind = (env.CLINICAL_API_KIND ?? "clinical").trim();
  const path = kind === "sepsis-java" ? "/api/v1/system/health" : "/";
  const timeoutMs = Math.min(
    Math.max(Number(env.CLINICAL_API_TIMEOUT_MS) || 3000, 500), 8000);
  let res: Response;
  try {
    res = await fetchFn(`${raw.replace(/\/+$/, "")}${path}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: env.CLINICAL_API_TOKEN?.trim()
        ? { authorization: `Bearer ${env.CLINICAL_API_TOKEN.trim()}` } : undefined,
    });
  } catch {
    return { state: "unreachable", detail: "Java 后端连不上（进程未启动、端口不通或发生重定向）" };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      state: "auth-failed",
      detail: "Java 进程可达，但鉴权未通过（CLINICAL_API_TOKEN 待核对，真实模式禁止启用）",
    };
  }
  if (kind !== "sepsis-java") {
    return res.status >= 200 && res.status < 400
      ? { state: "reachable", detail: "后端 HTTP 服务可达（该类型无健康接口，未验身份）" }
      : { state: "unreachable", detail: `后端探活返回异常状态 ${res.status}，不按健康处理` };
  }
  if (res.status !== 200) {
    return {
      state: "unreachable",
      detail: `Java 健康接口返回异常状态 ${res.status}，不按健康处理（端口上可能不是本服务）`,
    };
  }
  let body: unknown;
  try {
    const text = await res.text();
    body = JSON.parse(text.length > MAX_PROBE_BODY ? text.slice(0, MAX_PROBE_BODY) : text);
  } catch {
    return {
      state: "unreachable",
      detail: "Java 健康接口响应不是预期 JSON，身份未验证，不按健康处理",
    };
  }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : null;
  if (!record || !(record.code === "OK" || "data" in record)) {
    return {
      state: "unreachable",
      detail: "Java 健康接口响应不符合预期结构，身份未验证，不按健康处理",
    };
  }
  return { state: "reachable", detail: "Java 后端健康接口验身份通过" };
}
