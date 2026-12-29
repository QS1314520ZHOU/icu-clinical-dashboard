import { NextResponse } from "next/server";
import { DatasourceUnavailableError } from "./datasource";
import { MongoConfigError, MongoUnavailableError } from "./mongo";
import { MongoConcurrencyError, MongoMirrorError } from "./mongo-repository";
import { IdentityConflictError } from "./identity";
import { AlertTransitionError } from "./alert-lifecycle";
import type { HostAuthorizationContext, HostPermission } from "./host-bridge";
import {
  authorizeHostRequest, patientScopeAccess, type AuthorizeHostOptions,
} from "./host-session";

/** 敏感/状态接口禁缓存头（next.config 对 /api/* 全局下发，此处供路由显式复用） */
export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export function badRequest(message: string) {
  return NextResponse.json(
    { error: message, code: "bad_request" },
    { status: 400, headers: NO_STORE_HEADERS });
}

export function jsonError(message: string, status: number, code: string) {
  return NextResponse.json(
    { error: message, code }, { status, headers: NO_STORE_HEADERS });
}

/**
 * 公开接口限流（固定窗口，进程内）：health/datasource/host-session
 * 等无需授权的状态接口防刷。IP 取代理头首段（部署在宿主/反代后时
 * 为客户端地址；直连时无头归入同一桶，限额按分钟给足正常轮询）。
 * 超限 429 + Retry-After，不泄露内部状态。
 */
const rateBuckets = new Map<string, { windowStart: number; count: number }>();

export function publicRateLimit(
  request: Request, bucket: string, limitPerMinute: number,
): NextResponse | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip")?.trim() || "direct";
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now - entry.windowStart >= 60_000) {
    rateBuckets.set(key, { windowStart: now, count: 1 });
    if (rateBuckets.size > 4096) {
      for (const [k, v] of rateBuckets) {
        if (now - v.windowStart >= 60_000) rateBuckets.delete(k);
      }
    }
    return null;
  }
  entry.count += 1;
  if (entry.count <= limitPerMinute) return null;
  const retryAfter = Math.max(1, Math.ceil((entry.windowStart + 60_000 - now) / 1000));
  return NextResponse.json(
    { error: "请求过于频繁，请稍后再试", code: "rate_limited" },
    { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(retryAfter) } },
  );
}

/** 测试隔离：清空限流桶（生产代码不调用） */
export function resetRateLimitsForTest(): void {
  rateBuckets.clear();
}

export type JsonBodyResult =
  | { body: unknown; error?: undefined }
  | { body?: undefined; error: NextResponse };

/**
 * 有界 JSON 请求体读取：先看 Content-Length，再流式累计字节数，
 * 超限 413、非法 JSON 400。禁止先全量解析再校验字段长度，
 * 防大体积请求体打满内存。空体按 {} 处理（与既有路由口径一致）。
 */
export async function readJsonBody(
  request: Request, maxBytes = 32 * 1024,
): Promise<JsonBodyResult> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { error: jsonError("请求体过大", 413, "payload_too_large") };
  }
  let text: string;
  try {
    if (!request.body) {
      text = await request.text();
      if (new TextEncoder().encode(text).length > maxBytes) {
        return { error: jsonError("请求体过大", 413, "payload_too_large") };
      }
    } else {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { error: jsonError("请求体过大", 413, "payload_too_large") };
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
      text = new TextDecoder().decode(merged);
    }
  } catch {
    return { error: badRequest("请求体读取失败") };
  }
  if (!text.trim()) return { body: {} };
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { error: badRequest("请求体不是合法 JSON") };
  }
}

/** 未知 query 参数显式 400，防拼写错误静默落默认值 */
export function unknownParams(params: URLSearchParams, allowed: string[]): string | null {
  for (const key of params.keys()) {
    if (!allowed.includes(key)) return key;
  }
  return null;
}

/** 严格非负整数解析：空串/十六进制/科学计数/正负号/小数一律非法，
 * 不让 Number() 的宽松语义把拼写错误静默落成合法值 */
function parseStrictInt(raw: string, max: number): number | null {
  if (!/^\d{1,7}$/.test(raw)) return null;
  const value = Number(raw);
  return value <= max ? value : null;
}

export function parseHour(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  return parseStrictInt(raw, 24 * 30);
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** 截面时间只认完整 ISO 8601（含时区）：日期串/自然语言日期不猜时区 */
export function parseAsOf(raw: string | null): Date | null | "invalid" {
  if (raw === null) return null;
  if (!ISO_TIME.test(raw)) return "invalid";
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return "invalid";
  // 拒绝 2026-02-31/24:00 这类被 Date 静默进位的非法日期时间
  // （含非 Z 时区偏移，逐项校验年月日与时分秒、偏移范围）
  const [y, m, day] = raw.slice(0, 10).split("-").map(Number);
  const roundtrip = new Date(Date.UTC(y, m - 1, day));
  if (roundtrip.getUTCFullYear() !== y || roundtrip.getUTCMonth() + 1 !== m
    || roundtrip.getUTCDate() !== day) return "invalid";
  const [hh, mm, ss] = raw.slice(11, 19).split(":").map(Number);
  if (hh > 23 || mm > 59 || (Number.isFinite(ss) && ss > 59)) return "invalid";
  const offset = raw.match(/([+-])(\d{2}):?(\d{2})$/);
  if (offset) {
    const oh = Number(offset[2]), om = Number(offset[3]);
    if (om > 59 || oh > 14 || (oh === 14 && om > 0)) return "invalid";
  }
  return new Date(time);
}

export function parsePage(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  return parseStrictInt(raw, 100000);
}

export function handleAdapterError(error: unknown) {
  if (error instanceof DatasourceUnavailableError) {
    // 上游状态码不透传：上游 404/401 不是本系统「患者不存在/未授权」，
    // 统一 502（未配置 503、状态冲突 409 保留语义），防误报掩盖故障
    const status = error.httpStatus === 503 || error.httpStatus === 409
      ? error.httpStatus : 502;
    console.error("[api] datasource error:", scrubForLog(error));
    return NextResponse.json(
      {
        error: error.status.detail,
        code: "datasource_unavailable", datasource: error.status,
      },
      { status, headers: NO_STORE_HEADERS },
    );
  }
  if (error instanceof AlertTransitionError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }
  if (error instanceof IdentityConflictError) {
    console.error("[api] identity conflict:", scrubForLog(error));
    return NextResponse.json(
      {
        error: "患者身份映射冲突，数据不可用，请联系管理员核对映射",
        code: "identity_conflict",
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
  if (error instanceof MongoConcurrencyError) {
    return NextResponse.json(
      { error: "预警已被其他操作更新（版本冲突），请刷新后重试", code: "version_conflict" },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }
  if (
    error instanceof MongoUnavailableError
    || error instanceof MongoConfigError
    || error instanceof MongoMirrorError
  ) {
    console.error("[api] database error:", scrubForLog(error));
    return NextResponse.json(
      {
        error: error instanceof MongoMirrorError
          ? "处置已在后端生效，但审计镜像写入失败，请人工核对"
          : "本系统数据库不可用，请稍后重试",
        code: "database_unavailable",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  // 未知异常：日志只记错误类型与脱敏摘要（连接串/令牌/地址不进日志），
  // 客户端只回通用文案，防文件路径/内部细节直出
  console.error("[api] unhandled error:", scrubForLog(error));
  return NextResponse.json(
    { error: "服务内部错误，请稍后重试", code: "internal_error" },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

/**
 * 写操作令牌守卫（叠加层）：配置 DASHBOARD_MUTATION_TOKEN 后，
 * PATCH/POST 必须携带 x-dashboard-token 头。
 * 定位：部署侧写保护，不是用户体系、不是身份认证，不能替代宿主授权验证；
 * 与宿主授权（writeGuard）叠加，两者都须通过。
 */
/** 日志脱敏：去掉 URL、连接串与疑似令牌，只留错误名与短摘要。 */
export function scrubForLog(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";
  return raw
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(/\b(Bearer|token|password|secret|api[-_]?key)\b\s*[:=]?\s*\S+/gi, "$1=[redacted]")
    .slice(0, 300);
}

export function mutationGuard(request: Request): NextResponse | null {
  const token = process.env.DASHBOARD_MUTATION_TOKEN?.trim();
  if (!token) return null;
  const provided = request.headers.get("x-dashboard-token") ?? "";
  // 常量时间比较（长度不同也走完整比较，防时序猜测）
  let diff = provided.length ^ token.length;
  const len = Math.max(provided.length, token.length);
  for (let i = 0; i < len; i++) {
    diff |= (provided.charCodeAt(i) || 0) ^ (token.charCodeAt(i) || 0);
  }
  if (diff === 0) return null;
  return NextResponse.json(
    { error: "写操作未授权：缺少或错误的 x-dashboard-token", code: "unauthorized" },
    { status: 401, headers: NO_STORE_HEADERS },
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
      { status: result.error.status, headers: NO_STORE_HEADERS },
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
      { status: result.error.status, headers: NO_STORE_HEADERS },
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
  opts: { requireStay?: boolean } = {},
): NextResponse | null {
  const scope = patientScopeAccess(context, patientId, stayId);
  // requireStay：资源归属已加载的终检——stay 限定授权下资源 stay
  // 缺失不得放行（无法证实属于授权住院，防串住院写/解释）；
  // 预检（尚未加载实际 stay）不设此项，由实际 stay 复核兜底。
  if (opts.requireStay && context.stayId && !stayId) {
    return NextResponse.json(
      { error: "无法确认资源所属住院记录，拒绝访问", code: "host_patient_scope_denied" },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  if (scope.allowed && (!context.stayId || !stayId || context.stayId === stayId)) {
    return null;
  }
  return NextResponse.json(
    { error: scope.reason, code: "host_patient_scope_denied" },
    { status: 403, headers: NO_STORE_HEADERS },
  );
}
