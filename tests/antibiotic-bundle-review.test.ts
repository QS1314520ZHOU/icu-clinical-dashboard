import { describe, expect, it } from "vitest";
import {
  antibioticTimeliness, courseDays,
} from "@/lib/antibiotic-timeliness";
import { buildBundleReview, type BundleReviewCase } from "@/lib/bundle-review";
import type { Intervention } from "@/lib/types";
import type { ExamResult } from "@/lib/workspace-data";

/**
 * 抗生素时效（规则）边界 + Bundle 时效复盘聚合：
 * 识别前已用 / 超 1h 首剂 / 超 1h 未首剂 / 窗内未首剂 / 缺失 /
 * 疗程天数与停用 / 培养待回报·已回报·回报未接入；
 * 复盘严格分母（pending_review 不进）、卡点、月度分布、缺失不编造。
 */

const iv = (
  type: Intervention["type"], label: string,
  startHour: number, endHour: number | null = null,
): Intervention => ({
  id: `${type}-${startHour}`, stayId: "s1", type, label,
  startHour, endHour, dose: null, doseUnit: null, note: "",
});

const exam = (status: ExamResult["status"], result: string): ExamResult => ({
  id: "e1", category: "培养", title: "血培养（双瓶双侧）", hour: 10,
  result, conclusion: "", status, source: "DEMO 派生",
});

const base = {
  cultureExams: [] as ExamResult[],
  cultureReportAvailable: true,
};

describe("抗生素时效计算", () => {
  it("识别后 1 小时内首剂：及时，疗程第 N 天", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 47, suspectedInfectionHour: 11,
      interventions: [iv("culture", "血培养", 11, 11), iv("antibiotic", "哌拉西林他唑巴坦", 12)],
      cultureExams: [exam("已回报", "阳性：大肠埃希菌（初步鉴定，药敏待回报）")],
    });
    expect(r.firstDoseStatus).toBe("timely");
    expect(r.firstDoseDelayMinutes).toBe(60);
    expect(r.courses).toEqual([expect.objectContaining({
      label: "哌拉西林他唑巴坦", active: true, days: 2,
    })]);
    expect(r.culture.line).toContain("已回报");
    expect(r.culture.line).toContain("大肠埃希菌");
  });

  it("首剂超 1 小时：late 并提示复盘卡点", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 30, suspectedInfectionHour: 10,
      interventions: [iv("culture", "血培养", 10, 10), iv("antibiotic", "美罗培南", 13)],
    });
    expect(r.firstDoseStatus).toBe("late");
    expect(r.firstDoseDelayMinutes).toBe(180);
    expect(r.lines.join("")).toContain("超过 1 小时目标");
  });

  it("超 1 小时未首剂：overdue-missing 标红口径，超时分钟正确", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 15, suspectedInfectionHour: 10,
      interventions: [iv("culture", "血培养", 10, 10)],
    });
    expect(r.firstDoseStatus).toBe("overdue-missing");
    expect(r.remainingMinutes).toBe(-240);
    expect(r.lines.join("")).toContain("超过 1 小时仍无抗生素首剂记录");
    expect(r.missing.join("")).toContain("无抗生素记录");
  });

  it("窗内未首剂：due 显示剩余分钟", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 10.5, suspectedInfectionHour: 10,
      interventions: [iv("culture", "血培养", 10, 10)],
    });
    expect(r.firstDoseStatus).toBe("due");
    expect(r.remainingMinutes).toBe(30);
  });

  it("识别前已在用：明示，不按识别后首剂计算", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 47, suspectedInfectionHour: 20,
      interventions: [iv("antibiotic", "美罗培南", 0), iv("culture", "血培养", 20, 20)],
    });
    expect(r.firstDoseStatus).toBe("already-on");
    expect(r.preExistingLabel).toBe("美罗培南");
    expect(r.firstDoseDelayMinutes).toBeNull();
    expect(r.lines.join("")).toContain("识别参考时刻前已在用");
  });

  it("识别前已停用的抗生素不算已在用，取识别后首剂", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 47, suspectedInfectionHour: 20,
      interventions: [
        iv("antibiotic", "头孢曲松", 0, 10),
        iv("culture", "血培养", 20, 20),
        iv("antibiotic", "哌拉西林他唑巴坦", 20.5),
      ],
    });
    expect(r.firstDoseStatus).toBe("timely");
    expect(r.firstDoseLabel).toBe("哌拉西林他唑巴坦");
    expect(r.courses[0]).toMatchObject({ label: "头孢曲松", active: false, days: 1 });
  });

  it("无感染事件：识别未知、时效无法判定，缺失明示", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 47, suspectedInfectionHour: null, interventions: [],
    });
    expect(r.recognitionHour).toBeNull();
    expect(r.firstDoseStatus).toBe("unknown");
    expect(r.missing.join("")).toContain("识别时间未知");
    expect(r.culture.line).toContain("无送检记录");
    expect(r.lines.join("")).toContain("疗程天数未知");
  });

  it("suspectedInfectionHour 缺失时退回最近感染事件", () => {
    const r = antibioticTimeliness({
      ...base, nowHour: 47, suspectedInfectionHour: null,
      interventions: [iv("culture", "血培养", 11, 11), iv("antibiotic", "美罗培南", 12)],
    });
    expect(r.recognitionHour).toBe(11);
    expect(r.recognitionBasis).toContain("最近一次感染事件");
    expect(r.firstDoseStatus).toBe("timely");
  });

  it("培养待回报与回报未接入分别明示，不编造阳性阴性", () => {
    const pending = antibioticTimeliness({
      ...base, nowHour: 20, suspectedInfectionHour: 10,
      interventions: [iv("culture", "血培养", 10, 10), iv("antibiotic", "美罗培南", 10.5)],
      cultureExams: [exam("待回报", "已送检，孵育中")],
    });
    expect(pending.culture.line).toContain("待回报");
    const notConnected = antibioticTimeliness({
      cultureExams: [], cultureReportAvailable: false,
      nowHour: 20, suspectedInfectionHour: 10,
      interventions: [iv("culture", "血培养", 10, 10), iv("antibiotic", "美罗培南", 10.5)],
    });
    expect(notConnected.culture.line).toContain("回报未接入");
    expect(notConnected.culture.reportResult).toBeNull();
    expect(notConnected.missing.join("")).toContain("培养回报未接入");
  });

  it("疗程天数含首日、停用总天数", () => {
    expect(courseDays(0, 0)).toBe(1);
    expect(courseDays(0, 23)).toBe(1);
    expect(courseDays(0, 24)).toBe(1);
    expect(courseDays(0, 25)).toBe(2);
    expect(courseDays(12, 47)).toBe(2);
    const r = antibioticTimeliness({
      ...base, nowHour: 100, suspectedInfectionHour: 10,
      interventions: [iv("antibiotic", "美罗培南", 10, 82)],
    });
    expect(r.courses[0]).toMatchObject({ active: false, days: 3 });
    expect(r.lines.join("")).toContain("已停用（共 3 天）");
  });
});

const reviewCase = (over: Partial<BundleReviewCase>): BundleReviewCase => ({
  candidateStatus: "confirmed",
  episodeHour: 10,
  episodeMonth: "2026年12月",
  nowHour: 47,
  interventions: [],
  lactatePoints: [],
  mapLatest: 80,
  ...over,
});

describe("Bundle 时效复盘聚合", () => {
  it("pending_review 不进复盘分母，识别未知单独计数", () => {
    const review = buildBundleReview([
      reviewCase({ interventions: [{ type: "antibiotic", startHour: 10.5 }] }),
      reviewCase({ candidateStatus: "pending_review" }),
      reviewCase({ candidateStatus: "not_candidate" }),
      reviewCase({ episodeHour: null }),
    ]);
    expect(review.cases).toBe(1);
    expect(review.pendingReview).toBe(1);
    expect(review.unknownEpisode).toBe(1);
    const antibiotic = review.items.find((i) => i.code === "antibiotic")!;
    expect(antibiotic.applicable).toBe(1);
    expect(antibiotic.withinTarget).toBe(1);
    expect(antibiotic.medianMinutes).toBe(30);
  });

  it("每项耗时/超窗/缺失/平均超时与卡点排序", () => {
    const review = buildBundleReview([
      // 病例 A：抗生素超窗 2h，补液缺失，乳酸及时、复测超窗
      reviewCase({
        interventions: [
          { type: "culture", startHour: 10 },
          { type: "antibiotic", startHour: 13 },
        ],
        lactatePoints: [
          { hour: 10.5, value: 3.2 }, { hour: 16, value: 2.8 },
        ],
        mapLatest: 60,
      }),
      // 病例 B：全部及时，初乳酸不高复测不适用，升压药不适用
      reviewCase({
        episodeMonth: "2027年1月",
        interventions: [
          { type: "culture", startHour: 10.2 },
          { type: "antibiotic", startHour: 10.8 },
          { type: "fluid", startHour: 11 },
        ],
        lactatePoints: [{ hour: 10.4, value: 1.5 }],
      }),
    ]);
    const by = (code: string) => review.items.find((i) => i.code === code)!;
    expect(by("antibiotic")).toMatchObject({
      applicable: 2, withinTarget: 1, late: 1, missing: 0, withinRate: 50,
    });
    expect(by("antibiotic").avgOverdueMinutes).toBe(120);
    expect(by("fluid")).toMatchObject({ applicable: 2, withinTarget: 1, missing: 1 });
    // 补液缺失超时 = 47 - (10+3) = 34h
    expect(by("fluid").avgOverdueMinutes).toBe(34 * 60);
    expect(by("lactate-recheck")).toMatchObject({
      applicable: 1, late: 1, withinTarget: 0,
    });
    // 复测 16h 完成、目标初次 10.5+4=14.5，超时 90 分钟
    expect(by("lactate-recheck").avgOverdueMinutes).toBe(90);
    expect(by("vasopressor")).toMatchObject({ applicable: 1, missing: 1 });
    // 卡点：未达标占比 100% 的升压药/乳酸复测在前，平均超时长者先
    expect(review.bottlenecks[0].code).toBe("vasopressor");
    expect(review.bottlenecks.map((b) => b.code)).toContain("antibiotic");
  });

  it("月度分布按识别月份聚合目标内占比与中位耗时", () => {
    const review = buildBundleReview([
      reviewCase({
        interventions: [{ type: "antibiotic", startHour: 10.5 }],
      }),
      reviewCase({
        episodeMonth: "2027年1月",
        interventions: [{ type: "antibiotic", startHour: 12 }],
      }),
      reviewCase({ episodeMonth: null }),
    ]);
    expect(review.months.map((m) => m.month)).toEqual(["2026年12月", "2027年1月"]);
    const dec = review.months[0].items.find((i) => i.code === "antibiotic")!;
    expect(dec).toMatchObject({ applicable: 1, withinRate: 100, medianMinutes: 30 });
    const jan = review.months[1].items.find((i) => i.code === "antibiotic")!;
    expect(jan).toMatchObject({ applicable: 1, withinRate: 0, medianMinutes: 120 });
    expect(review.notes.join("")).toContain("识别月份未知");
  });

  it("无完成记录时中位耗时为 null 不编造，识别前完成按 0 计", () => {
    const review = buildBundleReview([
      reviewCase({ lactatePoints: [{ hour: 9, value: 1.2 }] }),
    ]);
    const lactate = review.items.find((i) => i.code === "lactate")!;
    expect(lactate.medianMinutes).toBe(0);
    expect(lactate.withinTarget).toBe(1);
    const culture = review.items.find((i) => i.code === "culture")!;
    expect(culture.medianMinutes).toBeNull();
    expect(culture.missing).toBe(1);
  });
});
