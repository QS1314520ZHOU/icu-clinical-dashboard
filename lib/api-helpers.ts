import { NextResponse } from "next/server";
import { DatasourceUnavailableError } from "./datasource";
import { MongoConfigError, MongoUnavailableError } from "./mongo";
import { MongoConcurrencyError, MongoMirrorError } from "./mongo-repository";
import { IdentityConflictError } from "./identity";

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
 * 写操作框架守卫：配置 DASHBOARD_MUTATION_TOKEN 后，
 * PATCH/POST 必须携带 x-dashboard-token 头；未配置时演示可操作。
 * 正式统一认证（SSO/角色/科室权限）属第三阶段联调，不在此冒充。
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
