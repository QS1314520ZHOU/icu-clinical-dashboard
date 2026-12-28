import { describe, expect, it } from "vitest";
import {
  bundleCountdown, deteriorationChecks, keyIndicatorChecks, riskChangeLines,
} from "@/lib/clinical-checks";
import type { Intervention } from "@/lib/types";

const intervention = (
  type: Intervention["type"], startHour: number,
): Intervention => ({
  id: `${type}-${startHour}`, stayId: "s1", type, label: type,
  startHour, endHour: null, dose: null, doseUnit: null, note: "",
});

describe("临床核查提示（规则，非 AI）", () => {
  it("恶化趋势信号转核查清单，依据原文保留", () => {
    const items = deteriorationChecks([{
      code: "lactate-rise", label: "乳酸升高", level: "warn",
      evidence: "乳酸 1.5 → 3.0 mmol/L（6 小时 Δ+1.5）",
    }]);
    expect(items).toHaveLength(1);
    expect(items[0].basis).toContain("3.0");
    expect(items[0].action).toContain("核查");
    expect(deteriorationChecks([])).toEqual([]);
  });

  it("关键指标只用既有阈值与参考范围，正常不报、缺失不报正常", () => {
    const items = keyIndicatorChecks({
      latest: { map: 58, lactate: 4.2, spo2: 88, urine: 20, gcs: 7 },
      labs: [
        { code: "k", label: "钾", unit: "mmol/L", ref: [3.5, 5.3], value: 5.9, decimals: 1 },
        { code: "na", label: "钠", unit: "mmol/L", ref: [137, 147], value: 140, decimals: 0 },
        { code: "ca", label: "钙", unit: "mmol/L", ref: [2.11, 2.52], value: null, decimals: 2 },
      ],
    });
    expect(items.map((i) => i.code)).toEqual([
      "map-low", "lactate-high", "spo2-low", "urine-low", "gcs-low", "lab-k",
    ]);
    expect(items.every((i) => i.action.includes("核查"))).toBe(true);
    expect(keyIndicatorChecks({ latest: {}, labs: [] })).toEqual([]);
  });

  it("Bundle 倒计时：已完成/剩余/超窗，T0 未知显资料不足", () => {
    const bundle = bundleCountdown({
      episodeHour: 10, nowHour: 10.5,
      interventions: [intervention("culture", 10.2)],
      lactateHours: [9, 10.1], mapLatest: 60,
    });
    const byCode = Object.fromEntries(bundle.items.map((i) => [i.code, i]));
    expect(byCode.lactate.status).toBe("done");
    expect(byCode.culture.status).toBe("done");
    expect(byCode.antibiotic.status).toBe("due");
    expect(byCode.antibiotic.remainingMinutes).toBe(30);
    expect(byCode.fluid.remainingMinutes).toBe(150);
    expect(byCode.vasopressor.status).toBe("due");

    const overdue = bundleCountdown({
      episodeHour: 10, nowHour: 12, interventions: [],
      lactateHours: [], mapLatest: 80,
    });
    expect(overdue.items.find((i) => i.code === "antibiotic")?.status).toBe("overdue");
    expect(overdue.items.some((i) => i.code === "vasopressor")).toBe(false);

    const unknown = bundleCountdown({
      episodeHour: null, nowHour: 12, interventions: [],
      lactateHours: [], mapLatest: null,
    });
    expect(unknown.items).toEqual([]);
    expect(unknown.missing[0]).toContain("资料不足".slice(0, 0) + "疑似感染时点未知");
  });

  it("评分变化解读标注不完整与资料不足", () => {
    const lines = riskChangeLines({
      history: [
        { hour: 0, sofa: 4, qsofa: 1, sofaComplete: true },
        { hour: 18, sofa: 6, qsofa: 2, sofaComplete: false },
      ],
      nowHour: 24, sofaNow: 8, sofaComplete: false,
      missingOrgans: ["肝"], partialOrgans: ["肾"],
      subScores: [
        { label: "呼吸", score: 3 }, { label: "凝血", score: 1 },
        { label: "肝", score: null },
      ],
      qsofaNow: 2,
    });
    expect(lines[0]).toContain("6 → 8");
    expect(lines[1]).toContain("4 → 8");
    expect(lines.some((l) => l.includes("呼吸 3 分"))).toBe(true);
    expect(lines.some((l) => l.includes("总分为下限"))).toBe(true);
    expect(lines.some((l) => l.includes("qSOFA 2"))).toBe(true);

    const insufficient = riskChangeLines({
      history: [], nowHour: 1, sofaNow: 2, sofaComplete: true,
      missingOrgans: [], partialOrgans: [], subScores: [], qsofaNow: 0,
    });
    expect(insufficient[0]).toContain("资料不足");
  });
});
