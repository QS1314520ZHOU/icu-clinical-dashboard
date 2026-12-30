import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  AiProviderError, AiTimeoutError, OpenAiCompatibleProvider,
  chatCompletionsUrl, getAiProvider, isPrivateOrLoopbackHost,
  resolveLlmConfig,
} from "@/lib/ai-provider";
import {
  AiFeatureError, isWriteQuestion, parseNlIntentByRules, runAiFeature,
  validateClassifiedIntent, validateLlmDraft, type LlmChatClient,
} from "@/lib/ai-features";
import { getAdapter } from "@/lib/adapters";
import { loadQuality } from "@/lib/platform-services";
import { POST as featuresPOST } from "@/app/api/ai/features/route";

/**
 * AI 五项功能后端回归：Provider 配置矩阵、chat completions mock、
 * 模板五项、数字编造校验回退、NL 白名单与写操作拒绝、路由授权与
 * DEMO 模板/真实未配置口径。LLM 与宿主校验均为可控模拟，非真实联调。
 */

const AI_ENV_KEYS = [
  "AI_ENABLED", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS",
  "AI_ALLOW_EXTERNAL_ENDPOINT", "AGENT_API_BASE_URL", "AGENT_API_TOKEN",
  "AI_DEMO_PROVIDER",
] as const;

function stubAiEnv(overrides: Record<string, string> = {}) {
  for (const key of AI_ENV_KEYS) vi.stubEnv(key, overrides[key] ?? "");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("LLM Provider 配置矩阵", () => {
  it("默认关；enabled 缺项列变量名不回显值", () => {
    expect(resolveLlmConfig({}).state).toBe("disabled");
    expect(resolveLlmConfig({ AI_ENABLED: "false" }).state).toBe("disabled");
    const missing = resolveLlmConfig({ AI_ENABLED: "true" });
    expect(missing.state).toBe("unconfigured");
    if (missing.state === "unconfigured") {
      expect(missing.missing).toEqual(["AI_BASE_URL", "AI_MODEL", "AI_API_KEY"]);
    }
    const partial = resolveLlmConfig({
      AI_ENABLED: "1", AI_BASE_URL: "http://127.0.0.1:11434",
      AI_MODEL: "m1",
    });
    expect(partial.state).toBe("unconfigured");
    if (partial.state === "unconfigured") {
      expect(partial.missing).toEqual(["AI_API_KEY"]);
      expect(partial.detail).not.toContain("11434");
    }
  });

  it("公网默认拒绝并说明批准路径；批准后放行", () => {
    const blocked = resolveLlmConfig({
      AI_ENABLED: "true", AI_BASE_URL: "https://api.example.com/v1",
      AI_MODEL: "m1", AI_API_KEY: "k",
    });
    expect(blocked.state).toBe("unconfigured");
    if (blocked.state === "unconfigured") {
      expect(blocked.detail).toContain("AI_ALLOW_EXTERNAL_ENDPOINT=true");
      expect(blocked.detail).toContain("院方批准");
      expect(blocked.detail).not.toContain("api.example.com");
    }
    const allowed = resolveLlmConfig({
      AI_ENABLED: "true", AI_BASE_URL: "https://api.example.com/v1",
      AI_MODEL: "m1", AI_API_KEY: "k", AI_ALLOW_EXTERNAL_ENDPOINT: "true",
    });
    expect(allowed).toMatchObject({ state: "ready", external: true });
  });

  it("内网/回环放行，公网 IP 与域名拒绝", () => {
    const ready = (base: string) => resolveLlmConfig({
      AI_ENABLED: "true", AI_BASE_URL: base, AI_MODEL: "m", AI_API_KEY: "k",
    }).state;
    expect(ready("http://127.0.0.1:11434")).toBe("ready");
    expect(ready("http://localhost:11434/v1")).toBe("ready");
    expect(ready("http://192.168.1.10:8000")).toBe("ready");
    expect(ready("http://10.0.0.5:8000")).toBe("ready");
    expect(ready("http://172.16.0.9:8000")).toBe("ready");
    expect(ready("http://172.31.255.1:8000")).toBe("ready");
    expect(ready("http://llm.hospital.local:8000")).toBe("ready");
    expect(ready("http://ollama:11434")).toBe("ready");
    expect(ready("http://[::1]:11434")).toBe("ready");
    expect(ready("http://172.32.0.9:8000")).toBe("unconfigured");
    expect(ready("http://8.8.8.8:8000")).toBe("unconfigured");
    expect(isPrivateOrLoopbackHost("example.com")).toBe(false);
    expect(isPrivateOrLoopbackHost("192.168.0.1")).toBe(true);
  });

  it("地址非法/含账号拒绝；超时解析有界", () => {
    const base = { AI_ENABLED: "true", AI_MODEL: "m", AI_API_KEY: "k" };
    expect(resolveLlmConfig({ ...base, AI_BASE_URL: "not a url" }).state)
      .toBe("unconfigured");
    const withPassword = resolveLlmConfig({
      ...base, AI_BASE_URL: "http://user:secret@127.0.0.1:8000",
    });
    expect(withPassword.state).toBe("unconfigured");
    if (withPassword.state === "unconfigured") {
      expect(withPassword.detail).not.toContain("secret");
    }
    expect(resolveLlmConfig({
      ...base, AI_BASE_URL: "http://127.0.0.1:8000", AI_TIMEOUT_MS: "5000",
    })).toMatchObject({ state: "ready", timeoutMs: 5000 });
    expect(resolveLlmConfig({
      ...base, AI_BASE_URL: "http://127.0.0.1:8000", AI_TIMEOUT_MS: "bogus",
    })).toMatchObject({ state: "ready", timeoutMs: 30_000 });
  });

  it("AI_* 优先于旧 AGENT_*；启用但不完整不静默回退", () => {
    vi.stubEnv("DATA_MODE", "demo");
    stubAiEnv({
      AI_ENABLED: "true", AI_BASE_URL: "http://127.0.0.1:11434",
      AI_MODEL: "local-model", AI_API_KEY: "k",
      AGENT_API_BASE_URL: "https://agent.example",
    });
    const provider = getAiProvider();
    expect(provider.kind).toBe("openai-compatible");
    expect(provider.status().label).toContain("已开通");
    expect(provider.status().label).toContain("local-model");

    stubAiEnv({
      AI_ENABLED: "true", AI_BASE_URL: "http://127.0.0.1:11434",
      AGENT_API_BASE_URL: "https://agent.example",
    });
    expect(getAiProvider().status()).toMatchObject({ state: "unconfigured" });
    expect(getAiProvider().status().detail).toContain("AI_MODEL");

    // 旧 AGENT 路径公网默认拒绝，批准或内网才放行
    stubAiEnv({ AGENT_API_BASE_URL: "https://agent.example" });
    expect(getAiProvider().kind).toBe("unconfigured");
    expect(getAiProvider().status().detail)
      .toContain("AI_ALLOW_EXTERNAL_ENDPOINT=true");
    stubAiEnv({
      AGENT_API_BASE_URL: "https://agent.example",
      AI_ALLOW_EXTERNAL_ENDPOINT: "true",
    });
    expect(getAiProvider().kind).toBe("http");
    stubAiEnv({ AGENT_API_BASE_URL: "http://192.168.1.20:8000" });
    expect(getAiProvider().kind).toBe("http");
    stubAiEnv();
    expect(getAiProvider().status().label).toContain("未开通");
  });
});

describe("OpenAI 兼容 chat completions", () => {
  it("URL 拼接：/v1 结尾不重复，否则补 /v1", () => {
    expect(chatCompletionsUrl("http://127.0.0.1:11434"))
      .toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(chatCompletionsUrl("http://127.0.0.1:11434/v1/"))
      .toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(chatCompletionsUrl("http://host/llm"))
      .toBe("http://host/llm/v1/chat/completions");
  });

  it("成功：Bearer key、model/messages、解析 choices content", async () => {
    const fetchFn = vi.fn(async () => Response.json({
      model: "resp-model",
      choices: [{ message: { content: "整理草稿" } }],
    })) as unknown as typeof fetch;
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://127.0.0.1:11434", model: "m1", apiKey: "test-key",
      fetchFn,
    });
    const result = await provider.chat([{ role: "user", content: "hi" }]);
    expect(result).toEqual({ content: "整理草稿", model: "resp-model" });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>)
      .mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization)
      .toBe("Bearer test-key");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("m1");
    expect(body.stream).toBe(false);
  });

  it("失败/坏响应/超时走既有错误类型", async () => {
    const make = (fetchFn: typeof fetch, timeoutMs?: number) =>
      new OpenAiCompatibleProvider({
        baseUrl: "http://127.0.0.1:11434", model: "m1", apiKey: "k",
        fetchFn, timeoutMs,
      });
    await expect(make((async () =>
      new Response("err", { status: 500 })) as typeof fetch)
      .chat([{ role: "user", content: "x" }]))
      .rejects.toThrow(AiProviderError);
    await expect(make((async () =>
      new Response("not-json", { status: 200 })) as typeof fetch)
      .chat([{ role: "user", content: "x" }]))
      .rejects.toThrow(AiProviderError);
    await expect(make((async () =>
      Response.json({ choices: [] })) as typeof fetch)
      .chat([{ role: "user", content: "x" }]))
      .rejects.toThrow(AiProviderError);
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      })) as unknown as typeof fetch;
    await expect(make(hanging, 20).chat([{ role: "user", content: "x" }]))
      .rejects.toThrow(AiTimeoutError);
  });

  it("ask() 走 LLM 且标识不进模型、system 限定待审核不下医嘱", async () => {
    let sentBody = "";
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sentBody = String(init.body);
      return Response.json({
        model: "m1", choices: [{ message: { content: "草稿" } }],
      });
    }) as unknown as typeof fetch;
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://127.0.0.1:11434/v1", model: "m1", apiKey: "k",
      fetchFn,
    });
    const result = await provider.ask({
      patientId: "p-secret-id", stayId: "s-secret-id", question: "概述",
      context: {
        name: "王建国", mrn: "MRN123", bed: "ICU-01", sofa: 9,
        nested: { patientName: "王建国", lactate: 3.2 },
      },
    });
    expect(result).toMatchObject({ state: "ready", requiresReview: true });
    expect(sentBody).not.toContain("王建国");
    expect(sentBody).not.toContain("MRN123");
    expect(sentBody).not.toContain("p-secret-id");
    expect(sentBody).not.toContain("ICU-01");
    expect(sentBody).toContain("待人工审核");
    expect(sentBody).toContain("不得下医嘱");
  });
});

describe("模型输出校验", () => {
  it("数字归一化：逗号/百分号/小数互认", () => {
    expect(validateLlmDraft(
      "共 1200 条，完成率 0.4。", "共 1,200 条，完成率 40%。").ok).toBe(true);
    expect(validateLlmDraft(
      "完成率 40%。", "比例 0.4。").ok).toBe(true);
    expect(validateLlmDraft(
      "SOFA 9 分。", "SOFA 9 / 24。").ok).toBe(true);
  });

  it("编造数字/剂量指令/确诊/标识均失败", () => {
    expect(validateLlmDraft("SOFA 99 分。", "SOFA 9 / 24。").ok).toBe(false);
    expect(validateLlmDraft(
      "建议给予某药 500 mg。", "事实 500。").ok).toBe(false);
    expect(validateLlmDraft(
      "建议使用抗生素。", "事实。").ok).toBe(false);
    expect(validateLlmDraft(
      "该患者确诊脓毒症。", "筛查触发。").ok).toBe(false);
    expect(validateLlmDraft(
      "王建国病情稳定。", "该患者病情稳定。", ["王建国"]).ok).toBe(false);
    expect(validateLlmDraft(
      "待人工审核 pending_review 不进分母。", "待复核不进分母。").ok).toBe(false);
    expect(validateLlmDraft(
      "SOFA 9 分，Bundle 未完成。", "SOFA 9 分。").ok).toBe(true);
    // 核查类建议不误伤
    expect(validateLlmDraft(
      "建议人工复核乳酸 4.1 mmol/L，建议核查是否使用血管活性药。",
      "乳酸 4.1 mmol/L。").ok).toBe(true);
  });
});

describe("五项模板生成（DEMO 未配置 LLM）", () => {
  const demoDeps = { llm: null, dataModeOverride: "demo" as const };

  it("patient-summary / alert-explain / dept-report / quality-attribution", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const summary = await runAiFeature(
      { feature: "patient-summary", patientId: "p01" }, demoDeps);
    expect(summary).toMatchObject({
      mode: "template", model: null, requiresReview: true, demo: true,
      intent: null, rows: null,
    });
    expect(summary.label).toContain("模板生成");
    expect(summary.label).toContain("演示");
    expect(summary.draft).toContain("SOFA");
    expect(summary.draft).toContain("待人工审核");

    const alerts = await getAdapter().getAlerts({});
    expect(alerts.length).toBeGreaterThan(0);
    const explain = await runAiFeature(
      { feature: "alert-explain", alertId: alerts[0].id }, demoDeps);
    expect(explain.draft).toContain("触发依据");
    expect(explain.draft).toContain("建议核查项");
    expect(explain.draft).toContain("不给处置医嘱");

    const daily = await runAiFeature(
      { feature: "dept-report", reportType: "daily" }, demoDeps);
    expect(daily.draft).toContain("科室日报");
    const weekly = await runAiFeature(
      { feature: "dept-report", reportType: "weekly" }, demoDeps);
    expect(weekly.draft).toContain("科室周报");
    expect(weekly.draft).toMatch(/演示 派生|数据窗受限/);

    const quality = await runAiFeature(
      { feature: "quality-attribution" }, demoDeps);
    expect(quality.draft).toContain("待复核不进正式分母");
    expect(quality.draft).toContain("完成状态未知进分母、不计完成、单列");
    expect(quality.draft).toContain("待复核");
  });

  it("患者/预警不存在 404；质控未接通 503 如实", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    await expect(runAiFeature(
      { feature: "patient-summary", patientId: "p999" }, demoDeps))
      .rejects.toMatchObject({ status: 404, code: "patient_not_found" });
    await expect(runAiFeature(
      { feature: "alert-explain", alertId: "alert-nope" }, demoDeps))
      .rejects.toMatchObject({ status: 404, code: "alert_not_found" });
    await expect(runAiFeature(
      { feature: "quality-attribution" },
      {
        ...demoDeps,
        loadQualityFn: async () => ({
          mode: "real" as const, summary: null,
          unavailableReason: "真实模式未配置 QUALITY_API_BASE_URL，ICU-05 正式统计未接通。",
        }),
      }))
      .rejects.toMatchObject({ status: 503, code: "quality_unavailable" });
  });

  it("完成率被抑制时明说不可归因、只分析分项", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const summary = (await loadQuality()).summary!;
    const suppressed = {
      ...summary, rate: null, rateSuppressed: true,
      trend: summary.trend.map((t) => ({ ...t, rate: null })),
    };
    const result = await runAiFeature(
      { feature: "quality-attribution" },
      {
        ...demoDeps,
        loadQualityFn: async () => ({
          mode: "demo" as const, summary: suppressed,
          unavailableReason: null,
        }),
      });
    expect(result.draft).toContain("不可归因完成率");
    expect(result.missing.join()).toContain("不可归因");
  });

  it("真实模式未配置 LLM 返回 ai_unconfigured 不生成", async () => {
    vi.stubEnv("DATA_MODE", "demo"); // 适配层仍演示，override 模拟真实口径
    await expect(runAiFeature(
      { feature: "dept-report", reportType: "daily" },
      { llm: null, dataModeOverride: "real" }))
      .rejects.toMatchObject({ status: 503, code: "ai_unconfigured" });
    await expect(runAiFeature(
      { feature: "dept-report", reportType: "daily" },
      { llm: null, dataModeOverride: "real" }))
      .rejects.toThrow(AiFeatureError);
  });
});

describe("LLM 整理与回退", () => {
  function fakeLlm(
    respond: (call: number) => string,
  ): LlmChatClient & { prompts: string[] } {
    const prompts: string[] = [];
    return {
      model: "fake-model",
      prompts,
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: respond(prompts.length), model: "fake-model" };
      },
    };
  }

  it("成功：mode=llm、label 含 AI生成与模型名、事实脱敏", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const llm = fakeLlm(() => "该患者病情已整理，待人工审核。");
    const result = await runAiFeature(
      { feature: "patient-summary", patientId: "p01" },
      { llm, dataModeOverride: "demo" });
    expect(result).toMatchObject({
      mode: "llm", model: "fake-model", fallbackReason: null,
    });
    expect(result.label).toContain("AI生成");
    expect(result.label).toContain("fake-model");
    expect(llm.prompts[0]).toContain("该患者");
    expect(llm.prompts[0]).not.toContain("王建国");
    expect(llm.prompts[0]).not.toContain("ICU-01");
    // SOFA 依据中的升压药剂量不喂模型
    expect(llm.prompts[0]).not.toMatch(/µg\/kg\/min/);
  });

  it("编造数字/调用失败/超时回退模板并写 fallbackReason", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const fabricated = await runAiFeature(
      { feature: "dept-report" },
      { llm: fakeLlm(() => "在科 999 人。"), dataModeOverride: "demo" });
    expect(fabricated.mode).toBe("template");
    expect(fabricated.fallbackReason).toContain("校验未通过");
    expect(fabricated.draft).not.toContain("999");

    const failing: LlmChatClient = {
      model: "fake-model",
      async chat() { throw new AiProviderError("AI 服务返回 500"); },
    };
    const failed = await runAiFeature(
      { feature: "dept-report" },
      { llm: failing, dataModeOverride: "real" });
    expect(failed.mode).toBe("template");
    expect(failed.fallbackReason).toContain("调用失败");

    const timingOut: LlmChatClient = {
      model: "fake-model",
      async chat() { throw new AiTimeoutError(30000); },
    };
    const timedOut = await runAiFeature(
      { feature: "dept-report" },
      { llm: timingOut, dataModeOverride: "real" });
    expect(timedOut.mode).toBe("template");
    expect(timedOut.fallbackReason).toContain("超时");
  });
});

describe("自然语言查询白名单", () => {
  const demoDeps = { llm: null, dataModeOverride: "demo" as const };

  it("规则解析覆盖规定问法与阈值", () => {
    expect(parseNlIntentByRules("今天谁 SOFA 涨了")?.code)
      .toBe("sofa_increased");
    expect(parseNlIntentByRules("Bundle 未完成有哪些")?.code)
      .toBe("bundle_incomplete");
    expect(parseNlIntentByRules("高风险有哪些")?.code).toBe("high_risk");
    expect(parseNlIntentByRules("待处理预警有哪些")?.code)
      .toBe("pending_alerts");
    expect(parseNlIntentByRules("脓毒症筛查触发的有哪些")?.code)
      .toBe("sepsis_triggered");
    expect(parseNlIntentByRules("质控完成率多少")?.code)
      .toBe("quality_rate");
    expect(parseNlIntentByRules("SOFA≥8 的有哪些"))
      .toEqual({ code: "sofa_above", params: { threshold: 8, op: ">=" } });
    expect(parseNlIntentByRules("SOFA 超过 8 分的有哪些")?.params)
      .toEqual({ threshold: 8, op: ">" });
    expect(parseNlIntentByRules("乳酸>4 的有哪些")?.params)
      .toEqual({ threshold: 4, op: ">" });
    expect(parseNlIntentByRules("乳酸高的有哪些")?.params)
      .toEqual({ threshold: 2, op: ">" });
    expect(parseNlIntentByRules("今天天气怎么样")).toBeNull();
    expect(parseNlIntentByRules("SOFA≥99 的有哪些")).toBeNull();
  });

  it("写操作拒绝只查不改；待签收查询不误伤", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    expect(isWriteQuestion("把这个预警删除")).toBe(true);
    expect(isWriteQuestion("给 p01 下医嘱")).toBe(true);
    expect(isWriteQuestion("待签收预警有哪些")).toBe(false);
    const refused = await runAiFeature(
      { feature: "nl-query", question: "把待处理预警全部确认掉并删除" },
      { llm: null, dataModeOverride: "real" });
    expect(refused.intent?.code).toBe("write_refused");
    expect(refused.rows).toBeNull();
    expect(refused.draft).toContain("只查不改");
  });

  it("确定性执行 rows 含床号姓名；未识别不执行", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const sofa = await runAiFeature(
      { feature: "nl-query", question: "今天谁 SOFA 涨了" }, demoDeps);
    expect(sofa.intent?.code).toBe("sofa_increased");
    expect(sofa.rows!.length).toBeGreaterThan(0);
    expect(sofa.rows![0].bed).toBeTruthy();
    expect(sofa.rows![0].detail).toContain("基线");

    const bundle = await runAiFeature(
      { feature: "nl-query", question: "Bundle 未完成有哪些" }, demoDeps);
    expect(bundle.intent?.code).toBe("bundle_incomplete");
    expect(bundle.rows!.length).toBeGreaterThan(0);
    expect(bundle.draft).toContain("不进正式分母");

    const unknown = await runAiFeature(
      { feature: "nl-query", question: "今天天气怎么样" }, demoDeps);
    expect(unknown.intent).toBeNull();
    expect(unknown.rows).toBeNull();
    expect(unknown.draft).toContain("未识别");
  });

  it("模型分类严格 JSON 白名单校验；rows 不喂模型", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    expect(validateClassifiedIntent(
      { code: "sofa_above", params: { threshold: 99 } })).toBeNull();
    expect(validateClassifiedIntent(
      { code: "lactate_above", params: { threshold: 100 } })).toBeNull();
    expect(validateClassifiedIntent({ code: "drop_table" })).toBeNull();
    expect(validateClassifiedIntent(
      { code: "sofa_above", params: { threshold: 8, op: ">" } }))
      .toEqual({ code: "sofa_above", params: { threshold: 8, op: ">" } });

    const prompts: string[] = [];
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return prompts.length === 1
          ? {
              content: '{"code":"sofa_increased","params":{}}',
              model: "fake-model",
            }
          : { content: "查询结果已汇总，待人工审核。", model: "fake-model" };
      },
    };
    const result = await runAiFeature(
      { feature: "nl-query", question: "哪些人器官功能在变差" },
      { llm, dataModeOverride: "demo" });
    expect(result.intent?.code).toBe("sofa_increased");
    expect(result.mode).toBe("llm");
    expect(result.rows!.length).toBeGreaterThan(0);
    // 润色提示只含聚合，不含 rows 的床号/姓名
    expect(prompts[1]).not.toContain("王建国");
    expect(prompts[1]).not.toContain("ICU-01");
  });
});

describe("POST /api/ai/features 路由", () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    featuresPOST(new NextRequest("http://x/api/ai/features", {
      method: "POST", headers, body: JSON.stringify(body),
    }));

  function stubDemo() {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    stubAiEnv();
  }

  it("DEMO 未配置 LLM 模板 200，契约字段齐全", async () => {
    stubDemo();
    const res = await post({ feature: "patient-summary", patientId: "p01" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      feature: "patient-summary", mode: "template", model: null,
      requiresReview: true, demo: true, intent: null, rows: null,
    });
    expect(body.label).toContain("模板生成");
    expect(body.label).toContain("演示");
    expect(Array.isArray(body.citations)).toBe(true);
    expect(Array.isArray(body.missing)).toBe(true);
    expect(typeof body.draft).toBe("string");
  });

  it("无 agent:use 403；quality-attribution 额外要 quality:read", async () => {
    stubDemo();
    const readonly = await post(
      { feature: "dept-report" }, { "x-dashboard-demo-host": "readonly" });
    expect(readonly.status).toBe(403);

    const noQuality = await post(
      { feature: "quality-attribution" },
      { "x-dashboard-demo-host": "alert-write" });
    expect(noQuality.status).toBe(403);
    expect((await noQuality.json()).code).toBe("host_permission_denied");

    const full = await post({ feature: "quality-attribution" });
    expect(full.status).toBe(200);
  });

  it("参数严格校验：未知字段/枚举/长度/周期 400", async () => {
    stubDemo();
    expect((await post({ feature: "dept-report", context: {} })).status)
      .toBe(400);
    expect((await post({ feature: "bogus" })).status).toBe(400);
    expect((await post({ feature: "patient-summary" })).status).toBe(400);
    expect((await post({
      feature: "patient-summary", patientId: "p 01",
    })).status).toBe(400);
    expect((await post({
      feature: "nl-query", question: "问".repeat(501),
    })).status).toBe(400);
    expect((await post({
      feature: "quality-attribution", period: "2026-13",
    })).status).toBe(400);
    expect((await post({
      feature: "dept-report", reportType: "monthly",
    })).status).toBe(400);
    // 契约内无关字段格式合法时忽略，不误伤前端统一传参
    expect((await post({
      feature: "dept-report", patientId: "p01", period: "2026-12",
    })).status).toBe(200);
  });

  it("患者/预警不存在 404", async () => {
    stubDemo();
    const patient = await post(
      { feature: "patient-summary", patientId: "p999" });
    expect(patient.status).toBe(404);
    expect((await patient.json()).code).toBe("patient_not_found");
    const alert = await post(
      { feature: "alert-explain", alertId: "alert-nope" });
    expect(alert.status).toBe(404);
    expect((await alert.json()).code).toBe("alert_not_found");
  });

  it("DEMO 配置 LLM 走 chat completions 返回 mode=llm", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    stubAiEnv({
      AI_ENABLED: "true", AI_BASE_URL: "http://127.0.0.1:11434",
      AI_MODEL: "test-model", AI_API_KEY: "test-key",
    });
    const fetchFn = vi.fn(async () => Response.json({
      model: "test-model",
      choices: [{ message: { content: "科室汇总已整理，待人工审核。" } }],
    }));
    vi.stubGlobal("fetch", fetchFn);
    const res = await post({ feature: "dept-report", reportType: "daily" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ mode: "llm", model: "test-model" });
    expect(body.label).toContain("AI生成");
    expect(body.label).toContain("test-model");
    const [url, init] = fetchFn.mock.calls[0] as unknown as
      [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization)
      .toBe("Bearer test-key");
  });

  it("真实模式：未配置 AI 503 ai_unconfigured；患者限定聚合 403；范围外患者 403", async () => {
    const now = Date.now();
    const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const dataset = {
      totalBeds: 2,
      patients: [{
        externalPatientId: "e1", name: "模拟患者甲", sex: "男",
        diagnosis: "模拟诊断",
      }],
      stays: [{
        externalStayId: "s1", externalPatientId: "e1", bed: "ICU-01",
        admitTime: iso(-2 * 86400_000),
      }],
      observations: [{
        externalStayId: "s1", code: "hr", time: iso(-3600_000),
        value: 88, unit: "bpm",
      }],
      interventions: [],
    };
    const grants: Record<string, unknown> = {
      full: {
        permissions: ["page:read", "agent:use", "quality:read"],
        deptCodes: ["ICU"],
      },
      scoped: {
        permissions: ["page:read", "agent:use", "quality:read"],
        deptCodes: ["ICU"], patientId: "someone-else",
      },
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.startsWith("https://host.example/verify")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as
          { grantToken?: string };
        const grant = body.grantToken ? grants[body.grantToken] : undefined;
        return grant
          ? Response.json(grant) : new Response("{}", { status: 401 });
      }
      if (href.includes("/api/clinical/dataset")) {
        return Response.json(dataset);
      }
      if (href.includes("/api/clinical/alerts")) {
        return new Response("{}", { status: 404 });
      }
      return new Response("{}", { status: 404 });
    }));
    vi.stubEnv("DATA_MODE", "real");
    vi.stubEnv("HOST_AUTH_VERIFY_URL", "https://host.example/verify");
    vi.stubEnv("CLINICAL_DEPT_CODE", "ICU");
    vi.stubEnv("CLINICAL_API_BASE_URL", "https://clinical.example");
    vi.stubEnv("CLINICAL_API_KIND", "clinical");
    vi.stubEnv("CLINICAL_API_TOKEN", "");
    vi.stubEnv("QUALITY_API_BASE_URL", "");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    stubAiEnv();

    const unconfigured = await post(
      { feature: "dept-report" }, { "x-host-grant-token": "full" });
    expect(unconfigured.status).toBe(503);
    expect((await unconfigured.json()).code).toBe("ai_unconfigured");

    const qualityDown = await post(
      { feature: "quality-attribution" }, { "x-host-grant-token": "full" });
    expect(qualityDown.status).toBe(503);
    expect((await qualityDown.json()).code).toBe("quality_unavailable");

    const aggregate = await post(
      { feature: "dept-report" }, { "x-host-grant-token": "scoped" });
    expect(aggregate.status).toBe(403);

    const outOfScope = await post(
      { feature: "patient-summary", patientId: "p01" },
      { "x-host-grant-token": "scoped" });
    expect(outOfScope.status).toBe(403);
  });
});

describe("新增六项患者 AI（DEMO 模板）", () => {
  const demoDeps = { llm: null, dataModeOverride: "demo" as const };
  const cases = [
    ["handover-draft", "交班草稿", "建议核查"],
    ["rounds-points", "查房要点", "重点关注"],
    ["order-check", "医嘱核查提示", "不下医嘱"],
    ["lab-interpretation", "检验异常解读", "参考"],
    ["transfer-summary", "转科/出院小结", "待人工填写"],
    ["family-communication", "家属沟通要点", "不作确定性承诺"],
  ] as const;

  it("六项模板生成、中文人话、待人工审核", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    for (const [feature, title, keyword] of cases) {
      const result = await runAiFeature(
        { feature, patientId: "p01" }, demoDeps);
      expect(result.mode).toBe("template");
      expect(result.requiresReview).toBe(true);
      expect(result.draft).toContain(title);
      expect(result.draft).toContain(keyword);
      expect(result.draft).toContain("待人工审核");
      expect(result.draft).not.toMatch(/pending_review|patientId|stayId/);
    }
  });

  it("患者不存在 404；真实未配置 503", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    await expect(runAiFeature(
      { feature: "handover-draft", patientId: "p999" }, demoDeps))
      .rejects.toMatchObject({ status: 404 });
    await expect(runAiFeature(
      { feature: "family-communication", patientId: "p01" },
      { llm: null, dataModeOverride: "real" }))
      .rejects.toMatchObject({ status: 503, code: "ai_unconfigured" });
  });

  it("LLM 事实脱敏：无姓名床号", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const prompts: string[] = [];
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: "该患者交班要点已整理，待人工审核。", model: "fake-model" };
      },
    };
    const result = await runAiFeature(
      { feature: "handover-draft", patientId: "p01" },
      { llm, dataModeOverride: "demo" });
    expect(result.mode).toBe("llm");
    expect(prompts[0]).not.toContain("王建国");
    expect(prompts[0]).not.toContain("ICU-01");
  });
});
