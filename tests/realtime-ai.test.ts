import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  DemoRealtimeProvider, EventDeduper, createDemoEvent, nextBackoffMs,
  realtimeProviderStatus, validateRealtimeEvent,
} from "@/lib/realtime";
import {
  AiNotConfiguredError, AiProviderError, AiTimeoutError, DemoAiProvider,
  HttpAiProvider, UnconfiguredAiProvider, getAiProvider,
} from "@/lib/ai-provider";
import {
  mlModelProviderStatus, riskTasksEvaluable, ruleProviderStatus,
  type RiskTaskResult,
} from "@/lib/risk-view";
import { GET as streamGET } from "@/app/api/realtime/stream/route";
import { GET as agentGET, POST as agentPOST } from "@/app/api/agent/route";

/**
 * 实时推送 + AI/风险 Provider 框架回归。
 * DEMO 事件/回答明确标识；真实模式未接入明示，不轮询、不生成假结果。
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("实时事件结构与纯函数", () => {
  it("DEMO 事件校验通过且明确标识；非法事件拒绝", () => {
    const event = createDemoEvent(1, { now: new Date("2026-12-25T00:00:00Z") });
    expect(event.source).toBe("demo");
    expect(String(event.payload.message)).toContain("DEMO");
    expect(validateRealtimeEvent(event).ok).toBe(true);
    expect(validateRealtimeEvent({ ...event, type: "unknown" }).ok).toBe(false);
    expect(validateRealtimeEvent({ ...event, version: 2 }).ok).toBe(false);
    expect(validateRealtimeEvent({ ...event, occurredAt: "not-a-time" }).ok).toBe(false);
    expect(validateRealtimeEvent({ ...event, payload: [] }).ok).toBe(false);
    expect(validateRealtimeEvent(null).ok).toBe(false);
  });

  it("去重有上限淘汰；退避指数增长封顶", () => {
    const deduper = new EventDeduper(3);
    expect(deduper.accept("a")).toBe(true);
    expect(deduper.accept("a")).toBe(false);
    deduper.accept("b"); deduper.accept("c"); deduper.accept("d");
    expect(deduper.size).toBe(3);
    expect(deduper.accept("a")).toBe(true); // 已淘汰，可再次接受
    expect(nextBackoffMs(0)).toBe(1000);
    expect(nextBackoffMs(1)).toBe(2000);
    expect(nextBackoffMs(3)).toBe(8000);
    expect(nextBackoffMs(20)).toBe(30_000);
  });

  it("Provider 订阅即发首事件，退订/close 后停产出", () => {
    vi.useFakeTimers();
    const provider = new DemoRealtimeProvider(1000);
    const received: string[] = [];
    const unsubscribe = provider.subscribe((e) => received.push(e.id));
    expect(received).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(received).toHaveLength(3);
    unsubscribe();
    vi.advanceTimersByTime(3000);
    expect(received).toHaveLength(3);
    provider.close();
    expect(provider.status().state).toBe("demo");
    expect(realtimeProviderStatus("real")).toMatchObject({
      available: false, state: "unconfigured",
    });
    expect(realtimeProviderStatus("invalid").available).toBe(false);
  });
});

describe("SSE 路由", () => {
  it("DEMO ?once=1 单事件流，事件可校验且标 DEMO", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const res = await streamGET(
      new NextRequest("http://x/api/realtime/stream?once=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    expect(dataLine).toBeTruthy();
    const event = JSON.parse(dataLine!.slice(6));
    expect(validateRealtimeEvent(event).ok).toBe(true);
    expect(event.source).toBe("demo");
  });

  it("真实模式未授权不建流 401；配置错误 503；未知参数 400", async () => {
    vi.stubEnv("DATA_MODE", "real");
    // 受保护只读：无宿主令牌先拒绝，不建流（授权后才谈推送未接入 503）
    const real = await streamGET(new NextRequest("http://x/api/realtime/stream"));
    expect(real.status).toBe(401);
    expect((await real.json()).code).toBe("host_auth_required");

    vi.stubEnv("DATA_MODE", "bogus");
    const invalid = await streamGET(new NextRequest("http://x/api/realtime/stream"));
    expect(invalid.status).toBe(503);

    vi.stubEnv("DATA_MODE", "demo");
    const unknown = await streamGET(
      new NextRequest("http://x/api/realtime/stream?poll=1"));
    expect(unknown.status).toBe(400);
  });
});

describe("AI Provider 四状态", () => {
  it("未配置：状态 unconfigured，调用抛错不生成假结果", async () => {
    const provider = new UnconfiguredAiProvider();
    expect(provider.status()).toMatchObject({ state: "unconfigured", configured: false });
    await expect(provider.ask({ patientId: "p01", question: "?", context: {} }))
      .rejects.toThrow(AiNotConfiguredError);
  });

  it("DEMO：确定性整理上下文，带来源与人工审核，患者上下文隔离", async () => {
    const provider = new DemoAiProvider();
    expect(provider.status()).toMatchObject({ state: "demo", demo: true });
    const request = {
      patientId: "p01", question: "概述风险",
      context: { bed: "ICU-01", markerA: "甲患者标记" },
    };
    const first = await provider.ask(request);
    const second = await provider.ask(request);
    expect(first.answer).toBe(second.answer);
    expect(first.answer).toContain("演示模拟回答");
    expect(first.answer).toContain("待人工审核");
    expect(first.requiresReview).toBe(true);
    expect(first.citations.join()).toContain("演示");
    // 切患者后新上下文不残留上一位患者内容（AiBoard 清问答的逻辑前提）
    const other = await provider.ask({
      patientId: "p02", question: "概述风险", context: { bed: "ICU-02" },
    });
    expect(other.answer).not.toContain("甲患者标记");
    const empty = await provider.ask({ patientId: "p01", question: "?", context: {} });
    expect(empty.answer).toContain("资料不足");
  });

  it("真实服务：ready 成功 / failed / timeout（可注入）", async () => {
    const okFetch = vi.fn(async () => new Response(JSON.stringify({
      answer: "整理结果", citations: ["kb-1"], model: "fixture-model",
    }), { status: 200 })) as unknown as typeof fetch;
    const ready = new HttpAiProvider({
      baseUrl: "https://ai.example", fetchFn: okFetch,
    });
    expect(ready.status().state).toBe("ready");
    const result = await ready.ask({ patientId: "p01", question: "?", context: {} });
    expect(result).toMatchObject({ state: "ready", model: "fixture-model" });

    const failFetch = vi.fn(async () => new Response("err", { status: 500 }),
    ) as unknown as typeof fetch;
    await expect(new HttpAiProvider({
      baseUrl: "https://ai.example", fetchFn: failFetch,
    }).ask({ patientId: "p01", question: "?", context: {} }))
      .rejects.toThrow(AiProviderError);

    const hangingFetch = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      })) as unknown as typeof fetch;
    await expect(new HttpAiProvider({
      baseUrl: "https://ai.example", fetchFn: hangingFetch, timeoutMs: 20,
    }).ask({ patientId: "p01", question: "?", context: {} }))
      .rejects.toThrow(AiTimeoutError);
  });

  it("Provider 选择：DEMO 模拟仅演示模式显式启用，真实模式禁用", () => {
    vi.stubEnv("AGENT_API_BASE_URL", "");
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("AI_DEMO_PROVIDER", "");
    expect(getAiProvider().status().state).toBe("unconfigured");
    vi.stubEnv("AI_DEMO_PROVIDER", "1");
    expect(getAiProvider().status().state).toBe("demo");
    vi.stubEnv("DATA_MODE", "real");
    expect(getAiProvider().status().state).toBe("unconfigured");
    // 旧 AGENT 路径公网默认拒绝，批准后才 ready
    vi.stubEnv("AGENT_API_BASE_URL", "https://ai.example");
    expect(getAiProvider().status().state).toBe("unconfigured");
    vi.stubEnv("AI_ALLOW_EXTERNAL_ENDPOINT", "true");
    expect(getAiProvider().status().state).toBe("ready");
  });

  it("agent 路由：DEMO 回答标 demo；未配置 503；只读模拟宿主 403", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("AGENT_API_BASE_URL", "");
    vi.stubEnv("AI_DEMO_PROVIDER", "1");
    const ok = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      body: JSON.stringify({
        patientId: "p01", question: "概述", context: { bed: "ICU-01" },
      }),
    }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ state: "demo", requiresReview: true });

    const readonly = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      headers: { "x-dashboard-demo-host": "readonly" },
      body: JSON.stringify({ patientId: "p01", question: "概述" }),
    }));
    expect(readonly.status).toBe(403);

    vi.stubEnv("AI_DEMO_PROVIDER", "");
    const status = await (await agentGET(new NextRequest("http://x/api/agent"))).json();
    // GET 无参数：状态与 Provider 选择一致
    expect(status).toMatchObject({ configured: false, state: "unconfigured" });
    const unconfigured = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      body: JSON.stringify({ patientId: "p01", question: "概述" }),
    }));
    expect(unconfigured.status).toBe(503);
    expect((await unconfigured.json()).state).toBe("unconfigured");
  });

  it("AI 嵌入块切患者清草稿已实现（核实回归）", () => {
    const source = readFileSync("components/AiFeaturesPanel.tsx", "utf8");
    // patientId 变化时 reset 并递增序号丢弃旧响应，防跨患者残留
    expect(source).toContain("seqRef.current += 1");
    expect(source).toContain("if (seq !== seqRef.current) return");
    expect(source).toContain("}, [patientId, fingerprint]);");
  });
});

describe("风险模型 Provider 状态", () => {
  it("ML：未返回/未启用 disabled，未运行不标可用", () => {
    expect(mlModelProviderStatus({ modelStatus: null })).toMatchObject({
      kind: "ml", state: "disabled", available: false,
    });
    expect(mlModelProviderStatus({
      modelStatus: {
        available: false, label: "模型不可用", detail: "权重缺失", version: null,
      },
    })).toMatchObject({ state: "disabled", available: false, detail: "权重缺失" });
  });

  it("ML：ready / 数据不足 not_evaluable / 查询失败 failed", () => {
    const readyStatus = {
      available: true, label: "模型可用", detail: null, version: "v1",
    };
    expect(mlModelProviderStatus({ modelStatus: readyStatus })).toMatchObject({
      state: "ready", available: true, version: "v1",
    });
    expect(mlModelProviderStatus({
      modelStatus: readyStatus, evaluable: false,
    })).toMatchObject({ state: "not_evaluable", available: false });
    expect(mlModelProviderStatus({
      modelStatus: readyStatus, error: new Error("后端 502"),
    })).toMatchObject({ state: "failed", available: false });
  });

  it("规则与 ML 分开：规则 ready 明示非 ML，数据不足不可评估", () => {
    expect(ruleProviderStatus(true)).toMatchObject({
      kind: "rule", state: "ready", available: true,
    });
    expect(ruleProviderStatus(true).label).toContain("非机器学习模型");
    expect(ruleProviderStatus(false)).toMatchObject({
      state: "not_evaluable", available: false,
    });
    const task = (level: RiskTaskResult["level"]) =>
      ({ level }) as RiskTaskResult;
    expect(riskTasksEvaluable([task("insufficient"), task("insufficient")]))
      .toBe(false);
    expect(riskTasksEvaluable([task("insufficient"), task("watch")])).toBe(true);
  });
});
