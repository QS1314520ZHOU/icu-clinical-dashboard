import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  HttpAiProvider, getAiProvider, sanitizeAiContext, scrubSensitiveText,
} from "@/lib/ai-provider";
import {
  runAiFeature, validateLlmDraft, type LlmChatClient,
} from "@/lib/ai-features";
import { getAdapter } from "@/lib/adapters";
import { POST as featuresPOST } from "@/app/api/ai/features/route";
import { POST as agentPOST } from "@/app/api/agent/route";

/**
 * AI 授权/脱敏修复回归：stay-only 聚合旁路、verifiedStayId 回写、
 * /api/agent 服务端组装+输出校验+旧路径公网拒绝、质控权限、
 * 输出校验加严、事实/问题清洗。均为可控模拟，非真实联调。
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

const features = (body: unknown, headers: Record<string, string> = {}) =>
  featuresPOST(new NextRequest("http://x/api/ai/features", {
    method: "POST", headers, body: JSON.stringify(body),
  }));
const agent = (body: unknown, headers: Record<string, string> = {}) =>
  agentPOST(new NextRequest("http://x/api/agent", {
    method: "POST", headers, body: JSON.stringify(body),
  }));

describe("输出校验加严", () => {
  const facts = "SOFA 9 分，乳酸 4.1 mmol/L，速率 20 毫升每小时。";
  it("中文数字剂量拦截", () => {
    for (const draft of [
      "给予胰岛素十单位。", "口服两片。", "剂量五百毫克。",
      "输注二十毫升。", "二点五毫克即可。", "一个单位皮下注射。",
      "口服 2 片。",
    ]) {
      expect(validateLlmDraft(draft, facts).ok, draft).toBe(false);
    }
  });
  it("速率/参数调整指令拦截，核查表述不误伤", () => {
    for (const draft of [
      "将泵速调高。", "速率调至 30 毫升每小时。", "提高氧流量。",
      "调整呼吸机参数。", "FiO₂ 调低一些。", "调氧流量。",
    ]) {
      expect(validateLlmDraft(draft, facts).ok, draft).toBe(false);
    }
    expect(validateLlmDraft(
      "建议核查泵速记录与氧流量记录是否同步，速率 20 毫升每小时。",
      facts).ok).toBe(true);
    expect(validateLlmDraft("不得调整速率参数。", facts).ok).toBe(true);
  });
  it("停用/拔管等处置指令拦截，描述与否定不误伤", () => {
    for (const draft of [
      "建议停用血管活性药。", "应拔管。", "立即脱机。",
      "停用该药。", "考虑输血。", "需要插管。", "建议拔掉气管插管。",
    ]) {
      expect(validateLlmDraft(draft, facts).ok, draft).toBe(false);
    }
    expect(validateLlmDraft(
      "拔管后观察呼吸情况，暂不拔管的理由已记录。", facts).ok).toBe(true);
    expect(validateLlmDraft("不建议停用当前治疗。", facts).ok).toBe(true);
  });
  it("诊断为/就是确诊句式拦截", () => {
    for (const draft of [
      "该患者诊断为脓毒症。", "这就是感染性休克。",
      "就是肺炎。", "判定为呼吸衰竭。",
    ]) {
      expect(validateLlmDraft(draft, facts).ok, draft).toBe(false);
    }
    expect(validateLlmDraft(
      "记录诊断尚不明确，筛查触发不等于诊断。", facts).ok).toBe(true);
  });
  it("forbiddenStrings 单字也查", () => {
    expect(validateLlmDraft("王某病情稳定。", facts, ["王"]).ok).toBe(false);
    expect(validateLlmDraft("病情稳定。", facts, ["王"]).ok).toBe(true);
  });
});

describe("值级脱敏工具", () => {
  it("自由文本清洗电话/身份证/住院号样式", () => {
    const scrubbed = scrubSensitiveText(
      "家属电话13812345678，座机010-12345678，"
      + "身份证110101199001011234，住院号：87654321，编号 123456789。");
    expect(scrubbed).not.toContain("13812345678");
    expect(scrubbed).not.toContain("010-12345678");
    expect(scrubbed).not.toContain("110101199001011234");
    expect(scrubbed).not.toContain("87654321");
    expect(scrubbed).not.toContain("123456789");
    expect(scrubbed).toContain("[已脱敏]");
    // 临床短数字不受影响
    expect(scrubSensitiveText("SOFA 9 分，乳酸 4.1。"))
      .toBe("SOFA 9 分，乳酸 4.1。");
  });

  it("上下文标识键变体剔除、字符串值清洗", () => {
    const cleaned = sanitizeAiContext({
      patient_name: "王建国", "姓名": "王建国", mobilePhone: "13812345678",
      id_card: "110101199001011234", admission_no: "87654321",
      bedNo: "ICU-01", note: "联系电话13812345678",
      nested: { patientId: "p01", stay_id: "s01", lactate: 4.1 },
      sofa: 9,
    }) as Record<string, unknown>;
    const text = JSON.stringify(cleaned);
    for (const secret of [
      "王建国", "13812345678", "110101199001011234", "87654321",
      "ICU-01", "p01", "s01",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(cleaned.sofa).toBe(9);
    expect((cleaned.nested as Record<string, unknown>).lactate).toBe(4.1);
  });
});

describe("质控权限（agent:use 不含 quality:read）", () => {
  it("dept-report 与 nl-query 质控意图无 quality:read 403", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    stubAiEnv();
    const noQuality = { "x-dashboard-demo-host": "alert-write" };
    for (const body of [
      { feature: "dept-report" },
      { feature: "nl-query", question: "质控完成率多少" },
      { feature: "nl-query", question: "Bundle 未完成有哪些" },
    ]) {
      const res = await features(body, noQuality);
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect((await res.json()).code).toBe("host_permission_denied");
    }
    // 非质控意图不受影响；全权限 dept-report 正常
    expect((await features(
      { feature: "nl-query", question: "高风险有哪些" }, noQuality,
    )).status).toBe(200);
    expect((await features({ feature: "dept-report" })).status).toBe(200);
  });

  it("模型分类命中的质控意图同样按 qualityReadAllowed 拒绝", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat() {
        return {
          content: '{"code":"quality_rate","params":{}}',
          model: "fake-model",
        };
      },
    };
    await expect(runAiFeature(
      {
        feature: "nl-query", question: "达标情况如何",
        qualityReadAllowed: false,
      },
      { llm, dataModeOverride: "demo" }))
      .rejects.toMatchObject({ status: 403, code: "host_permission_denied" });
  });
});

describe("事实与 NL 问题清洗", () => {
  it("NL 问题原文喂分类模型前清洗标识样式", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const prompts: string[] = [];
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return prompts.length === 1
          ? { content: '{"code":"high_risk","params":{}}', model: "fake-model" }
          : { content: "查询结果已汇总，待人工审核。", model: "fake-model" };
      },
    };
    await runAiFeature(
      {
        feature: "nl-query",
        question: "电话13812345678住院号：87654321的人器官功能如何",
      },
      { llm, dataModeOverride: "demo" });
    expect(prompts[0]).not.toContain("13812345678");
    expect(prompts[0]).not.toContain("87654321");
    expect(prompts[0]).toContain("[已脱敏]");
  });

  it("事实自由文本喂模型前清洗并剔除已知标识", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const detail = {
      patient: {
        id: "p01", name: "王建国", age: 68, sex: "男",
        diagnosis: "王建国肺部感染，家属电话13812345678，"
          + "住院号：87654321，身份证110101199001011234",
        mrn: "MRN123", admissionNo: "87654321",
      },
      stay: { id: "s01", bed: "ICU-01" },
      snapshot: {
        hour: 24, time: "2026-12-28T00:00:00.000Z", risk: "warn",
        riskDetail: { uncertain: false, reasons: [] },
        sofa: {
          total: 9, complete: true, missingOrgans: [], partialOrgans: [],
          subScores: [],
        },
        qsofa: { total: 2 },
        sepsis: { triggered: true, reasons: [], missing: [] },
        baselineSofa: 5, baselineComplete: true, peakSofa: 9,
        latest: {}, earlyWarning: { signals: [] }, staleMetrics: [],
      },
      series: {}, scoreHistory: [], alerts: [], interventions: [],
    };
    const prompts: string[] = [];
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: "该患者病情已整理，待人工审核。", model: "fake-model" };
      },
    };
    const result = await runAiFeature(
      { feature: "patient-summary", patientId: "p01" },
      {
        llm, dataModeOverride: "demo",
        adapter: {
          getOverview: async () => { throw new Error("unused"); },
          getPatientDetail: async () => detail as never,
          getAlerts: async () => [],
        },
      });
    expect(result.mode).toBe("llm");
    for (const secret of [
      "王建国", "13812345678", "87654321", "110101199001011234", "ICU-01",
    ]) {
      expect(prompts[0]).not.toContain(secret);
    }
    expect(prompts[0]).toContain("[已脱敏]");
  });
});

describe("/api/agent 服务端组装与输出校验", () => {
  function stubDemoAgent(overrides: Record<string, string> = {}) {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    stubAiEnv({ AI_DEMO_PROVIDER: "1", ...overrides });
  }

  it("前端 context 自由文本不喂模型，服务端组装脱敏上下文", async () => {
    stubDemoAgent();
    const res = await agent({
      patientId: "p01",
      question: "概述，家属电话13812345678",
      context: {
        name: "王建国", phone: "13812345678",
        note: "前端注入标记住院号：87654321",
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.state).toBe("demo");
    expect(body.answer).not.toContain("前端注入标记");
    expect(body.answer).not.toContain("13812345678");
    expect(body.answer).not.toContain("87654321");
    expect(body.answer).not.toContain("王建国");
    expect(body.answer).not.toContain("ICU-01");
    // 服务端组装的截面事实（诊断/风险）进入回答
    expect(body.answer).toContain("诊断");
  });

  it("患者不存在 404，不调用 Provider 生成假结果", async () => {
    stubDemoAgent();
    const res = await agent({ patientId: "p999", question: "概述" });
    expect(res.status).toBe(404);
  });

  it("LLM 输出不合格拒绝明示且不回原文", async () => {
    stubDemoAgent({
      AI_DEMO_PROVIDER: "",
      AI_ENABLED: "true", AI_BASE_URL: "http://127.0.0.1:11434",
      AI_MODEL: "test-model", AI_API_KEY: "test-key",
    });
    for (const bad of [
      "建议给予某药十单位。",
      "该患者诊断为脓毒症。",
      "心率 999 次每分。",
      "王建国病情稳定。",
    ]) {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({
        model: "test-model",
        choices: [{ message: { content: bad } }],
      })));
      const res = await agent({ patientId: "p01", question: "概述" });
      expect(res.status, bad).toBe(502);
      const body = await res.json();
      expect(body.code).toBe("ai_output_rejected");
      expect(body.error).toContain("校验未通过");
      expect(JSON.stringify(body)).not.toContain(bad);
    }
  });

  it("旧 AGENT 路径不发送原始标识，问题与上下文先脱敏", async () => {
    const fetchFn = vi.fn(async () => Response.json({
      answer: "整理结果", citations: ["模拟来源"], model: "mock",
    })) as unknown as typeof fetch;
    const provider = new HttpAiProvider({
      baseUrl: "http://192.168.1.20:8000", fetchFn,
    });
    await provider.ask({
      patientId: "p-secret", stayId: "s-secret",
      question: "电话13812345678的患者概况",
      context: { patient_name: "王建国", note: "住院号：87654321", sofa: 9 },
    });
    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>)
      .mock.calls[0] as [string, RequestInit];
    const sent = String(init.body);
    for (const secret of [
      "p-secret", "s-secret", "13812345678", "王建国", "87654321",
    ]) {
      expect(sent).not.toContain(secret);
    }
    expect(JSON.parse(sent).context.sofa).toBe(9);
  });

  it("旧 AGENT 公网默认拒绝，批准/内网放行", () => {
    vi.stubEnv("DATA_MODE", "real");
    stubAiEnv({ AGENT_API_BASE_URL: "https://agent.example" });
    expect(getAiProvider().kind).toBe("unconfigured");
    expect(getAiProvider().status().detail)
      .toContain("AI_ALLOW_EXTERNAL_ENDPOINT=true");
    stubAiEnv({
      AGENT_API_BASE_URL: "https://agent.example",
      AI_ALLOW_EXTERNAL_ENDPOINT: "true",
    });
    expect(getAiProvider().kind).toBe("http");
    stubAiEnv({ AGENT_API_BASE_URL: "http://agent.internal:8000" });
    expect(getAiProvider().kind).toBe("http");
    stubAiEnv({ AGENT_API_BASE_URL: "not a url" });
    expect(getAiProvider().kind).toBe("unconfigured");
  });
});

describe("stay-only 聚合旁路与 verifiedStayId 回写（真实模式模拟宿主）", () => {
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  const dataset = {
    totalBeds: 2,
    patients: [{
      externalPatientId: "e1", name: "模拟患者甲", sex: "男",
      diagnosis: "模拟诊断",
    }],
    stays: [
      {
        externalStayId: "s1-old", externalPatientId: "e1", bed: "ICU-09",
        admitTime: iso(-20 * 86400_000), dischargeTime: iso(-15 * 86400_000),
      },
      {
        externalStayId: "s1", externalPatientId: "e1", bed: "ICU-01",
        admitTime: iso(-2 * 86400_000),
      },
    ],
    observations: [{
      externalStayId: "s1", code: "hr", time: iso(-3600_000),
      value: 88, unit: "bpm",
    }],
    interventions: [],
  };
  const grants: Record<string, unknown> = {};
  const llmPrompts: string[] = [];

  function stubReal() {
    llmPrompts.length = 0;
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
      if (href.startsWith("http://127.0.0.1:11434/")) {
        llmPrompts.push(String(init?.body ?? ""));
        return Response.json({
          model: "test-model",
          choices: [{ message: { content: "该患者病情已整理，待人工审核。" } }],
        });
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
    stubAiEnv({
      AI_ENABLED: "true", AI_BASE_URL: "http://127.0.0.1:11434",
      AI_MODEL: "test-model", AI_API_KEY: "test-key",
    });
  }

  async function discover() {
    const overview = await getAdapter().getOverview();
    const patientId = overview.items[0].patient.id;
    const detail = await getAdapter().getPatientDetail(patientId);
    const oldStay = detail!.stays.find((s) => s.id !== detail!.stay.id)!;
    return { patientId, currentStayId: detail!.stay.id, oldStayId: oldStay.id };
  }

  it("stay-only 授权聚合类一律 403", async () => {
    stubReal();
    const { oldStayId } = await discover();
    grants["stay-only"] = {
      permissions: ["page:read", "agent:use", "quality:read"],
      deptCodes: ["ICU"], stayId: oldStayId,
    };
    for (const body of [
      { feature: "dept-report" },
      { feature: "quality-attribution" },
      { feature: "nl-query", question: "高风险有哪些" },
      { feature: "nutrition-patrol" },
      { feature: "similar-cases", patientId: "p01" },
    ]) {
      const res = await features(
        body, { "x-host-grant-token": "stay-only" });
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect((await res.json()).code).toBe("host_patient_scope_denied");
    }
  });

  it("授权限定旧住院时回写 verifiedStayId，只查旧住院不串当前住院", async () => {
    stubReal();
    const { patientId, oldStayId } = await discover();
    grants["stay-old"] = {
      permissions: ["page:read", "agent:use", "quality:read"],
      deptCodes: ["ICU"], stayId: oldStayId,
    };
    const res = await features(
      { feature: "patient-summary", patientId },
      { "x-host-grant-token": "stay-old" });
    expect(res.status).toBe(200);
    expect(llmPrompts).toHaveLength(1);
    // 旧住院无心率观测：事实为心率缺失，不得混入当前住院心率 88
    expect(llmPrompts[0]).not.toContain("88");
    expect(llmPrompts[0]).toContain("心率缺失");
  });
});
