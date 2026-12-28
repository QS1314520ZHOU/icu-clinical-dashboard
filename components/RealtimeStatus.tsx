"use client";

/**
 * 顶栏实时推送状态：DEMO 连接 SSE 模拟事件流（去重、断线退避重连）；
 * 真实模式推送未接入时不连接、不轮询，明示未接入。
 * 事件仅作变化提示，临床数据以接口与来源标识为准。
 */
import { useEffect, useState } from "react";
import {
  EventDeduper, REALTIME_EVENT_LABEL, nextBackoffMs, validateRealtimeEvent,
  type RealtimeEvent,
} from "@/lib/realtime";
import { useHostAuthorization } from "./HostBridge";
import { authFingerprint, canLoadHostData } from "@/lib/host-data";
import { dateTimeText } from "@/lib/display-text";

type ConnectionState =
  | "connecting" | "connected" | "reconnecting" | "unavailable";

const MAX_RECONNECT_ATTEMPTS = 8;

export default function RealtimeStatus({
  mode,
}: { mode: "demo" | "real" | "invalid" }) {
  const [state, setState] = useState<ConnectionState>(
    mode === "demo" ? "connecting" : "unavailable");
  const [lastEvent, setLastEvent] = useState<RealtimeEvent | null>(null);
  const { context, grantToken } = useHostAuthorization();
  const authorized = canLoadHostData(context, "page:read");
  const fingerprint = authFingerprint(context, grantToken);

  useEffect(() => {
    // 未授权不建流；授权变化清旧事件并断开重连（cleanup 关闭旧连接）
    setLastEvent(null);
    if (mode !== "demo" || !authorized) {
      setState("unavailable");
      return;
    }
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    const deduper = new EventDeduper(200);

    const connect = () => {
      if (disposed) return;
      setState(attempt === 0 ? "connecting" : "reconnecting");
      source = new EventSource("/api/realtime/stream");
      source.onopen = () => {
        attempt = 0;
        if (!disposed) setState("connected");
      };
      const onEvent = (raw: MessageEvent) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.data as string);
        } catch {
          return;
        }
        const validation = validateRealtimeEvent(parsed);
        if (!validation.ok) return;
        if (!deduper.accept(validation.event.id)) return;
        if (!disposed) setLastEvent(validation.event);
      };
      for (const type of Object.keys(REALTIME_EVENT_LABEL)) {
        source.addEventListener(type, onEvent as EventListener);
      }
      source.onerror = () => {
        source?.close();
        source = null;
        if (disposed) return;
        attempt += 1;
        if (attempt > MAX_RECONNECT_ATTEMPTS) {
          setState("unavailable");
          return;
        }
        setState("reconnecting");
        reconnectTimer = setTimeout(connect, nextBackoffMs(attempt - 1, {
          jitterRatio: Math.random(),
        }));
      };
    };
    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [mode, authorized, fingerprint]);

  const label = mode === "real" ? "推送未接入"
    : !authorized ? "推送待授权"
    : mode === "invalid" ? "推送不可用"
      : state === "connected" ? "推送已连接"
        : state === "reconnecting" ? "推送重连中"
          : state === "connecting" ? "推送连接中" : "推送已断开";
  const title = lastEvent
    ? `最近事件：${REALTIME_EVENT_LABEL[lastEvent.type]} ${dateTimeText(lastEvent.occurredAt)}`
    : mode === "demo" ? `演示模拟${label}` : label;
  return (
    <span
      title={title}
      className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-host-muted"
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 rounded-full ${
          state === "connected" && authorized && mode === "demo"
            ? "bg-risk-stable" : "bg-[#c3cedd]"
        }`}
      />
      {label}
      {lastEvent && state === "connected"
        ? ` · ${REALTIME_EVENT_LABEL[lastEvent.type]}` : ""}
    </span>
  );
}
