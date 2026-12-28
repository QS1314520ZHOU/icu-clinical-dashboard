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
    ["nutrition-refeeding", "再喂养风险综合评估草稿"],
    ["respiratory-weaning", "脱机就绪度解读草稿"],
    ["respiratory-oxygenation", "氧合恶化归因草稿"],
    ["respiratory-vap", "VAP 风险综合评估草稿"],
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

describe("营养/呼吸 AI 深化（ICU 场景，DEMO 模板结构化）", () => {
  const patientCases = [
    ["nutrition-comprehensive", "营养四维综合评估草稿"],
    ["nutrition-plan", "喂养方案核查清单草稿"],
    ["nutrition-glucose", "血糖波动与喂养关联汇总草稿"],
    ["nutrition-special", "特殊人群营养要点草稿"],
    ["nutrition-interruption", "喂养中断预防清单草稿"],
    ["nutrition-transition", "肠外转肠内过渡评估草稿"],
    ["nutrition-rounds", "营养查房要点草稿"],
    ["nutrition-todo", "营养待办清单草稿"],
    ["nutrition-handover", "营养交班段落草稿"],
    ["nutrition-anomaly", "营养异常变化提示草稿"],
    ["respiratory-comprehensive", "呼吸四维综合评估草稿"],
    ["respiratory-vent-check", "通气参数合理性核查草稿"],
    ["respiratory-extubation", "拔管后支持方案要点草稿"],
    ["respiratory-daily-screen", "每日脱机筛查解读草稿"],
    ["respiratory-sedation", "镇静与通气协同核查草稿"],
    ["respiratory-secretion", "气道分泌物与感染信号汇总草稿"],
    ["respiratory-todo", "呼吸待办清单草稿"],
    ["respiratory-handover", "呼吸交班段落草稿"],
    ["respiratory-anomaly", "呼吸异常变化提示草稿"],
  ] as const;
  for (const [feature, title] of patientCases) {
    it(`${feature}：结论/依据/待核查结构化，不下医嘱`, async () => {
      vi.stubEnv("DATA_MODE", "demo");
      const result = await runAiFeature({ feature, patientId: "p01" }, demoDeps);
      expect(result.mode).toBe("template");
      expect(result.requiresReview).toBe(true);
      expect(result.draft).toContain(title);
      expect(result.draft).toContain("结论：");
      expect(result.draft).toContain("依据：");
      expect(result.draft).toContain("待核查：");
      expect(result.draft).toContain("不下医嘱");
      expect(result.draft).not.toMatch(/pending_review|patientId|stayId/);
    });
  }

  it("全科巡查：按风险排序 rows，草稿含清单", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    for (const feature of ["nutrition-patrol", "respiratory-patrol"] as const) {
      const result = await runAiFeature({ feature }, demoDeps);
      expect(result.rows?.length).toBeGreaterThan(0);
      expect(result.draft).toContain("巡查清单草稿");
      expect(result.draft).toContain("不下医嘱");
    }
  });

  it("模块提问：白名单命中答复，写操作与未识别拒绝", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const hit = await runAiFeature(
      { feature: "nutrition-query", patientId: "p01", question: "这个病人今天喂够了吗" },
      demoDeps);
    expect(hit.intent?.label).toBe("达标与缺口");
    expect(hit.draft).toContain("达标");
    const hit2 = await runAiFeature(
      { feature: "respiratory-query", patientId: "p01", question: "能不能脱机" },
      demoDeps);
    expect(hit2.intent?.label).toBe("脱机与拔管");
    const write = await runAiFeature(
      { feature: "nutrition-query", patientId: "p01", question: "把喂养速率调到80" },
      demoDeps);
    expect(write.intent?.code).toBe("write_refused");
    const unknown = await runAiFeature(
      { feature: "respiratory-query", patientId: "p01", question: "今天天气怎么样" },
      demoDeps);
    expect(unknown.intent).toBeNull();
    expect(unknown.draft).toContain("未识别");
  });

  it("真实模式未开通：综合评估 503 不冒充", async () => {
    await expect(runAiFeature(
      { feature: "nutrition-comprehensive", patientId: "p01" },
      { llm: null, dataModeOverride: "real" },
    )).rejects.toMatchObject({ status: 503, code: "ai_unconfigured" });
  });

  it("路由：巡查聚合患者限定授权拒绝，提问须 question", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
    for (const key of AI_ENV_KEYS) vi.stubEnv(key, "");
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      featuresPOST(new NextRequest("http://x/api/ai/features", {
        method: "POST", headers, body: JSON.stringify(body),
      }));
    expect((await post({ feature: "nutrition-patrol" })).status).toBe(200);
    expect((await post({ feature: "nutrition-query", patientId: "p01" })).status)
      .toBe(400);
    expect((await post(
      { feature: "nutrition-query", patientId: "p01", question: "喂够了吗" },
    )).status).toBe(200);
  });
});
