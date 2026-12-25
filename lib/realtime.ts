/**
 * 实时推送框架：统一事件结构 + Provider 抽象。
 *
 * 口径：DEMO 为明确标识的模拟事件流（SSE）；真实模式推送服务未接入时
 * 明确不可用，不以轮询冒充推送。事件不携带临床判定结论，
 * 仅提示「有变化」，页面数据仍以接口/来源标识为准。
 */
import type { DataMode } from "./datasource";

export const REALTIME_EVENT_VERSION = 1;

export type RealtimeEventType =
  | "alert.created"
  | "alert.level_changed"
  | "patient.updated"
  | "datasource.changed";

export const REALTIME_EVENT_TYPES: RealtimeEventType[] = [
  "alert.created", "alert.level_changed", "patient.updated", "datasource.changed",
];

export const REALTIME_EVENT_LABEL: Record<RealtimeEventType, string> = {
  "alert.created": "新预警",
  "alert.level_changed": "预警等级变化",
  "patient.updated": "患者数据更新",
  "datasource.changed": "数据源变化",
};

export interface RealtimeEvent {
  id: string;
  type: RealtimeEventType;
  /** 事件发生时刻 ISO */
  occurredAt: string;
  patientId: string | null;
  stayId: string | null;
  payload: Record<string, unknown>;
  source: "demo" | "real";
  version: typeof REALTIME_EVENT_VERSION;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export type RealtimeEventValidation =
  | { ok: true; event: RealtimeEvent }
  | { ok: false; error: string };

/** 事件结构校验（客户端收到事件与服务端产出共用），不合法事件丢弃不展示 */
export function validateRealtimeEvent(raw: unknown): RealtimeEventValidation {
  if (!isRecord(raw)) return { ok: false, error: "事件不是对象" };
  if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 128) {
    return { ok: false, error: "事件 id 不合法" };
  }
  if (!(REALTIME_EVENT_TYPES as string[]).includes(raw.type as string)) {
    return { ok: false, error: "事件类型未知" };
  }
  if (typeof raw.occurredAt !== "string"
    || !Number.isFinite(Date.parse(raw.occurredAt))) {
    return { ok: false, error: "事件 occurredAt 不合法" };
  }
  const nullableId = (v: unknown): string | null | undefined =>
    v === null || v === undefined ? null
      : typeof v === "string" && v.length <= 128 ? v : undefined;
  const patientId = nullableId(raw.patientId);
  const stayId = nullableId(raw.stayId);
  if (patientId === undefined || stayId === undefined) {
    return { ok: false, error: "事件 patientId/stayId 不合法" };
  }
  if (!isRecord(raw.payload)) return { ok: false, error: "事件 payload 不是对象" };
  if (raw.source !== "demo" && raw.source !== "real") {
    return { ok: false, error: "事件 source 不合法" };
  }
  if (raw.version !== REALTIME_EVENT_VERSION) {
    return { ok: false, error: "事件版本不支持" };
  }
  return {
    ok: true,
    event: {
      id: raw.id, type: raw.type as RealtimeEventType,
      occurredAt: raw.occurredAt, patientId, stayId,
      payload: raw.payload, source: raw.source,
      version: REALTIME_EVENT_VERSION,
    },
  };
}

/** DEMO 模拟事件：确定性轮换类型，明确标 DEMO，不冒充真实临床事件 */
export function createDemoEvent(
  seq: number, opts: { now?: Date; idPrefix?: string } = {},
): RealtimeEvent {
  const type = REALTIME_EVENT_TYPES[(seq - 1) % REALTIME_EVENT_TYPES.length];
  return {
    id: `${opts.idPrefix ?? "demo"}-${seq}`,
    type,
    occurredAt: (opts.now ?? new Date()).toISOString(),
    patientId: type === "datasource.changed" ? null : "p01",
    stayId: null,
    payload: {
      demo: true, seq,
      message: `DEMO 模拟事件：${REALTIME_EVENT_LABEL[type]}`,
    },
    source: "demo",
    version: REALTIME_EVENT_VERSION,
  };
}

export interface RealtimeProviderStatus {
  state: "demo" | "unconfigured" | "invalid";
  available: boolean;
  label: string;
  detail: string;
}

export function realtimeProviderStatus(
  mode: DataMode | "invalid",
): RealtimeProviderStatus {
  if (mode === "demo") {
    return {
      state: "demo", available: true,
      label: "DEMO 模拟推送", detail: "演示事件流，非真实临床事件",
    };
  }
  if (mode === "real") {
    return {
      state: "unconfigured", available: false,
      label: "推送未接入", detail: "真实模式推送服务未接入，不使用轮询替代",
    };
  }
  return {
    state: "invalid", available: false,
    label: "推送不可用", detail: "数据源配置错误：DATA_MODE 只能是 demo 或 real",
  };
}

export interface RealtimeProvider {
  readonly kind: "demo" | "real";
  status(): RealtimeProviderStatus;
  /** 订阅事件，返回退订函数；close 后不再产出 */
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  close(): void;
}

/** DEMO 事件源：按间隔产出模拟事件，订阅者清空或 close 时停定时器 */
export class DemoRealtimeProvider implements RealtimeProvider {
  readonly kind = "demo" as const;
  private listeners = new Set<(event: RealtimeEvent) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  private readonly idPrefix: string;

  constructor(private intervalMs = 5000) {
    this.idPrefix = `demo-${Date.now().toString(36)}`;
  }

  status(): RealtimeProviderStatus {
    return realtimeProviderStatus("demo");
  }

  subscribe(listener: (event: RealtimeEvent) => void): () => void {
    this.listeners.add(listener);
    // 订阅即发首事件，界面能立即确认通道可用
    listener(this.next());
    if (!this.timer) {
      this.timer = setInterval(() => {
        const event = this.next();
        for (const fn of this.listeners) fn(event);
      }, this.intervalMs);
      if (typeof this.timer === "object" && "unref" in this.timer) {
        this.timer.unref();
      }
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stopTimer();
    };
  }

  close(): void {
    this.listeners.clear();
    this.stopTimer();
  }

  private next(): RealtimeEvent {
    this.seq += 1;
    return createDemoEvent(this.seq, { idPrefix: this.idPrefix });
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** 事件去重：seen id 有上限，超出按先进先出淘汰，防长连接内存增长 */
export class EventDeduper {
  private seen = new Set<string>();
  private order: string[] = [];

  constructor(private limit = 200) {}

  /** 首次见到返回 true（应处理），重复返回 false（丢弃） */
  accept(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    this.order.push(id);
    while (this.order.length > this.limit) {
      const oldest = this.order.shift()!;
      this.seen.delete(oldest);
    }
    return true;
  }

  get size(): number { return this.seen.size; }
}

/** 断线重连退避：指数增长封顶；jitterRatio 由调用方注入（测试传 0 确定性） */
export function nextBackoffMs(
  attempt: number,
  opts: { baseMs?: number; maxMs?: number; jitterRatio?: number } = {},
): number {
  const base = opts.baseMs ?? 1000;
  const max = opts.maxMs ?? 30_000;
  const exponent = Math.min(Math.max(attempt, 0), 10);
  const delay = Math.min(base * 2 ** exponent, max);
  const jitter = Math.min(Math.max(opts.jitterRatio ?? 0, 0), 1);
  return Math.round(delay * (1 + jitter * 0.25));
}

export function formatSseEvent(event: RealtimeEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function formatSseHeartbeat(now = new Date()): string {
  return `: heartbeat ${now.toISOString()}\n\n`;
}
