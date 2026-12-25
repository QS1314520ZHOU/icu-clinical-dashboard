/**
 * 第一轮临床规则统一回归测试（TEST 模拟数据，不写真实库）。
 * 严格口径：pending_review 不进正式分母、单独统计、不混入完成率。
 */
import { describe, expect, it } from "vitest";
import {
  classifyIcu05Case, icu05StatusLabel, reconcileIcu05Aggregate,
  summarizeIcu05Cases,
} from "@/lib/icu05-denominator";
import {
  assessFluid, initialLactate, mapWindowMin, matchDiagnosis,
  windowLatest, windowMax, windowMin,
} from "@/lib/icu05-window";
import { mapQualitySummary } from "@/lib/quality-adapter";
import { ageText, numText, textOrMissing } from "@/lib/display-text";

describe("ICU-05 分母严格口径（TEST）", () => {
  it("正常/完成/未完成进分母，pending 不进且单列", () => {
    const s = summarizeIcu05Cases([
      { candidateStatus: "confirmed", bundleCompleted: true },
      { candidateStatus: "high_probability", bundleCompleted: false },
      { candidateStatus: "probable", bundleCompleted: true },
      { candidateStatus: "pending_review", bundleCompleted: true },
      { candidateStatus: "pending_review", bundleCompleted: false },
      { candidateStatus: "not_candidate", bundleCompleted: null },
    ]);
    expect(s.denominator).toBe(3);
    expect(s.completed).toBe(2);
    expect(s.incomplete).toBe(1);
    expect(s.pendingReview).toBe(2);
    expect(s.excluded).toBe(1);
    expect(s.rate).toBeCloseTo(66.7);
  });

  it("不可评估不判正常、缺失不判阴性、未知状态单列", () => {
    const s = summarizeIcu05Cases([
      { candidateStatus: "undetermined", bundleCompleted: null },
      { candidateStatus: "insufficient_data", bundleCompleted: null },
      { candidateStatus: null, bundleCompleted: null },
      { candidateStatus: "confirmed", bundleCompleted: null, missingData: true },
      { candidateStatus: "weird_status", bundleCompleted: true },
    ]);
    expect(s.denominator).toBe(0);
    expect(s.notEvaluable).toBe(2);
    expect(s.missingData).toBe(2);
    expect(s.unknownStatus).toBe(1);
    expect(s.completed).toBe(0);
  });

  it("分母为零不出现 NaN/Infinity，完成率不可评估", () => {
    const s = summarizeIcu05Cases([
      { candidateStatus: "pending_review", bundleCompleted: true },
    ]);
    expect(s.denominator).toBe(0);
    expect(s.rate).toBeNull();
    expect(s.rateNote).toContain("不可评估");
    expect(Number.isNaN(s.rate as unknown as number)).toBe(false);
  });

  it("规则源 active 分母含 pending 且分项足够时区隔严格分母与完成数", () => {
    const s = reconcileIcu05Aggregate({
      sourceDenominator: 20, completed: 12, pendingReview: 5,
      denominatorIncludesPending: true, completedIncludesPending: true,
      pendingCompleted: 2,
    });
    expect(s.denominator).toBe(15);
    expect(s.completed).toBe(10);
    expect(s.incomplete).toBe(5);
    expect(s.pendingReview).toBe(5);
    expect(s.rate).toBeCloseTo(66.7);
    expect(s.basis).toContain("区隔");
  });

  it("分项不足无法区隔时抑制完成率并说明缺字段", () => {
    const noPending = reconcileIcu05Aggregate({
      sourceDenominator: 20, completed: 12, pendingReview: null,
      denominatorIncludesPending: true, completedIncludesPending: true,
    });
    expect(noPending.denominator).toBeNull();
    expect(noPending.rate).toBeNull();
    expect(noPending.rateSuppressed).toBe(true);
    expect(noPending.missingFields.join("")).toContain("pending_review");

    const noPendingCompleted = reconcileIcu05Aggregate({
      sourceDenominator: 20, completed: 12, pendingReview: 5,
      denominatorIncludesPending: true, completedIncludesPending: true,
      pendingCompleted: null,
    });
    expect(noPendingCompleted.denominator).toBe(15);
    expect(noPendingCompleted.completed).toBeNull();
    expect(noPendingCompleted.rate).toBeNull();
    expect(noPendingCompleted.missingFields.join("")).toContain("已完成数");

    const unknownMode = reconcileIcu05Aggregate({
      sourceDenominator: 20, completed: 12, pendingReview: 5,
      denominatorIncludesPending: null, completedIncludesPending: null,
    });
    expect(unknownMode.denominator).toBeNull();
    expect(unknownMode.rate).toBeNull();
  });

  it("shadow 严格分母直接采用，pending 单列", () => {
    const s = reconcileIcu05Aggregate({
      sourceDenominator: 15, completed: 10, pendingReview: 5,
      denominatorIncludesPending: false, completedIncludesPending: false,
    });
    expect(s.denominator).toBe(15);
    expect(s.rate).toBeCloseTo(66.7);
  });

  it("分类与状态标签：undetermined 不映射正常", () => {
    expect(classifyIcu05Case({ candidateStatus: "undetermined", bundleCompleted: true }))
      .toBe("not_evaluable");
    expect(icu05StatusLabel("undetermined")).toBe("不可评估");
    expect(icu05StatusLabel("pending_review")).toBe("待人工审核");
    expect(icu05StatusLabel(null)).toBe("未知");
    expect(icu05StatusLabel("something_new")).toContain("未知");
  });
});

describe("quality 适配器严格口径映射（TEST fixture）", () => {
  it("active 且排除为 0、明细无 pending 完成分项时抑制完成率", () => {
    const summary = mapQualitySummary({
      indicators: [{
        code: "ICU-05-1h", denominator: 20, numerator: 12,
        candidate_mode: "active", pending_review_count: 5,
        high_probability_count: 9, probable_count: 6,
        not_candidate_count: 30, excluded_den: 0,
      }],
      detail: { period: "2026-12", patients: [] },
      trend: { months: ["12月"], values: [60] },
    });
    expect(summary.denominator).toBe(15);
    expect(summary.pendingReview).toBe(5);
    expect(summary.sourceDenominator).toBe(20);
    expect(summary.candidateMode).toBe("active");
    // 完成数含 pending 且无 pending 已完成分项 → 抑制，不冒充
    expect(summary.completed).toBeNull();
    expect(summary.rate).toBeNull();
    expect(summary.rateSuppressed).toBe(true);
    expect(summary.trend[0].rate).toBeNull();
  });

  it("active 且人工排除未知时不精确区隔，说明缺排除后分项", () => {
    const summary = mapQualitySummary({
      indicators: [{
        code: "ICU-05-1h", denominator: 20, numerator: 12,
        candidate_mode: "active", pending_review_count: 5,
        high_probability_count: 9, probable_count: 6,
      }],
      detail: { period: "2026-12", patients: [] },
      trend: [],
    });
    expect(summary.denominator).toBeNull();
    expect(summary.rate).toBeNull();
    expect(summary.missingFields.join("")).toContain("排除后分项");
  });

  it("shadow 模式严格分母与完成率正常展示", () => {
    const summary = mapQualitySummary({
      indicators: [{
        code: "ICU-05-1h", denominator: 15, numerator: 10,
        candidate_mode: "shadow", pending_review_count: 5,
        not_candidate_count: 30,
      }],
      detail: { period: "2026-12", patients: [] },
      trend: [],
    });
    expect(summary.denominator).toBe(15);
    expect(summary.completed).toBe(10);
    expect(summary.pendingReview).toBe(5);
    expect(summary.rate).toBeCloseTo(66.7);
  });
});

describe("MAP / 乳酸窗口取值（TEST）", () => {
  const mapPoints = [
    { hour: 5, value: 72 }, { hour: 1, value: 68 },
    { hour: 3, value: 61 }, { hour: 9, value: 50 },
    { hour: 3, value: 61 }, { hour: 2, value: null },
  ];
  it("MAP 取窗口内最低值，超窗不取，倒序重复不影响", () => {
    expect(mapWindowMin(mapPoints)).toEqual({ hour: 3, value: 61 });
    expect(mapWindowMin([{ hour: 7, value: 50 }])).toBeNull();
    expect(mapWindowMin([])).toBeNull();
    expect(windowMin(mapPoints, 0, 1)).toEqual({ hour: 1, value: 68 });
  });

  it("乳酸初始值取 ≤T0+1h 最新，无则取窗内第一个", () => {
    expect(initialLactate([
      { hour: -1, value: 1.8 }, { hour: 0.5, value: 2.6 },
      { hour: 3, value: 4.2 },
    ])).toEqual({ hour: 0.5, value: 2.6 });
    expect(initialLactate([
      { hour: 4, value: 3.1 }, { hour: 2, value: 2.2 },
    ])).toEqual({ hour: 2, value: 2.2 });
    expect(initialLactate([{ hour: -3, value: 5 }])).toBeNull();
    expect(initialLactate([{ hour: 0, value: null }])).toBeNull();
  });

  it("MAP 与乳酸不同时间点分别取值，不要求同时刻", () => {
    const map = mapWindowMin([{ hour: 5, value: 63 }]);
    const lactate = initialLactate([{ hour: 0, value: 2.4 }]);
    expect(map?.value).toBe(63);
    expect(lactate?.value).toBe(2.4);
    expect(map?.hour).not.toBe(lactate?.hour);
  });

  it("窗口边界闭区间、最大值与最新值", () => {
    const pts = [{ hour: 0, value: 2 }, { hour: 6, value: 4 }, { hour: 6.1, value: 9 }];
    expect(windowMax(pts, 0, 6)).toEqual({ hour: 6, value: 4 });
    expect(windowLatest(pts, 0, 6)).toEqual({ hour: 6, value: 4 });
  });
});

describe("补液与诊断（TEST）", () => {
  it("补液医嘱有/无/缺失三态，量缺失不判阴性", () => {
    expect(assessFluid({ hasFluidOrder: true, volumeMl: 1600 }).state).toBe("met");
    expect(assessFluid({ hasFluidOrder: true, volumeMl: 800 }).state).toBe("not_met");
    expect(assessFluid({ hasFluidOrder: false, volumeMl: null }).state).toBe("not_met");
    expect(assessFluid({ hasFluidOrder: null, volumeMl: null }).state).toBe("undetermined");
    expect(assessFluid({ hasFluidOrder: true, volumeMl: null }).state).toBe("undetermined");
  });

  it("乳酸血压均正常既有规则", () => {
    const r = assessFluid({
      hasFluidOrder: false, volumeMl: null, lactateAndMapNormal: true,
    });
    expect(r.state).toBe("met");
    expect(r.reason).toContain("未触发");
  });

  it("诊断命中/不命中/前五条边界/时间范围/历史缺失", () => {
    const entries = [
      { text: "肺炎", hour: 0 }, { text: "高血压", hour: 0 },
      { text: "糖尿病", hour: 0 }, { text: "冠心病", hour: 0 },
      { text: "肾功能不全", hour: 0 }, { text: "脓毒性休克", hour: 0 },
    ];
    expect(matchDiagnosis(entries, ["脓毒性休克"]).state).toBe("met");
    expect(matchDiagnosis(entries, ["脓毒性休克"], { maxEntries: 5 }).state)
      .toBe("not_met");
    expect(matchDiagnosis(entries.slice(0, 5), ["脓毒性休克"], { maxEntries: 5 }).state)
      .toBe("not_met");
    expect(matchDiagnosis(
      [{ text: "脓毒性休克", hour: -100 }], ["脓毒性休克"],
      { fromHour: -24, toHour: 6 },
    ).state).toBe("not_met");
    expect(matchDiagnosis(null, ["脓毒性休克"]).state).toBe("undetermined");
    expect(matchDiagnosis(
      [{ text: "脓毒性休克", hour: null }], ["脓毒性休克"],
    ).state).toBe("undetermined");
  });
});

describe("缺失展示统一中文（TEST）", () => {
  it("年龄未知显示未知，不显示 0 岁", () => {
    expect(ageText(null)).toBe("未知");
    expect(ageText(undefined)).toBe("未知");
    expect(ageText(68)).toBe("68岁");
  });
  it("数值与文本缺失不出现 null/undefined/NaN/Infinity", () => {
    for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(numText(v)).not.toMatch(/null|undefined|NaN|Infinity/);
    }
    expect(textOrMissing("null")).toBe("未知");
    expect(textOrMissing("")).toBe("未知");
    expect(numText(0)).toBe("0");
  });
});
