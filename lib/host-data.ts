/**
 * 宿主授权后客户端数据加载（纯逻辑，可测）：
 * 页面 SSR 只输出骨架，患者数据只能在宿主授权成功后经受保护 API 加载。
 * 授权上下文变化（过期/撤销/科室切换）时旧请求作废、旧数据立即不可见，
 * 令牌只走 x-host-grant-token 请求头，不进 URL/HTML/浏览器持久化存储，
 * 患者数据请求一律 cache:"no-store"，不跨授权上下文共享缓存。
 */
import {
  HOST_GRANT_HEADER, effectiveHostContext,
  type HostAuthorizationContext, type HostPermission,
} from "./host-bridge";

/** 授权指纹：任一授权要素变化都视为新授权上下文，旧数据不得残留 */
export function authFingerprint(
  context: HostAuthorizationContext, grantToken: string | null,
): string {
  const c = effectiveHostContext(context);
  // 令牌续期/过期时刻变化不改变权限范围，不触发全量重拉与整树重挂；
  // 真过期由 effectiveHostContext 的 state=expired 体现，仍会清数据。
  void grantToken;
  return [
    c.state, c.source, c.demo ? "demo" : "real",
    [...c.permissions].sort().join(","),
    [...c.deptCodes].sort().join(","),
    c.patientId ?? "", c.stayId ?? "",
  ].join("|");
}

/** 前端是否可发起受保护数据请求（界面门控；后端仍逐请求校验） */
export function canLoadHostData(
  context: HostAuthorizationContext, permission: HostPermission,
  now = Date.now(),
): boolean {
  const c = effectiveHostContext(context, now);
  return (c.state === "authorized" || c.state === "legacy-context")
    && c.permissions.includes(permission);
}

export function hostDataDeniedReason(
  context: HostAuthorizationContext, permission: HostPermission,
  now = Date.now(),
): string {
  const c = effectiveHostContext(context, now);
  if (c.state === "expired") return "宿主会话已过期，患者数据已清空，请在宿主重新进入";
  if (c.state === "uninitialized") {
    return c.demo
      ? "DEMO 模拟宿主未初始化"
      : "等待宿主授权初始化，未授权不加载患者数据";
  }
  if (!c.permissions.includes(permission)) {
    return "宿主未授予该页面数据查看权限";
  }
  return "宿主已授权";
}

/**
 * 数据加载代次守卫：每次授权/参数变化 begin() 递增代次，
 * 旧代次响应（撤销前发出、科室切换前发出）一律不得回写页面状态。
 */
export class LoadGuard {
  private generation = 0;
  begin(): number {
    this.generation += 1;
    return this.generation;
  }
  invalidate(): void {
    this.generation += 1;
  }
  isCurrent(generation: number): boolean {
    return generation === this.generation;
  }
}

export class HostDataError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** 后端错误响应体（如质控未接通的 mode/error），不含令牌 */
  readonly body: Record<string, unknown> | null;
  constructor(
    message: string, status: number, code: string | null = null,
    body: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = "HostDataError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface HostFetchOptions {
  grantToken: string | null;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  method?: string;
  body?: unknown;
}

/**
 * 受保护 API 请求：令牌只放请求头，禁止缓存共享。
 * 非 2xx 抛 HostDataError（携带后端中文错误），调用方不得保留旧数据冒充。
 */
export async function hostFetchJson<T = unknown>(
  path: string, opts: HostFetchOptions,
): Promise<T> {
  const fetchFn = opts.fetchFn ?? fetch;
  // 本系统 API 挂起时不无限加载：30s 超时与调用方取消信号合并
  const timeout = AbortSignal.timeout(30_000);
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetchFn(path, {
    method: opts.method ?? "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.grantToken ? { [HOST_GRANT_HEADER]: opts.grantToken } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = await res.json().catch(() => null) as
    | { error?: string; code?: string } | null;
  if (!res.ok) {
    throw new HostDataError(
      body?.error ?? `数据加载失败（${res.status}）`,
      res.status, body?.code ?? null,
      body as Record<string, unknown> | null,
    );
  }
  if (body === null || typeof body !== "object") {
    throw new HostDataError("数据响应格式异常，请重试", 502, "bad_response");
  }
  return body as T;
}
