import { describe, expect, it } from "vitest";
import { parseEnvBuffer, parseEnvText, modeConsistencyErrors, splitProcessEnv } from "../scripts/env-file.mjs";
import { scrubSensitiveText } from "@/lib/ai-provider";
import {
  normalizeNumericText, parseNlIntentByRules, validateClassifiedIntent,
  validateLlmDraft,
} from "@/lib/ai-features";
import { canTransitionAlert } from "@/lib/alert-lifecycle";
import { classifyIcu05Case, icu05StatusLabel } from "@/lib/icu05-denominator";
import { mapJavaIcu05Summary } from "@/lib/quality-adapter";
import { preservedHref } from "@/lib/filter-params";
import { buildDataQualityReport } from "@/lib/data-quality";
import { buildDepartmentStats } from "@/lib/department-stats";
import { emptyDataQuality } from "@/lib/types";

/** 2026-12-29 全量审计整改回归：启动/env、AI 数字脱敏、质控、前端参数。 */
describe("env 解析与模式一致性", () => {
  it("单引号/行内注释/引号内井号", () => {
    const { values } = parseEnvText(
      "A='x y' # comment\nB=val # note\nC=\"a#b\"\nD='unclosed\n",
    ) as unknown as { values: Record<string, string> };
    expect(values.A).toBe("x y");
    expect(values.B).toBe("val");
    expect(values.C).toBe("a#b");
    expect(values.D).toBeUndefined();
  });
  it("UTF-16 fail-closed", () => {
    const buf = Buffer.from("A=1\n", "utf16le");
    const withBom = Buffer.concat([Buffer.from([0xff, 0xfe]), buf]);
    expect(() => parseEnvBuffer(withBom)).toThrow(/UTF-8/);
  });
  it("模式三元组不一致报错", () => {
    expect(modeConsistencyErrors({
      DATA_MODE: "demo", DEMO_MODE: "false", CLINICAL_SOURCE_MODE: "smartcare",
    }).length).toBeGreaterThan(0);
    expect(modeConsistencyErrors({
      DATA_MODE: "real", DEMO_MODE: "false", CLINICAL_SOURCE_MODE: "smartcare",
    })).toEqual([]);
  });
  it("双向 env 隔离：源库串不进 dashboard、宿主密钥不进 Java", () => {
    const { javaEnv, dashboardEnv } = splitProcessEnv({
      DATA_MODE: "real", SMARTCARE_MONGO_URI: "mongodb://x",
      HOST_AUTH_VERIFY_TOKEN: "t", UNKNOWN_KEY: "u",
    }, {}) as unknown as {
      javaEnv: Record<string, string>; dashboardEnv: Record<string, string>;
    };
    expect(dashboardEnv.SMARTCARE_MONGO_URI).toBeUndefined();
    expect(javaEnv.HOST_AUTH_VERIFY_TOKEN).toBeUndefined();
    expect(javaEnv.UNKNOWN_KEY).toBeUndefined();
    expect(dashboardEnv.UNKNOWN_KEY).toBeUndefined();
  });
  it("源库只读校验开关传给 Java、不进 dashboard、不算未知变量", () => {
    const { javaEnv, dashboardEnv, unknownKeys } = splitProcessEnv({
      SOURCE_REQUIRE_READ_ONLY_ACCOUNT: "false", SOURCE_ALLOW_NO_AUTH: "true",
    }, {}) as unknown as {
      javaEnv: Record<string, string>; dashboardEnv: Record<string, string>;
      unknownKeys: string[];
    };
    expect(javaEnv.SOURCE_REQUIRE_READ_ONLY_ACCOUNT).toBe("false");
    expect(javaEnv.SOURCE_ALLOW_NO_AUTH).toBe("true");
    expect(dashboardEnv.SOURCE_REQUIRE_READ_ONLY_ACCOUNT).toBeUndefined();
    expect(unknownKeys).toEqual([]);
  });
});

describe("AI 脱敏与数字校验", () => {
  it("邮箱/姓名/床号/联系人/全角电话脱敏，床头不误伤", () => {
    const out = scrubSensitiveText(
      "姓名：张三，12床，邮箱 a.b@example.com，电话 １３８００００００００，床头抬高");
    expect(out).not.toContain("张三");
    expect(out).not.toContain("12床");
    expect(out).not.toContain("example.com");
    expect(out).not.toContain("13800000000");
    expect(out).toContain("床头抬高");
  });
  it("全角与中文数字归一，习语不误转", () => {
    expect(normalizeNumericText("心率１２０次")).toContain("120");
    expect(normalizeNumericText("乳酸四点一")).toContain("4.1");
    expect(normalizeNumericText("一般情况")).toContain("一般");
  });
  it("语义绑定：数字张冠李戴拒绝，同标签百分互认", () => {
    expect(validateLlmDraft(
      "心率 4.1 次每分。", "心率 120 次每分，乳酸 4.1 mmol/L。").ok).toBe(false);
    expect(validateLlmDraft(
      "完成率 0.4。", "完成率 40%。").ok).toBe(true);
    expect(validateLlmDraft(
      "PEEP 8 cmH₂O，VAP 预防已核查。", "PEEP 8 cmH₂O。").ok).toBe(true);
  });
  it("NL：向下方向/否定不误读，医嘱核查可查", () => {
    expect(parseNlIntentByRules("SOFA 8分以下有哪些")).toBeNull();
    expect(parseNlIntentByRules("脓毒症未触发有哪些")).toBeNull();
    expect(parseNlIntentByRules("SOFA≥八分有哪些")?.code).toBe("sofa_above");
  });
  it("模型分类严格 schema", () => {
    expect(validateClassifiedIntent(
      { code: "sofa_above", params: { threshold: "8", op: ">=" } })).toBeNull();
    expect(validateClassifiedIntent(
      { code: "high_risk", params: { threshold: 1 } })).toBeNull();
    expect(validateClassifiedIntent(
      { code: "sofa_above", params: { threshold: 8, op: ">=" }, extra: 1 })).toBeNull();
  });
});

describe("预警状态机与质控口径", () => {
  it("终态不可重开、确认不可回待处理", () => {
    expect(canTransitionAlert("resolved", "pending")).toBe(false);
    expect(canTransitionAlert("acknowledged", "pending")).toBe(false);
    expect(canTransitionAlert("pending", "acknowledged")).toBe(true);
    expect(canTransitionAlert("resolved", "resolved")).toBe(true);
  });
  it("分类标签对齐：not_met 不纳入、candidate 已确认", () => {
    expect(classifyIcu05Case(
      { candidateStatus: "not_met", bundleCompleted: null })).toBe("excluded");
    expect(classifyIcu05Case(
      { candidateStatus: "candidate", bundleCompleted: true }))
      .toBe("confirmed_completed");
    expect(icu05StatusLabel("included")).toContain("已确认");
    expect(icu05StatusLabel("pendingreview")).toContain("待人工审核");
  });
  it("Java 严格分母不回退通用分母，非法计数抑制", () => {
    const s = mapJavaIcu05Summary({ data: {
      denominator: 10, formalCompleted: 5, formalIncomplete: 5,
      unknownCompletion: 0, denominatorComplete: true,
    } });
    expect(s.denominator).toBeNull();
    expect(s.rate).toBeNull();
    const bad = mapJavaIcu05Summary({ data: {
      strictDenominator: 10.5, formalCompleted: 5, formalIncomplete: 5,
      unknownCompletion: 0, denominatorComplete: true,
    } });
    expect(bad.denominator).toBeNull();
  });
});

describe("前端参数与未知汇总", () => {
  it("导航保留 patient/embed/stay，检索词永不保留", () => {
    expect(preservedHref("/labs", "?patient=p1&embed=1&q=张三&stay=s1", {
      preserve: ["patient", "embed", "stay", "q"],
    })).toBe("/labs?patient=p1&embed=1&stay=s1");
  });
  it("未来观测判异常不判当前", () => {
    const asOf = new Date("2026-01-02T08:00:00+08:00");
    const report = buildDataQualityReport({
      mode: "real",
      patients: [{ id: "p1", name: "样例", age: 60, sex: "男", diagnosis: "肺炎" }],
      stays: [{
        id: "s1", patientId: "p1", bed: "ICU-01",
        admitTime: "2026-01-01T08:00:00+08:00", archetype: "fixture",
      }],
      observations: [{
        stayId: "s1", code: "hr", hour: 30,
        time: new Date(asOf.getTime() + 3600_000).toISOString(),
        value: 80, unit: "bpm", source: "fixture" as const,
      }],
      asOf, mapping: emptyDataQuality(),
    });
    expect(report.freshnessState).toBe("future");
    expect(report.state).toBe("degraded");
  });
  it("真实模式干预源未知时通气/升压不显 0", () => {
    const stats = buildDepartmentStats({
      mode: "real", totalBeds: 10,
      patients: [{
        patientId: "p1", bed: "1", medicalGroup: "一组", losDays: 2,
        risk: "stable", sepsisTriggered: false, tags: [], pendingAlertCount: 0,
      }],
      alerts: [], qualityNote: "",
      supportKnown: { ventilation: false, vasopressor: false },
    });
    const vent = stats.operations.find((o) => o.label === "有创机械通气");
    expect(vent?.count).toBeNull();
  });
});
