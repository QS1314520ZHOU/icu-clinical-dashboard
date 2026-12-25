import { NextRequest, NextResponse } from "next/server";
import { dataMode } from "@/lib/datasource";
import {
  DemoRealtimeProvider, formatSseEvent, formatSseHeartbeat,
  realtimeProviderStatus,
} from "@/lib/realtime";
import { badRequest, readGuard, unknownParams } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;

/**
 * GET /api/realtime/stream — SSE 事件流。
 * DEMO：模拟事件（明确标 DEMO）+ heartbeat；?once=1 只发一条后关闭（便于测试）。
 * 真实模式推送未接入返回 503 明示，不以轮询替代；配置错误同样 503。
 * 客户端断开时清理订阅与定时器。
 * 受保护只读：先宿主 page:read + 科室范围授权，未授权不建流；
 * 真实推送接入时同样先授权，且令牌禁止进 URL（EventSource 无法带头，
 * 须改 fetch 流或宿主会话凭据，见 docs/HOST_AUTH_MATRIX.md）。
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const unknown = unknownParams(params, ["once"]);
  if (unknown) return badRequest(`未知参数 ${unknown}`);
  const once = params.get("once");
  if (once !== null && once !== "1") return badRequest("once 只能是 1");
  const guard = await readGuard(request, "page:read");
  if (guard instanceof NextResponse) return guard;

  const mode = dataMode();
  const status = realtimeProviderStatus(mode);
  if (!status.available) {
    return NextResponse.json(
      {
        error: status.detail,
        code: mode === "real" ? "realtime_not_configured" : "realtime_unavailable",
        status,
      },
      { status: 503 },
    );
  }

  const provider = new DemoRealtimeProvider();
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        if (heartbeat) clearInterval(heartbeat);
        provider.close();
      };
      const send = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      unsubscribe = provider.subscribe((event) => {
        send(formatSseEvent(event));
        if (once === "1") {
          cleanup();
          try { controller.close(); } catch { /* 已关闭 */ }
        }
      });
      if (once !== "1") {
        heartbeat = setInterval(() => send(formatSseHeartbeat()), HEARTBEAT_MS);
        if (typeof heartbeat === "object" && "unref" in heartbeat) heartbeat.unref();
        request.signal.addEventListener("abort", () => {
          cleanup();
          try { controller.close(); } catch { /* 已关闭 */ }
        });
      }
    },
    cancel() {
      closed = true;
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
      provider.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
