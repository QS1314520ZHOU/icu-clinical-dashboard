import React, { createElement } from "react";

// 组件 JSX 经 vitest 转译为经典运行时，渲染时需全局 React
(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import QualityBoard, {
  filterQualityPatients, qualityCompletionStatus,
} from "@/components/QualityBoard";
import { filterPatrolRows, type PatrolRow } from "@/components/AiFeaturesPanel";
import {
  nutritionAttainment, patrolLevelFromChecks, respiratoryPatrolLevel,
  runAiFeature,
} from "@/lib/ai-features";
import type {
  QualityPatientRow, QualitySummary,
} from "@/lib/quality-adapter";

/**
 * 质控与营养/呼吸全科巡查多条件筛选：
 * 质控纳入状态 × 完成状态组合 + Bundle 分项指标选择（患者明细无月份
 * 字段，不做月份假筛选）；巡查 rows 结构化等级/达标状态派生与组合筛选，
 * 未知不冒充无异常，草稿文本与 NL 查询 rows 不受影响。
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

const patient = (
  patch: Partial<QualityPatientRow>,
): QualityPatientRow => ({
  patientId: null, bed: "1床", name: "甲", medicalGroup: "一组",
  candidateStatus: "confirmed", bundleSummary: "Bundle 明细",
  completedItems: null, totalItems: null, issue: null, ...patch,
});

describe("质控患者明细筛选", () => {
  const patients = [
    patient({ bed: "1床", completedItems: 5, totalItems: 5 }),
    patient({ bed: "2床", completedItems: 3, totalItems: 5 }),
    patient({ bed: "3床", candidateStatus: "pending_review" }),
    patient({
      bed: "4床", candidateStatus: "not_candidate", medicalGroup: "二组",
    }),
    patient({ bed: "5床", completedItems: 0, totalItems: 0 }),
  ];

  it("完成状态：计数缺失/适用数 0 为未知，不按完成或未完成", () => {
    expect(qualityCompletionStatus(patients[0])).toBe("completed");
    expect(qualityCompletionStatus(patients[1])).toBe("incomplete");
    expect(qualityCompletionStatus(patients[2])).toBe("unknown");
    expect(qualityCompletionStatus(patients[4])).toBe("unknown");
  });

  it("纳入 × 完成 × 检索组合生效；待审核单独成组不混入已确认", () => {
    const beds = (rows: QualityPatientRow[]) => rows.map((p) => p.bed);
    expect(beds(filterQualityPatients(patients, {
      candidate: "all", completion: "all", search: "",
    }))).toHaveLength(5);
    expect(beds(filterQualityPatients(patients, {
      candidate: "confirmed", completion: "incomplete", search: "",
    }))).toEqual(["2床"]);
    expect(beds(filterQualityPatients(patients, {
      candidate: "pending_review", completion: "unknown", search: "",
    }))).toEqual(["3床"]);
    expect(beds(filterQualityPatients(patients, {
      candidate: "all", completion: "unknown", search: "二组",
    }))).toEqual(["4床"]);
    expect(filterQualityPatients(patients, {
      candidate: "confirmed", completion: "completed", search: "不存在",
    })).toEqual([]);
  });

  it("页面出完成状态与指标筛选、无月份假筛选", () => {
    const summary: QualitySummary = {
      source: "demo", ruleVersion: null, periodLabel: "演示截面",
      denominator: 2, completed: 1, incomplete: 1, pendingReview: 1,
      notEvaluable: 0, missingData: 0, unknownCompletion: 0,
      sourceDenominator: 4, sourceCompleted: 1, candidateMode: null,
      rawDenominator: 4, denominatorComplete: true,
      denominatorBasis: "演示", excluded: 1, rate: 50,
      rateSuppressed: false, rateNote: "", rateStatus: "demo",
      dataQualityIssues: [], patients,
      bundleItems: [
        { label: "乳酸检测", completed: 1, applicable: 2, note: null },
        { label: "广谱抗生素", completed: 2, applicable: 2, note: null },
      ],
      trend: [], groups: [], issues: [], missingFields: [],
      bundleReview: null,
    };
    const html = renderToString(createElement(QualityBoard, {
      mode: "demo", summary, unavailableReason: null,
    }));
    expect(html).toContain("完成状态");
    expect(html).toContain("全部完成");
    expect(html).toContain("未全部完成");
    expect(html).toContain("全部指标");
    expect(html).toContain("乳酸检测");
    expect(html).toContain("共 5 人");
    expect(html).not.toContain("月份筛选");
  });
});

describe("巡查 rows 结构化字段派生", () => {
  it("核查最重等级：异常 > 待复核 > 未知 > 无异常；无核查为未知", () => {
    expect(patrolLevelFromChecks([])).toBe("unknown");
    expect(patrolLevelFromChecks([
      { level: "ok" }, { level: "unknown" }, { level: "warn" },
    ])).toBe("warn");
    expect(patrolLevelFromChecks([
      { level: "warn" }, { level: "danger" },
    ])).toBe("danger");
    expect(patrolLevelFromChecks([{ level: "ok" }])).toBe("ok");
  });

  it("营养达标：未启动/未达标（含超量待复核）/未知/达标以核查为准", () => {
    const checks = (kcal: string, protein: string) => [
      { label: "热量达标", level: kcal as never },
      { label: "蛋白达标", level: protein as never },
    ];
    expect(nutritionAttainment("未开始", checks("danger", "danger")))
      .toBe("not_started");
    expect(nutritionAttainment(null, checks("unknown", "unknown")))
      .toBe("unknown");
    expect(nutritionAttainment("肠内", checks("ok", "ok"))).toBe("met");
    expect(nutritionAttainment("肠内", checks("ok", "warn"))).toBe("unmet");
    expect(nutritionAttainment("肠内", checks("danger", "ok"))).toBe("unmet");
    expect(nutritionAttainment("肠内", checks("ok", "unknown")))
      .toBe("unknown");
    expect(nutritionAttainment("肠内", [])).toBe("unknown");
  });

  it("呼吸等级与排序同口径，缺失不显无异常，真实 VAP 未接入标未知", () => {
    const base = { fio2: 40, spo2: 98, vapMiss: 0, demo: true };
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 150 }).level)
      .toBe("danger");
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 200 }).level)
      .toBe("warn");
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 350, spo2: 89 }).level)
      .toBe("danger");
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 350, vapMiss: 2 }).level)
      .toBe("warn");
    expect(respiratoryPatrolLevel({ ...base, pfRatio: null }).level)
      .toBe("unknown");
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 350 }))
      .toEqual({ level: "ok", hasUnknown: false });
    expect(respiratoryPatrolLevel({ ...base, pfRatio: 350, demo: false }))
      .toEqual({ level: "ok", hasUnknown: true });
  });
});

describe("巡查表组合筛选", () => {
  const rows: PatrolRow[] = [
    { bed: "1床", name: "甲", detail: "", level: "danger", attainment: "unmet" },
    {
      bed: "2床", name: "乙", detail: "", level: "warn",
      hasUnknown: true, attainment: "not_started",
    },
    { bed: "3床", name: "丙", detail: "", level: "unknown", attainment: "unknown" },
    { bed: "4床", name: "丁", detail: "", level: "ok", attainment: "met" },
    {
      bed: "5床", name: "戊", detail: "", level: "ok",
      hasUnknown: true, attainment: "met",
    },
    { bed: "6床", name: "己", detail: "" },
  ];
  const beds = (list: PatrolRow[]) => list.map((r) => r.bed);

  it("风险筛选：未知含另有未知项，无异常排除含未知行", () => {
    expect(beds(filterPatrolRows(rows, "all", "all"))).toHaveLength(6);
    expect(beds(filterPatrolRows(rows, "danger", "all"))).toEqual(["1床"]);
    expect(beds(filterPatrolRows(rows, "warn", "all"))).toEqual(["2床"]);
    expect(beds(filterPatrolRows(rows, "unknown", "all")))
      .toEqual(["2床", "3床", "5床", "6床"]);
    expect(beds(filterPatrolRows(rows, "ok", "all"))).toEqual(["4床"]);
  });

  it("风险 × 达标组合；无结构化字段行按未知", () => {
    expect(beds(filterPatrolRows(rows, "all", "met"))).toEqual(["4床", "5床"]);
    expect(beds(filterPatrolRows(rows, "ok", "met"))).toEqual(["4床"]);
    expect(beds(filterPatrolRows(rows, "unknown", "unknown")))
      .toEqual(["3床", "6床"]);
    expect(beds(filterPatrolRows(rows, "danger", "met"))).toEqual([]);
  });
});

describe("巡查生成结果带结构化字段", () => {
  const demoDeps = { llm: null, dataModeOverride: "demo" as const };

  it("营养巡查 rows 有等级/未知标记/达标状态，草稿不带字段名", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const result = await runAiFeature({ feature: "nutrition-patrol" }, demoDeps);
    expect(result.rows?.length).toBeGreaterThan(0);
    for (const row of result.rows ?? []) {
      expect(["danger", "warn", "unknown", "ok"]).toContain(row.level);
      expect(typeof row.hasUnknown).toBe("boolean");
      expect(["not_started", "unmet", "met", "unknown"])
        .toContain(row.attainment);
    }
    expect(result.draft).toContain("全科营养巡查清单草稿");
    expect(result.draft).not.toMatch(/not_started|hasUnknown|attainment/);
  });

  it("呼吸巡查 rows 有等级、无达标状态；NL 查询 rows 不带巡查字段", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const patrol = await runAiFeature(
      { feature: "respiratory-patrol" }, demoDeps);
    expect(patrol.rows?.length).toBeGreaterThan(0);
    for (const row of patrol.rows ?? []) {
      expect(["danger", "warn", "unknown", "ok"]).toContain(row.level);
      expect(row.attainment).toBeUndefined();
    }
    const nl = await runAiFeature(
      { feature: "nl-query", question: "今天谁 SOFA 涨了" }, demoDeps);
    expect(nl.rows?.length).toBeGreaterThan(0);
    for (const row of nl.rows ?? []) {
      expect(row.level).toBeUndefined();
      expect(row.attainment).toBeUndefined();
    }
  });
});
