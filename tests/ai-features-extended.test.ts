import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  runAiFeature, type LlmChatClient,
} from "@/lib/ai-features";
import { POST as featuresPOST } from "@/app/api/ai/features/route";

/**
 * AI 新增三项：抗生素时效解读 / 病情变化归因 / 相似病例检索摘要。
 * 沿用既有口径：DEMO 模板标识、真实未配置 503、数字编造校验回退、
 * 喂模型脱敏、草稿待人工审核、只提示核查不下医嘱；
 * 相似病例只聚合不露标识、转归未接入明示、患者限定授权拒绝聚合。
 */

const AI_ENV_KEYS = [
  "AI_ENABLED", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS",
  "AI_ALLOW_EXTERNAL_ENDPOINT", "AGENT_API_BASE_URL", "AGENT_API_TOKEN",
  "AI_DEMO_PROVIDER",
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const demoDeps = { llm: null, dataModeOverride: "demo" as const };

describe("AI 新增三项（DEMO 模板）", () => {
  it("抗生素时效解读：首剂/疗程/培养/核查齐全，不下医嘱", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const result = await runAiFeature(
      { feature: "antibiotic-timeliness", patientId: "p01" }, demoDeps);
    expect(result.mode).toBe("template");
    expect(result.requiresReview).toBe(true);
    expect(result.draft).toContain("抗生素时效解读草稿");
    expect(result.draft).toContain("首剂");
    expect(result.draft).toContain("疗程");
    expect(result.draft).toContain("血培养");
    expect(result.draft).toContain("不下医嘱");
    expect(result.draft).toContain("待人工审核");
    expect(result.draft).not.toMatch(/pending_review|patientId|stayId|antibiotic/);
  });

  it("病情变化归因：变化概览+同时变化+不确诊限制", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const result = await runAiFeature(
      { feature: "change-attribution", patientId: "p01" }, demoDeps);
    expect(result.draft).toContain("病情变化归因草稿");
    expect(result.draft).toContain("变化概览");
    expect(result.draft).toContain("相关不等于因果");
    expect(result.draft).toContain("不确诊");
    expect(result.draft).not.toMatch(/pending_review|patientId|stayId/);
  });

  it("相似病例：只聚合不露标识，转归未接入明示", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const result = await runAiFeature(
      { feature: "similar-cases", patientId: "p01" }, demoDeps);
    expect(result.draft).toContain("相似病例检索摘要草稿");
    expect(result.draft).toContain("同类口径");
    expect(result.draft).toContain("转归");
    expect(result.draft).toContain("不统计转归率");
    expect(result.missing.join("")).toContain("转归");
    // 不露其他患者姓名/床号（本人床号姓名只在草稿标题，聚合段不列举）
    expect(result.draft).not.toContain("吴静");
    expect(result.draft).not.toContain("林小梅");
    expect(result.draft).not.toMatch(/pending_review|patientId|stayId/);
  });

  it("患者不存在 404；真实未配置三项均 503", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    await expect(runAiFeature(
      { feature: "antibiotic-timeliness", patientId: "p999" }, demoDeps))
      .rejects.toMatchObject({ status: 404 });
    for (const feature of [
      "antibiotic-timeliness", "change-attribution", "similar-cases",
    ] as const) {
      await expect(runAiFeature(
        { feature, patientId: "p01" },
        { llm: null, dataModeOverride: "real" }))
        .rejects.toMatchObject({ status: 503, code: "ai_unconfigured" });
    }
  });

  it("LLM 编造数字校验失败回退模板并写原因；事实脱敏无姓名床号", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const prompts: string[] = [];
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat(messages) {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return {
          content: "首剂距识别 999 分钟，待人工审核。",
          model: "fake-model",
        };
      },
    };
    const result = await runAiFeature(
      { feature: "antibiotic-timeliness", patientId: "p01" },
      { llm, dataModeOverride: "demo" });
    expect(result.mode).toBe("template");
    expect(result.fallbackReason).toContain("校验未通过");
    expect(prompts[0]).not.toContain("王建国");
    expect(prompts[0]).not.toContain("ICU-01");
  });

  it("LLM 合规输出走 llm 模式并带模型标签", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const llm: LlmChatClient = {
      model: "fake-model",
      async chat() {
        return {
          content: "该患者病情变化已汇总，原因须床旁判断，待人工审核。",
          model: "fake-model",
        };
      },
    };
    const result = await runAiFeature(
      { feature: "change-attribution", patientId: "p01" },
      { llm, dataModeOverride: "demo" });
    expect(result.mode).toBe("llm");
    expect(result.label).toContain("AI生成");
    expect(result.label).toContain("fake-model");
  });
});

describe("AI 新增三项路由授权", () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    featuresPOST(new NextRequest("http://x/api/ai/features", {
      method: "POST", headers, body: JSON.stringify(body),
    }));

  function stubDemo() {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    for (const key of AI_ENV_KEYS) vi.stubEnv(key, "");
  }

  it("DEMO 三项模板 200，须提供 patientId", async () => {
    stubDemo();
    for (const feature of [
      "antibiotic-timeliness", "change-attribution", "similar-cases",
    ]) {
      const res = await post({ feature, patientId: "p01" });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        feature, mode: "template", requiresReview: true, demo: true,
      });
      expect((await post({ feature })).status).toBe(400);
    }
  });

  it("无 agent:use 403", async () => {
    stubDemo();
    const res = await post(
      { feature: "antibiotic-timeliness", patientId: "p01" },
      { "x-dashboard-demo-host": "readonly" });
    expect(res.status).toBe(403);
  });
});

describe("营养/呼吸 AI 六项（DEMO 模板）", () => {
  const cases = [
    ["nutrition-gap", "达标差距分析草稿"],
    ["nutrition-intolerance", "喂养不耐受原因汇总草稿"],
    ["nutrition-refeeding", "再喂养风险提示草稿"],
    ["respiratory-weaning", "脱机就绪度解读草稿"],
    ["respiratory-oxygenation", "氧合恶化归因草稿"],
    ["respiratory-vap", "VAP 风险核查清单草稿"],
  ] as const;
  for (const [feature, title] of cases) {
    it(`${feature}：草稿待审核、中文人话、不下医嘱`, async () => {
      vi.stubEnv("DATA_MODE", "demo");
      const result = await runAiFeature({ feature, patientId: "p01" }, demoDeps);
      expect(result.mode).toBe("template");
      expect(result.requiresReview).toBe(true);
      expect(result.draft).toContain(title);
      expect(result.draft).toContain("待人工审核");
      expect(result.draft).not.toMatch(/pending_review|patientId|stayId/);
    });
  }
});
