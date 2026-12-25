import { NextResponse } from "next/server";
import { DatasourceUnavailableError } from "./datasource";
import { MongoConfigError, MongoUnavailableError } from "./mongo";
import { MongoConcurrencyError, MongoMirrorError } from "./mongo-repository";
import { IdentityConflictError } from "./identity";
import type { HostAuthorizationContext, HostPermission } from "./host-bridge";
import {
  authorizeHostRequest, patientScopeAccess, type AuthorizeHostOptions,
} from "./host-session";

export function badRequest(message: string) {
  return NextResponse.json({ error: message, code: "bad_request" }, { status: 400 });
}

export function jsonError(message: string, status: number, code: string) {
  return NextResponse.json({ error: message, code }, { status });
}

/** 未知 query 参数显式 400，防拼写错误静默落默认值 */
export function unknownParams(params: URLSearchParams, allowed: string[]): string | null {
  for (const key of params.keys()) {
    if (!allowed.includes(key)) return key;
  }
  return null;
}

export function parseHour(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 24 * 30) return null;
  return value;
}

export function parseAsOf(raw: string | null): Date | null | "invalid" {
  if (raw === null) return null;
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return "invalid";
  return new Date(time);
}

export function parsePage(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 100000) return null;
  return value;
}

export function handleAdapterError(error: unknown) {
  if (error instanceof DatasourceUnavailableError) {
    return NextResponse.json(
      { error: error.message, code: "datasource_unavailable", datasource: error.status },
      { status: error.httpStatus },
    );
  }
  if (error instanceof IdentityConflictError) {
    return NextResponse.json(
      { error: error.message, code: "identity_conflict" }, { status: 502 },
    );
  }
  if (error instanceof MongoConcurrencyError) {
    return NextResponse.json(
      { error: error.message, code: "version_conflict" }, { status: 409 },
    );
  }
  if (
    error instanceof MongoUnavailableError
    || error instanceof MongoConfigError
    || error instanceof MongoMirrorError
  ) {
    return NextResponse.json(
      { error: error.message, code: "database_unavailable" }, { status: 503 },
    );
  }
  // 上游数据/信封/映射等未知异常统一 JSON，不回 Next 默认 HTML 500
  const message = error instanceof Error ? error.message : "服务内部错误";
  return NextResponse.json(
    { error: message, code: "upstream_or_internal_error" }, { status: 502 },
  );
}

/**
 * 写操作令牌守卫（叠加层）：配置 DASHBOARD_MUTATION_TOKEN 后，
 * PATCH/POST 必须携带 x-dashboard-token 头。
 * 定位：部署侧写保护，不是用户体系、不是身份认证，不能替代宿主授权验证；
 * 与宿主授权（writeGuard）叠加，两者都须通过。
 */
export function mutationGuard(request: Request): NextResponse | null {
  const token = process.env.DASHBOARD_MUTATION_TOKEN?.trim();
  if (!token) return null;
  if (request.headers.get("x-dashboard-token") === token) return null;
  return NextResponse.json(
    { error: "写操作未授权：缺少或错误的 x-dashboard-token", code: "unauthorized" },
    { status: 401 },
  );
}

/**
 * 写操作后端授权守卫：mutation token（配置时）+ 宿主授权上下文
 * （DEMO 模拟宿主预设 / 真实模式后端验证宿主令牌）+ 权限 + 科室范围。
 * 前端隐藏按钮或前端声明的 role 不构成授权；未通过返回错误响应，
 * 通过返回 { context } 供审计（操作者标识取宿主透传展示名）。
 */
export async function writeGuard(
  request: Request, permission: HostPermission,
  opts: AuthorizeHostOptions = {},
): Promise<NextResponse | { context: HostAuthorizationContext }> {
  const mutation = mutationGuard(request);
  if (mutation) return mutation;
  const result = await authorizeHostRequest(request, permission, opts);
  if (result.error) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.code },
      { status: result.error.status },
    );
  }
  return { context: result.context };
}

/**
 * 受保护只读接口后端授权守卫：宿主授权上下文（DEMO 模拟宿主预设 /
 * 真实模式逐请求后端验证宿主令牌）+ 权限 + 科室范围 + 患者/stay 范围。
 * 校验在服务端完成，前端隐藏入口或声明 role 不构成授权；
 * 未通过返回错误响应，通过返回 { context } 供列表按范围过滤。
 */
export async function readGuard(
  request: Request, permission: HostPermission,
  opts: AuthorizeHostOptions = {},
): Promise<NextResponse | { context: HostAuthorizationContext }> {
  const result = await authorizeHostRequest(request, permission, opts);
  if (result.error) {
    return NextResponse.json(
      { error: result.error.message, code: result.error.code },
      { status: result.error.status },
    );
  }
  return { context: result.context };
}

/**
 * 资源加载后的患者/stay 范围复核（如实际 stay 与授权限定不一致）。
 * 返回错误响应表示拒绝，null 表示放行。
 */
export function scopeGuard(
  context: HostAuthorizationContext,
  patientId: string,
  stayId?: string | null,
): NextResponse | null {
  const scope = patientScopeAccess(context, patientId, stayId);
  if (scope.allowed && (!context.stayId || !stayId || context.stayId === stayId)) {
    return null;
  }
  return NextResponse.json(
    { error: scope.reason, code: "host_patient_scope_denied" },
    { status: 403 },
  );
}
