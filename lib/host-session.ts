/**
 * 宿主授权后端边界（服务端）：前端隐藏按钮/前端 role 声明不是授权。
 *
 * 口径：
 * - DEMO：模拟宿主上下文由服务端按预设解析（cookie/header 选预设），明确标 DEMO；
 *   预设只在演示模式有效，真实模式一律忽略。
 * - 真实模式：写操作必须携带宿主授权令牌（请求头 x-host-grant-token，不进 URL），
 *   并由本服务向宿主校验接口（HOST_AUTH_VERIFY_URL）服务端验证后，
 *   按验证返回的权限/科室范围放行。校验接口未配置/未接通时写操作拒绝并明示，
 *   不凭前端 postMessage 声明放行，不发明身份体系。
 * - DASHBOARD_MUTATION_TOKEN 是叠加的写守卫（见 lib/api-helpers.ts），
 *   不是用户体系、不能替代宿主授权验证。
 * - GET 科室范围：本系统接口不接受前端 deptCode 参数改范围（科室由服务端
 *   CLINICAL_DEPT_CODE 配置）；若请求携带 deptCode，必须与授权范围一致。
 */
import { dataMode, timeoutEnvMs } from "./datasource";
import {
  DEMO_HOST_COOKIE, DEMO_HOST_DEFAULT_PRESET, DEMO_HOST_HEADER,
  HOST_GRANT_HEADER, HOST_PERMISSIONS, demoHostContext, demoHostPreset,
  departmentAccess, effectiveHostContext, hasHostPermission,
  parseAllowedOrigins, uninitializedHostContext,
  type HostAuthorizationContext, type HostPermission,
} from "./host-bridge";

export interface HostAuthError { status: number; code: string; message: string }
export type HostContextResult =
  | { context: HostAuthorizationContext; error?: undefined }
  | { context?: undefined; error: HostAuthError };

const fail = (status: number, code: string, message: string): HostContextResult =>
  ({ error: { status, code, message } });

export function allowedHostOrigins(): string[] {
  return parseAllowedOrigins(process.env.HOST_ALLOWED_ORIGINS);
}

export function hostVerifyUrl(): string | null {
  const raw = process.env.HOST_AUTH_VERIFY_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  } catch { return null; }
  return raw;
}

export function hostVerifyConfigured(): boolean {
  return hostVerifyUrl() !== null;
}

function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      try { return decodeURIComponent(rest.join("=")); } catch { return rest.join("="); }
    }
  }
  return null;
}

/**
 * DEMO 模拟宿主上下文：header（供测试）优先于 cookie（模拟宿主面板），
 * 未指定用默认预设；指定了不存在的预设明确拒绝，不静默落默认授权。
 */
export function resolveDemoHostContext(request: Request): HostContextResult {
  const specified = request.headers.get(DEMO_HOST_HEADER)?.trim()
    || cookieValue(request, DEMO_HOST_COOKIE);
  const preset = demoHostPreset(specified ?? DEMO_HOST_DEFAULT_PRESET);
  if (!preset) {
    return fail(400, "demo_host_preset_invalid", "DEMO 模拟宿主预设不存在");
  }
  return { context: demoHostContext(preset) };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 向宿主校验接口验证授权令牌（服务端到服务端）。
 * 契约：POST {grantToken} → 200 {permissions, deptCodes, patientId?, stayId?,
 * subjectLabel?, roleLabel?, expiresAt?}；非 200 视为令牌无效。
 * 响应字段严格校验，权限只认已知能力名，过期令牌拒绝。
 */
export async function verifyHostGrant(
  grantToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<HostContextResult> {
  const url = hostVerifyUrl();
  if (!url) {
    return fail(403, "host_auth_not_configured",
      "宿主授权校验未接通（HOST_AUTH_VERIFY_URL 未配置），真实模式写操作拒绝");
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(), timeoutEnvMs("HOST_AUTH_VERIFY_TIMEOUT_MS", 5000));
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.HOST_AUTH_VERIFY_TOKEN?.trim()
          ? { Authorization: `Bearer ${process.env.HOST_AUTH_VERIFY_TOKEN.trim()}` }
          : {}),
      },
      body: JSON.stringify({ grantToken }),
      signal: controller.signal,
    });
  } catch {
    return fail(502, "host_auth_verify_failed", "宿主授权校验服务不可用，写操作拒绝");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401 || response.status === 403) {
    return fail(401, "host_auth_invalid", "宿主授权令牌无效或已过期");
  }
  if (!response.ok) {
    return fail(502, "host_auth_verify_failed",
      `宿主授权校验服务返回 ${response.status}，写操作拒绝`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fail(502, "host_auth_verify_failed", "宿主授权校验响应不是合法 JSON");
  }
  if (!isRecord(body) || !Array.isArray(body.permissions)
    || !body.permissions.every(
      (p) => (HOST_PERMISSIONS as string[]).includes(p as string))
    || !Array.isArray(body.deptCodes)
    || !body.deptCodes.every((d) => typeof d === "string" && d.length <= 32)) {
    return fail(502, "host_auth_verify_failed", "宿主授权校验响应结构不合法");
  }
  const expiresAt = typeof body.expiresAt === "string" ? body.expiresAt : null;
  if (expiresAt && (!Number.isFinite(Date.parse(expiresAt))
    || Date.parse(expiresAt) <= Date.now())) {
    return fail(401, "host_auth_invalid", "宿主授权已过期");
  }
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    context: {
      state: "authorized", source: "host", demo: false,
      permissions: [...new Set(body.permissions)] as HostPermission[],
      deptCodes: [...new Set(body.deptCodes)] as string[],
      patientId: str(body.patientId), stayId: str(body.stayId),
      subjectLabel: str(body.subjectLabel), roleLabel: str(body.roleLabel),
      expiresAt, verifiedByBackend: true,
    },
  };
}

/** 解析请求对应的宿主授权上下文（DEMO 模拟宿主 / 真实后端验证） */
export async function resolveRequestHostContext(
  request: Request, fetchFn: typeof fetch = fetch,
): Promise<HostContextResult> {
  const mode = dataMode();
  if (mode === "invalid") {
    return fail(503, "datasource_invalid", "数据源配置错误：DATA_MODE 只能是 demo 或 real");
  }
  if (mode === "demo") return resolveDemoHostContext(request);
  const grantToken = request.headers.get(HOST_GRANT_HEADER)?.trim();
  if (!grantToken) {
    return fail(401, "host_auth_required",
      "宿主授权未初始化：真实模式须经 ICU 宿主进入并提供可验证授权，写操作拒绝");
  }
  return verifyHostGrant(grantToken, fetchFn);
}

/** 资源科室：DEMO 模拟宿主范围为 ICU；真实模式认服务端配置，未配置为未知 */
export function resourceDeptCode(): string | null {
  const mode = dataMode();
  if (mode === "demo") return "ICU";
  if (mode === "real") return process.env.CLINICAL_DEPT_CODE?.trim() || null;
  return null;
}

export interface AuthorizeHostOptions {
  /** 资源科室；缺省用 resourceDeptCode()，显式 null 表示未知科室 */
  deptCode?: string | null;
  /** 写操作（未知科室不默认放行）；缺省按权限名推断 */
  write?: boolean;
  fetchFn?: typeof fetch;
}

/**
 * 后端授权校验：上下文解析 + 权限 + 科室范围。
 * 请求若携带 deptCode 查询参数，必须与授权范围一致，改参数不能越权。
 */
export async function authorizeHostRequest(
  request: Request, permission: HostPermission, opts: AuthorizeHostOptions = {},
): Promise<HostContextResult> {
  const resolved = await resolveRequestHostContext(request, opts.fetchFn);
  if (resolved.error) return resolved;
  const context = effectiveHostContext(resolved.context);
  if (context.state === "expired") {
    return fail(401, "host_auth_expired", "宿主会话已过期，写操作拒绝");
  }
  if (!hasHostPermission(context, permission)) {
    return fail(403, "host_permission_denied",
      `宿主未授予「${permission}」权限`);
  }
  const write = opts.write ?? (permission.endsWith(":write") || permission === "agent:use");
  const queryDept = new URL(request.url).searchParams.get("deptCode");
  if (queryDept) {
    const decision = departmentAccess(context, queryDept, { write });
    if (!decision.allowed) {
      return fail(403, "host_department_denied", decision.reason);
    }
  }
  const deptCode = opts.deptCode === undefined ? resourceDeptCode() : opts.deptCode;
  const decision = departmentAccess(context, deptCode, { write });
  if (!decision.allowed) {
    return fail(403, "host_department_denied", decision.reason);
  }
  return { context };
}

/** 会话状态（供 /api/host/session 与顶栏）：不回显令牌与校验地址 */
export async function hostSessionStatus(request: Request) {
  const mode = dataMode();
  const base = {
    mode,
    allowedOriginsConfigured: allowedHostOrigins().length > 0,
    verifyConfigured: hostVerifyConfigured(),
  };
  if (mode === "demo") {
    const resolved = resolveDemoHostContext(request);
    return {
      ...base,
      context: resolved.context ?? null,
      error: resolved.error ?? null,
    };
  }
  if (mode === "real" && request.headers.get(HOST_GRANT_HEADER)?.trim()) {
    const resolved = await resolveRequestHostContext(request);
    return {
      ...base,
      context: resolved.context ?? null,
      error: resolved.error ?? null,
    };
  }
  return {
    ...base,
    context: mode === "real" ? uninitializedHostContext() : null,
    error: mode === "invalid"
      ? { status: 503, code: "datasource_invalid", message: "数据源配置错误" }
      : null,
  };
}
