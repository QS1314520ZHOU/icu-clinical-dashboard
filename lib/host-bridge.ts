/**
 * 宿主授权桥协议层（纯函数，可测）：本系统不自建用户/角色/科室权限体系，
 * 身份与权限由 ICU 宿主确认，Dashboard 以 iframe 嵌入宿主、postMessage 通信。
 *
 * 协议兼容：参考 icu-sepsis-intelligence 的 SmartCare 宿主协议形态
 * （子应用发 `SmartCareReady`，宿主下发 `{type:"SmartCare", account, patient, token}`，
 * 子应用发 `select-patient` / `SmartCareNavigate`）。该协议只携带患者上下文，
 * account/token 不作授权依据；本文件在此之上补充版本化授权消息
 * （namespace/version/requestId/timestamp），权限声明仍须经后端验证后才可写
 * （见 lib/host-session.ts），前端状态仅作界面呈现，不是授权边界。
 *
 * 安全口径：严格校验 origin 白名单与 source（由调用方传入 sourceIsParent）、
 * 结构/类型/大小、重复 requestId、消息过期；敏感消息不用 targetOrigin="*"；
 * 令牌不进 URL；会话失效清本地授权上下文。真实模式宿主消息未到时无任何权限。
 */
import type { DataMode } from "./datasource";

export const HOST_PROTOCOL_NAMESPACE = "icu.dashboard";
export const HOST_PROTOCOL_VERSION = 1;
/** 单条宿主消息序列化上限，防异常大 payload */
export const HOST_MESSAGE_MAX_BYTES = 16_384;
/** 宿主消息时间戳允许的最大年龄（防重放旧消息） */
export const HOST_MESSAGE_MAX_AGE_MS = 5 * 60_000;
/** 允许的时钟偏差（消息时间戳略超前） */
export const HOST_MESSAGE_CLOCK_SKEW_MS = 60_000;

/** SmartCare 宿主既有消息 type（兼容形态，只读上下文） */
export const LEGACY_HOST_MESSAGE = {
  ready: "SmartCareReady",
  context: "SmartCare",
  selectPatient: "select-patient",
  navigate: "SmartCareNavigate",
} as const;

export type HostMessageType =
  | "READY" // 子应用 → 宿主：已就绪，请下发授权上下文
  | "HOST_INIT" // 宿主 → 子应用：初始化授权上下文
  | "DASHBOARD_READY" // 子应用 → 宿主：已应用初始化上下文
  | "AUTH_UPDATED" // 宿主 → 子应用：授权变更（权限/科室范围）
  | "AUTH_EXPIRED" // 宿主 → 子应用：会话失效，须清本地授权
  | "REQUEST_PERMISSION" // 子应用 → 宿主：请求某项权限
  | "PERMISSION_RESULT" // 宿主 → 子应用：权限请求结果
  | "NAVIGATE"; // 宿主 → 子应用：站内导航（仅相对路径）

const FROM_HOST: HostMessageType[] = [
  "HOST_INIT", "AUTH_UPDATED", "AUTH_EXPIRED", "PERMISSION_RESULT", "NAVIGATE",
];
const FROM_DASHBOARD: HostMessageType[] = [
  "READY", "DASHBOARD_READY", "REQUEST_PERMISSION",
];

/**
 * 宿主授予的能力名（不是本系统自建角色）：宿主决定谁拥有哪些能力，
 * 本系统只按能力名做界面呈现与后端校验。角色名仅作宿主展示文本透传。
 */
export type HostPermission =
  | "page:read" | "alert:read" | "alert:write" | "agent:use" | "quality:read";

export const HOST_PERMISSIONS: HostPermission[] = [
  "page:read", "alert:read", "alert:write", "agent:use", "quality:read",
];

export const HOST_PERMISSION_LABEL: Record<HostPermission, string> = {
  "page:read": "页面查看",
  "alert:read": "预警查看",
  "alert:write": "预警处置",
  "agent:use": "AI 问答",
  "quality:read": "质控查看",
};

export type HostContextState =
  | "uninitialized" // 宿主消息未到：无任何权限（真实模式默认）
  | "authorized" // 已收到宿主授权声明（写操作仍须后端验证）
  | "legacy-context" // 仅收到 SmartCare 患者上下文：可查看页面，无写权限
  | "expired"; // 会话失效：本地授权已清

export interface HostAuthorizationContext {
  state: HostContextState;
  /** host=真实宿主声明；demo-host=DEMO 模拟宿主；legacy-host=SmartCare 上下文 */
  source: "host" | "demo-host" | "legacy-host";
  /** DEMO 模拟宿主上下文恒 true，界面与接口必须明确标识 */
  demo: boolean;
  permissions: HostPermission[];
  /** 宿主授权科室范围；"*"=全部科室（仅宿主可授予） */
  deptCodes: string[];
  patientId: string | null;
  stayId: string | null;
  /** 宿主透传的展示名/角色名，仅展示，不作授权依据 */
  subjectLabel: string | null;
  roleLabel: string | null;
  /** 授权失效时刻 ISO；null=宿主未给出（不默认长期有效，写仍须后端验证） */
  expiresAt: string | null;
  /** 是否已经后端可信校验（前端声明恒 false；后端验证通过才 true） */
  verifiedByBackend: boolean;
}

export function uninitializedHostContext(): HostAuthorizationContext {
  return {
    state: "uninitialized", source: "host", demo: false,
    permissions: [], deptCodes: [], patientId: null, stayId: null,
    subjectLabel: null, roleLabel: null, expiresAt: null,
    verifiedByBackend: false,
  };
}

/**
 * DEMO 模拟宿主预设：模拟宿主下发的不同授权（能力集/科室范围/过期），
 * 不是用户管理、不是登录。仅 DEMO 模式可用，真实模式服务端拒绝。
 */
export interface DemoHostPreset {
  id: string;
  label: string;
  permissions: HostPermission[];
  deptCodes: string[];
  expired?: boolean;
}

export const DEMO_HOST_PRESETS: DemoHostPreset[] = [
  {
    id: "full", label: "全权限", deptCodes: ["ICU"],
    permissions: ["page:read", "alert:read", "alert:write", "agent:use", "quality:read"],
  },
  {
    id: "alert-write", label: "预警处置", deptCodes: ["ICU"],
    permissions: ["page:read", "alert:read", "alert:write", "agent:use"],
  },
  {
    id: "readonly", label: "只读", deptCodes: ["ICU"],
    permissions: ["page:read", "alert:read"],
  },
  {
    id: "quality", label: "质控查看", deptCodes: ["ICU"],
    permissions: ["page:read", "quality:read"],
  },
  {
    id: "other-dept", label: "其他科室", deptCodes: ["CCU"],
    permissions: ["page:read", "alert:read", "alert:write", "agent:use", "quality:read"],
  },
  { id: "expired", label: "会话过期", deptCodes: [], permissions: [], expired: true },
];

export const DEMO_HOST_DEFAULT_PRESET = "full";
export const DEMO_HOST_COOKIE = "dashboard_demo_host";
export const DEMO_HOST_HEADER = "x-dashboard-demo-host";
/** 后端可验证的宿主授权令牌头（只走请求头，禁止进 URL） */
export const HOST_GRANT_HEADER = "x-host-grant-token";

export function demoHostPreset(id: string | null | undefined): DemoHostPreset | null {
  if (!id) return null;
  return DEMO_HOST_PRESETS.find((p) => p.id === id) ?? null;
}

export function demoHostContext(preset: DemoHostPreset): HostAuthorizationContext {
  return {
    state: preset.expired ? "expired" : "authorized",
    source: "demo-host",
    demo: true,
    permissions: [...preset.permissions],
    deptCodes: [...preset.deptCodes],
    patientId: null, stayId: null,
    subjectLabel: "DEMO 模拟宿主操作者",
    roleLabel: `DEMO模拟宿主·${preset.label}`,
    expiresAt: null,
    verifiedByBackend: false,
  };
}

/** 模式页脚文案与宿主/数据源模式同源，避免页脚与实际模式不一致 */
export function modeFooterText(mode: DataMode | "invalid"): string {
  if (mode === "demo") return "演示数据 · 规则评估";
  if (mode === "real") return "规则评估";
  return "数据源配置错误：DATA_MODE 只能是 demo 或 real";
}

// ---------------------------------------------------------------- 消息信封

export interface HostMessage {
  namespace: typeof HOST_PROTOCOL_NAMESPACE;
  version: typeof HOST_PROTOCOL_VERSION;
  type: HostMessageType;
  requestId: string;
  /** 发送时刻 ISO */
  timestamp: string;
  payload: Record<string, unknown>;
}

let requestSeq = 0;
export function createRequestId(prefix = "req"): string {
  requestSeq += 1;
  const random = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${requestSeq}`;
  return `${prefix}-${random}`;
}

export function createHostMessage(
  type: HostMessageType,
  payload: Record<string, unknown> = {},
  opts: { requestId?: string; timestamp?: string } = {},
): HostMessage {
  return {
    namespace: HOST_PROTOCOL_NAMESPACE,
    version: HOST_PROTOCOL_VERSION,
    type,
    requestId: opts.requestId ?? createRequestId(type.toLowerCase()),
    timestamp: opts.timestamp ?? new Date().toISOString(),
    payload,
  };
}

export type HostMessageRejectCode =
  | "origin_not_allowed" | "source_invalid" | "malformed" | "too_large"
  | "version_unsupported" | "type_unknown" | "direction_invalid"
  | "expired_message" | "duplicate_message" | "payload_invalid";

export type HostMessageValidation =
  | { ok: true; message: HostMessage }
  | { ok: false; code: HostMessageRejectCode; error: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const shortString = (v: unknown, max = 128): string | null =>
  typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null;

function parsePermissions(v: unknown): HostPermission[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > HOST_PERMISSIONS.length) return null;
  const out: HostPermission[] = [];
  for (const item of v) {
    if (!(HOST_PERMISSIONS as string[]).includes(item as string)) return null;
    if (!out.includes(item as HostPermission)) out.push(item as HostPermission);
  }
  return out;
}

function parseDeptCodes(v: unknown): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 20) return null;
  const out: string[] = [];
  for (const item of v) {
    const code = shortString(item, 32);
    if (!code) return null;
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/** 按类型校验 payload 并归一化；返回 null 表示结构不合法 */
function normalizePayload(
  type: HostMessageType, payload: Record<string, unknown>,
): Record<string, unknown> | null {
  switch (type) {
    case "HOST_INIT":
    case "AUTH_UPDATED": {
      const permissions = parsePermissions(payload.permissions);
      const deptCodes = parseDeptCodes(payload.deptCodes);
      if (!permissions || !deptCodes) return null;
      const expiresAt = payload.expiresAt === undefined || payload.expiresAt === null
        ? null : shortString(payload.expiresAt, 64);
      if (payload.expiresAt != null && (!expiresAt || !Number.isFinite(Date.parse(expiresAt)))) {
        return null;
      }
      return {
        permissions, deptCodes,
        patientId: shortString(payload.patientId),
        stayId: shortString(payload.stayId),
        subjectLabel: shortString(payload.subjectLabel, 64),
        roleLabel: shortString(payload.roleLabel, 64),
        expiresAt,
        // 宿主下发的一次性/短期授权令牌：只保内存、只走请求头给后端验证，
        // 前端不解析、不落盘、不进 URL；声明本身不构成写权限。
        grantToken: shortString(payload.grantToken, 4096),
      };
    }
    case "AUTH_EXPIRED":
      return { reason: shortString(payload.reason, 200) };
    case "PERMISSION_RESULT": {
      const permission = payload.permission;
      if (!(HOST_PERMISSIONS as string[]).includes(permission as string)
        || typeof payload.granted !== "boolean") return null;
      const deptCodes = parseDeptCodes(payload.deptCodes);
      if (!deptCodes) return null;
      return { permission, granted: payload.granted, deptCodes };
    }
    case "REQUEST_PERMISSION": {
      const permission = payload.permission;
      if (!(HOST_PERMISSIONS as string[]).includes(permission as string)) return null;
      return { permission, deptCode: shortString(payload.deptCode, 32) };
    }
    case "NAVIGATE": {
      const path = shortString(payload.path, 512);
      // 只允许站内相对路径，防开放重定向
      if (!path || !path.startsWith("/") || path.startsWith("//") || path.includes("://")
        || path.includes("\\") || /[\s\u0000-\u001f]/.test(path)) {
        return null;
      }
      return { path };
    }
    case "READY":
    case "DASHBOARD_READY":
      return {};
    default:
      return null;
  }
}

export interface ValidateHostMessageOptions {
  origin: string;
  /** 允许的宿主 origin 白名单；为空表示未配置，真实模式一律拒绝授权消息 */
  allowedOrigins: string[];
  /** event.source === window.parent（调用方判定，纯函数只接收结论） */
  sourceIsParent: boolean;
  direction?: "from-host" | "from-dashboard";
  now?: number;
  /** 已处理 requestId 集合（防重复/重放）；校验通过后由调用方登记 */
  seenRequestIds?: ReadonlySet<string>;
  maxAgeMs?: number;
  maxBytes?: number;
}

export function validateHostMessage(
  raw: unknown, opts: ValidateHostMessageOptions,
): HostMessageValidation {
  const reject = (code: HostMessageRejectCode, error: string): HostMessageValidation =>
    ({ ok: false, code, error });
  if (!opts.allowedOrigins.includes(opts.origin)) {
    return reject("origin_not_allowed",
      opts.allowedOrigins.length
        ? "宿主消息来源不在允许名单内，已拒绝"
        : "未配置允许的宿主来源（HOST_ALLOWED_ORIGINS），已拒绝授权消息");
  }
  if (!opts.sourceIsParent) {
    return reject("source_invalid", "宿主消息 source 不是父窗口，已拒绝");
  }
  if (!isRecord(raw)) return reject("malformed", "宿主消息不是对象");
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return reject("malformed", "宿主消息不可序列化");
  }
  if (serialized.length > (opts.maxBytes ?? HOST_MESSAGE_MAX_BYTES)) {
    return reject("too_large", "宿主消息超过大小上限，已拒绝");
  }
  if (raw.namespace !== HOST_PROTOCOL_NAMESPACE) {
    return reject("malformed", "宿主消息 namespace 不匹配");
  }
  if (raw.version !== HOST_PROTOCOL_VERSION) {
    return reject("version_unsupported", "宿主消息协议版本不支持");
  }
  const type = raw.type as HostMessageType;
  const direction = opts.direction ?? "from-host";
  const known = direction === "from-host" ? FROM_HOST : FROM_DASHBOARD;
  const otherDirection = direction === "from-host" ? FROM_DASHBOARD : FROM_HOST;
  if (otherDirection.includes(type)) {
    return reject("direction_invalid", "宿主消息方向不合法");
  }
  if (!known.includes(type)) return reject("type_unknown", "宿主消息类型未知");
  const requestId = shortString(raw.requestId, 128);
  const timestamp = shortString(raw.timestamp, 64);
  if (!requestId || !timestamp || !Number.isFinite(Date.parse(timestamp))) {
    return reject("malformed", "宿主消息缺少合法 requestId/timestamp");
  }
  const now = opts.now ?? Date.now();
  const age = now - Date.parse(timestamp);
  if (age > (opts.maxAgeMs ?? HOST_MESSAGE_MAX_AGE_MS)
    || age < -HOST_MESSAGE_CLOCK_SKEW_MS) {
    return reject("expired_message", "宿主消息已过期或时间不合法，已拒绝");
  }
  if (opts.seenRequestIds?.has(requestId)) {
    return reject("duplicate_message", "宿主消息重复（requestId 已处理），已拒绝");
  }
  const payload = raw.payload === undefined ? {} : raw.payload;
  if (!isRecord(payload)) return reject("payload_invalid", "宿主消息 payload 不是对象");
  const normalized = normalizePayload(type, payload);
  if (!normalized) return reject("payload_invalid", "宿主消息 payload 结构不合法");
  return {
    ok: true,
    message: {
      namespace: HOST_PROTOCOL_NAMESPACE, version: HOST_PROTOCOL_VERSION,
      type, requestId, timestamp, payload: normalized,
    },
  };
}

/**
 * SmartCare 既有上下文消息（兼容）：只提取患者/科室上下文与角色展示文本。
 * account/token 不作授权依据；该上下文只授予页面查看，不授予写权限。
 */
export interface LegacyHostContext {
  patientId: string | null;
  deptCode: string | null;
  roleLabel: string | null;
}

export function parseLegacySmartCareMessage(raw: unknown): LegacyHostContext | null {
  if (!isRecord(raw) || raw.type !== LEGACY_HOST_MESSAGE.context) return null;
  const patient = isRecord(raw.patient) ? raw.patient : {};
  let accountText = "";
  try {
    accountText = typeof raw.account === "string"
      ? raw.account : JSON.stringify(raw.account ?? "");
  } catch { accountText = ""; }
  const roleLabel = /护士|护理|nurse/i.test(accountText) ? "护士"
    : /质控|质量|quality/i.test(accountText) ? "质控"
      : /医生|医师|主任|doctor|physician/i.test(accountText) ? "医生" : null;
  return {
    patientId: shortString(patient.id),
    deptCode: shortString(patient.deptCode, 32) ?? shortString(patient.deptCode2, 32),
    roleLabel,
  };
}

export function legacyHostContext(legacy: LegacyHostContext): HostAuthorizationContext {
  return {
    state: "legacy-context", source: "legacy-host", demo: false,
    permissions: ["page:read", "alert:read"],
    deptCodes: legacy.deptCode ? [legacy.deptCode] : [],
    patientId: legacy.patientId, stayId: null,
    subjectLabel: null, roleLabel: legacy.roleLabel,
    expiresAt: null, verifiedByBackend: false,
  };
}

// ---------------------------------------------------------------- 状态机

export interface ApplyHostMessageResult {
  context: HostAuthorizationContext;
  /** NAVIGATE 的站内路径（已校验），其余为 null */
  navigatePath: string | null;
  /** HOST_INIT/AUTH_UPDATED 全量替换令牌：未携带即 null 清除旧令牌，
   * 禁止授权更新后旧令牌继续可用；AUTH_EXPIRED 同样清除；
   * undefined 仅用于不涉及授权的消息（保持现状） */
  grantToken: string | null | undefined;
}

export function applyHostMessage(
  current: HostAuthorizationContext, message: HostMessage,
): ApplyHostMessageResult {
  const p = message.payload;
  switch (message.type) {
    case "HOST_INIT":
    case "AUTH_UPDATED":
      return {
        context: {
          state: "authorized", source: "host", demo: false,
          permissions: p.permissions as HostPermission[],
          deptCodes: p.deptCodes as string[],
          // 全量替换：省略即清除，授权收窄/撤销范围必须立即生效，
          // 不得回退旧 patient/stay/主体标签
          patientId: (p.patientId as string | null) ?? null,
          stayId: (p.stayId as string | null) ?? null,
          subjectLabel: (p.subjectLabel as string | null) ?? null,
          roleLabel: (p.roleLabel as string | null) ?? null,
          expiresAt: (p.expiresAt as string | null) ?? null,
          // 宿主声明未经后端验证，payload 里的任何「已验证」标记一律不采信
          verifiedByBackend: false,
        },
        navigatePath: null,
        grantToken: (p.grantToken as string | null) ?? null,
      };
    case "AUTH_EXPIRED":
      // 会话失效：清本地授权上下文（权限/科室/患者），停受保护操作
      return {
        context: { ...uninitializedHostContext(), state: "expired" },
        navigatePath: null, grantToken: null,
      };
    case "PERMISSION_RESULT": {
      if (current.state !== "authorized") {
        return { context: current, navigatePath: null, grantToken: undefined };
      }
      const permission = p.permission as HostPermission;
      const permissions = p.granted
        ? [...new Set([...current.permissions, permission])]
        : current.permissions.filter((x) => x !== permission);
      const deptCodes = (p.deptCodes as string[]).length
        ? p.deptCodes as string[] : current.deptCodes;
      return {
        context: { ...current, permissions, deptCodes },
        navigatePath: null, grantToken: undefined,
      };
    }
    case "NAVIGATE":
      return { context: current, navigatePath: p.path as string, grantToken: undefined };
    default:
      return { context: current, navigatePath: null, grantToken: undefined };
  }
}

/** 授权已过期（expiresAt 已过）时归一化为 expired 并清权限，缺失≠长期有效 */
export function effectiveHostContext(
  context: HostAuthorizationContext, now = Date.now(),
): HostAuthorizationContext {
  if (context.expiresAt && Date.parse(context.expiresAt) <= now
    && context.state !== "expired") {
    return { ...uninitializedHostContext(), state: "expired", demo: context.demo, source: context.source };
  }
  return context;
}

export function hasHostPermission(
  context: HostAuthorizationContext, permission: HostPermission, now = Date.now(),
): boolean {
  const effective = effectiveHostContext(context, now);
  return (effective.state === "authorized" || effective.state === "legacy-context")
    && effective.permissions.includes(permission);
}

export interface AccessDecision { allowed: boolean; reason: string }

/** 页面访问：DEMO 由模拟宿主授权；真实模式宿主未初始化/过期不默认有权限 */
export function pageAccess(
  context: HostAuthorizationContext, mode: DataMode | "invalid", now = Date.now(),
): AccessDecision {
  if (mode === "invalid") return { allowed: false, reason: "数据源配置错误" };
  const effective = effectiveHostContext(context, now);
  if (effective.state === "expired") {
    return { allowed: false, reason: "宿主会话已过期，请在宿主重新进入" };
  }
  if (effective.state === "uninitialized") {
    return {
      allowed: false,
      reason: mode === "demo" ? "DEMO 模拟宿主未初始化" : "宿主未初始化，请从 ICU 宿主进入",
    };
  }
  if (!effective.permissions.includes("page:read")) {
    return { allowed: false, reason: "宿主未授予页面查看权限" };
  }
  return { allowed: true, reason: "宿主已授权" };
}

/**
 * 科室范围校验：资源科室不在宿主授权范围内拒绝；
 * 未知科室（null）读写均不默认放行——适配器无法提供资源科室时
 * 返回不可授权，禁止未知科室默认读取全部患者数据。
 */
export function departmentAccess(
  context: HostAuthorizationContext,
  deptCode: string | null | undefined,
  opts: { write: boolean; now?: number },
): AccessDecision {
  const effective = effectiveHostContext(context, opts.now ?? Date.now());
  if (effective.state === "uninitialized" || effective.state === "expired") {
    return { allowed: false, reason: "宿主授权未初始化或已过期" };
  }
  if (!deptCode) {
    return {
      allowed: false,
      reason: opts.write
        ? "资源科室未知，写操作不默认放行"
        : "资源科室未知，无法确认授权范围，拒绝读取",
    };
  }
  if (effective.deptCodes.includes("*") || effective.deptCodes.includes(deptCode)) {
    return { allowed: true, reason: "科室在宿主授权范围内" };
  }
  return { allowed: false, reason: `科室 ${deptCode} 不在宿主授权范围内` };
}

// ---------------------------------------------------------------- 握手/请求

/** iframe 每次加载（刷新）重新握手：新 requestId、状态回未初始化，不复用旧授权 */
export interface HostHandshake {
  requestId: string;
  startedAt: number;
  context: HostAuthorizationContext;
}

export function createHostHandshake(now = Date.now()): HostHandshake {
  return {
    requestId: createRequestId("ready"),
    startedAt: now,
    context: uninitializedHostContext(),
  };
}

/** REQUEST_PERMISSION 待响应登记：超时未回 PERMISSION_RESULT 按未授予处理 */
export class PendingPermissionRequests {
  private pending = new Map<string, { permission: HostPermission; deadline: number }>();

  add(requestId: string, permission: HostPermission, timeoutMs: number, now = Date.now()) {
    this.pending.set(requestId, { permission, deadline: now + timeoutMs });
  }

  resolve(requestId: string): HostPermission | null {
    const entry = this.pending.get(requestId);
    if (!entry) return null;
    this.pending.delete(requestId);
    return entry.permission;
  }

  /** 返回已超时的 requestId 并清除 */
  expire(now = Date.now()): string[] {
    const timedOut: string[] = [];
    for (const [id, entry] of this.pending) {
      if (entry.deadline <= now) {
        timedOut.push(id);
        this.pending.delete(id);
      }
    }
    return timedOut;
  }

  get size(): number { return this.pending.size; }
}

/** 解析 HOST_ALLOWED_ORIGINS：只接受精确 origin（协议+主机+端口，无路径/通配） */
export function parseAllowedOrigins(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const value = part.trim();
    if (!value || value === "*") continue;
    try {
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (url.origin !== value.replace(/\/$/, "")) continue;
      if (!out.includes(url.origin)) out.push(url.origin);
    } catch { /* 非法条目丢弃，不放宽 */ }
  }
  return out;
}

/**
 * 向宿主发消息的 targetOrigin：只用白名单内的精确 origin，永不返回 "*"。
 * parentOrigin 提示/referrer 仅在白名单内才采信（提示不是授权依据）；
 * 无可确定目标时返回 null，调用方不发送。
 */
export function resolveHostTargetOrigin(opts: {
  allowedOrigins: string[];
  hint?: string | null;
  referrerOrigin?: string | null;
}): string | null {
  if (opts.hint && opts.allowedOrigins.includes(opts.hint)) return opts.hint;
  if (opts.referrerOrigin && opts.allowedOrigins.includes(opts.referrerOrigin)) {
    return opts.referrerOrigin;
  }
  return opts.allowedOrigins.length === 1 ? opts.allowedOrigins[0] : null;
}
