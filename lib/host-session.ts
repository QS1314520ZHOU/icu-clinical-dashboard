/**
 * 宿主授权后端边界（服务端）：前端隐藏按钮/前端 role 声明不是授权。
 *
 * 口径：
 * - DEMO：模拟宿主上下文由服务端按预设解析（cookie/header 选预设），明确标 DEMO；
 *   预设只在演示模式有效，真实模式一律忽略。
 * - 真实模式：受保护读写必须携带宿主授权令牌（请求头 x-host-grant-token，不进 URL），
 *   并由本服务向宿主校验接口（HOST_AUTH_VERIFY_URL）服务端逐请求验证后（不缓存），
 *   按验证返回的权限/科室/患者/stay 范围放行。校验接口未配置/未接通时拒绝并明示，
 *   不凭前端 postMessage 声明放行，不发明身份体系。
 * - DASHBOARD_MUTATION_TOKEN 是叠加的写守卫（见 lib/api-helpers.ts），
 *   不是用户体系、不能替代宿主授权验证。
 * - GET 科室范围：资源科室由服务端配置/适配器决定（CLINICAL_DEPT_CODE），
 *   必须与宿主授权范围真比较；前端 deptCode 参数不是授权依据，
 *   携带时必须与授权范围一致，省略也不能绕过。资源科室未知时拒绝，
 *   不默认读取全部患者数据。患者/stay 限定授权只许对应资源，
 *   列表按范围过滤，科室聚合对患者限定授权拒绝。
 */
import { dataMode, timeoutEnvMs } from "./datasource";
import { isDirtyDeptCode } from "./dept-code";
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
    if (url.username || url.password) return null;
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
      "宿主授权校验未接通（HOST_AUTH_VERIFY_URL 未配置），真实模式拒绝访问受保护数据");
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
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    return fail(502, "host_auth_verify_failed", "宿主授权校验服务不可用，拒绝访问");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401 || response.status === 403) {
    return fail(401, "host_auth_invalid", "宿主授权令牌无效或已过期");
  }
  if (!response.ok) {
    return fail(502, "host_auth_verify_failed",
      `宿主授权校验服务返回 ${response.status}，拒绝访问`);
  }
  // 响应体上限：校验接口被劫持/配错时不把大体积响应读进内存
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 64 * 1024) {
    return fail(502, "host_auth_verify_failed", "宿主授权校验响应过大，拒绝访问");
  }
  let body: unknown;
  try {
    const text = await response.text();
    if (text.length > 64 * 1024) {
      return fail(502, "host_auth_verify_failed", "宿主授权校验响应过大，拒绝访问");
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return fail(502, "host_auth_verify_failed", "宿主授权校验响应不是合法 JSON");
  }
  // 严格结构：未知字段、空权限/空科室、脏科室、超长标签、非法
  // expiresAt 类型一律拒绝，不靠归一化把配错的响应洗成可用授权
  const ALLOWED_KEYS = new Set([
    "permissions", "deptCodes", "patientId", "stayId",
    "subjectLabel", "roleLabel", "expiresAt",
  ]);
  const optId = (v: unknown) => v === undefined || v === null
    || (typeof v === "string" && v.trim().length > 0 && v.length <= 128);
  const optLabel = (v: unknown) => v === undefined || v === null
    || (typeof v === "string" && v.length <= 64);
  if (!isRecord(body)
    || Object.keys(body).some((k) => !ALLOWED_KEYS.has(k))
    || !Array.isArray(body.permissions)
    || body.permissions.length === 0 || body.permissions.length > HOST_PERMISSIONS.length
    || !body.permissions.every(
      (p) => typeof p === "string" && (HOST_PERMISSIONS as string[]).includes(p))
    || new Set(body.permissions).size !== body.permissions.length
    || !Array.isArray(body.deptCodes)
    || body.deptCodes.length === 0 || body.deptCodes.length > 64
    || !body.deptCodes.every(
      (d) => typeof d === "string" && d.trim().length > 0 && d.length <= 32
        && !isDirtyDeptCode(d))
    || new Set(body.deptCodes).size !== body.deptCodes.length
    || !optId(body.patientId) || !optId(body.stayId)
    || !optLabel(body.subjectLabel) || !optLabel(body.roleLabel)
    || (body.expiresAt !== undefined && body.expiresAt !== null
      && typeof body.expiresAt !== "string")) {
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
      "宿主授权未初始化：真实模式须经 ICU 宿主进入并提供可验证授权");
  }
  if (grantToken.length > 4096) {
    return fail(401, "host_auth_invalid", "宿主授权令牌不合法");
  }
  return verifyHostGrant(grantToken, fetchFn);
}

/** 资源科室：DEMO 模拟宿主范围为 ICU；真实模式认服务端配置，未配置为未知 */
export function resourceDeptCode(): string | null {
  const mode = dataMode();
  if (mode === "demo") return "ICU";
  if (mode === "real") {
    const code = process.env.CLINICAL_DEPT_CODE?.trim() || null;
    return code && !isDirtyDeptCode(code) ? code : null;
  }
  return null;
}

export interface AuthorizeHostOptions {
  /** 资源科室；缺省用 resourceDeptCode()，显式 null 表示未知科室（拒绝） */
  deptCode?: string | null;
  /** 写操作；缺省按权限名推断。未知科室读写均拒绝 */
  write?: boolean;
  fetchFn?: typeof fetch;
  /** 资源患者 id（单患者接口传入）；与宿主限定患者真比较 */
  patientId?: string;
  /** 资源 stay id（请求指定时传入）；与宿主限定 stay 真比较 */
  stayId?: string;
  /** 科室聚合接口：患者限定授权不得读取全科聚合 */
  aggregate?: boolean;
}

/**
 * 患者/stay 范围校验：宿主授权限定患者时只许该患者，限定 stay 时
 * 只许该 stay。前端传来的 patientId/stayId 是资源标识、不是授权依据，
 * 必须与服务端验证得到的授权范围比较。
 */
export function patientScopeAccess(
  context: HostAuthorizationContext,
  patientId: string,
  stayId?: string | null,
): { allowed: boolean; reason: string } {
  if (context.patientId && context.patientId !== patientId) {
    return { allowed: false, reason: "宿主授权仅限指定患者，不能访问其他患者" };
  }
  if (context.stayId && stayId && context.stayId !== stayId) {
    return { allowed: false, reason: "宿主授权仅限指定住院记录，不能访问其他住院记录" };
  }
  return { allowed: true, reason: "患者在宿主授权范围内" };
}

/** 列表过滤：资源是否落在宿主患者/stay 授权范围内 */
export function inPatientScope(
  context: HostAuthorizationContext,
  patientId: string,
  stayId?: string | null,
): boolean {
  return patientScopeAccess(context, patientId, stayId).allowed
    && (!context.stayId || stayId === context.stayId);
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
    return fail(401, "host_auth_expired", "宿主会话已过期，拒绝访问");
  }
  if (!hasHostPermission(context, permission)) {
    return fail(403, "host_permission_denied",
      `宿主未授予「${permission}」权限`);
  }
  const write = opts.write ?? (permission.endsWith(":write") || permission === "agent:use");
  const params = new URL(request.url).searchParams;
  // 令牌只认请求头：出现在 URL 中一律拒绝（防日志/历史泄露与误用）
  if (params.has(HOST_GRANT_HEADER) || params.has("grantToken")) {
    return fail(400, "host_token_in_url", "宿主授权令牌禁止放在 URL 中，须经请求头传递");
  }
  const queryDept = params.get("deptCode");
  if (queryDept) {
    const decision = departmentAccess(context, queryDept, { write });
    if (!decision.allowed) {
      return fail(403, "host_department_denied", decision.reason);
    }
  }
  // 无 deptCode 参数也必须按资源科室与授权范围判断，省略不能绕过；
  // 资源科室未知（真实模式未配置 CLINICAL_DEPT_CODE）拒绝，不默认全科可读
  const deptCode = opts.deptCode === undefined ? resourceDeptCode() : opts.deptCode;
  const decision = departmentAccess(context, deptCode, { write });
  if (!decision.allowed) {
    return fail(403, "host_department_denied", decision.reason);
  }
  if (opts.aggregate && (context.patientId || context.stayId)) {
    return fail(403, "host_patient_scope_denied",
      "宿主授权仅限指定患者/住院记录，不能读取科室聚合数据");
  }
  if (opts.patientId !== undefined) {
    const scope = patientScopeAccess(context, opts.patientId, opts.stayId);
    if (!scope.allowed) {
      return fail(403, "host_patient_scope_denied", scope.reason);
    }
  } else if (opts.stayId !== undefined && context.stayId
    && context.stayId !== opts.stayId) {
    return fail(403, "host_patient_scope_denied",
      "宿主授权仅限指定住院记录，不能访问其他住院记录");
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
