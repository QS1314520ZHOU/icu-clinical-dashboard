import { describe, expect, it } from "vitest";
import { evaluateSepsis, overallRisk, type SepsisInputs } from "@/lib/sepsis";

const BASE: SepsisInputs = {
  hoursSinceSuspectedInfection: 10,
  infectionPaired: true,
  baselineSofa: 2,
  baselineComplete: true,
  currentSofa: 5,
  peakSofa: 5,
  lactate: 1.5,
  map: 72,
  urineMlPerHour: 45,
  onVasopressor: false,
};

describe("脓毒症预警触发", () => {
  it("疑似感染 + SOFA 升高 ≥2 触发", () => {
    const result = evaluateSepsis(BASE);
    expect(result.triggered).toBe(true);
    expect(result.sofaDelta).toBe(3);
    expect(result.level).toBe("warn"); // 触发本身至少警告
  });
  it("SOFA 只升高 1 分不触发", () => {
    expect(evaluateSepsis({ ...BASE, currentSofa: 3, peakSofa: 3 }).triggered).toBe(false);
  });
  it("无疑似感染事件不触发（即使 SOFA 大幅升高）", () => {
    const result = evaluateSepsis({ ...BASE, hoursSinceSuspectedInfection: null, currentSofa: 12 });
    expect(result.triggered).toBe(false);
  });
  it("疑似感染超出 48h 窗口不触发", () => {
    expect(evaluateSepsis({ ...BASE, hoursSinceSuspectedInfection: 49 }).triggered).toBe(false);
    expect(evaluateSepsis({ ...BASE, hoursSinceSuspectedInfection: 48 }).triggered).toBe(true);
  });
  it("SOFA 基线缺失时不触发并标注缺失", () => {
    const result = evaluateSepsis({ ...BASE, baselineSofa: null, peakSofa: null });
    expect(result.triggered).toBe(false);
    expect(result.missing).toContain("SOFA");
  });
});

describe("脓毒症风险分层", () => {
  it("乳酸 ≥2 或尿量 <30 升为警告", () => {
    expect(evaluateSepsis({ ...BASE, lactate: 2.0 }).level).toBe("warn");
    expect(evaluateSepsis({ ...BASE, urineMlPerHour: 29 }).level).toBe("warn");
  });
  it("乳酸 ≥4 升为高风险", () => {
    expect(evaluateSepsis({ ...BASE, lactate: 4.0 }).level).toBe("high");
  });
  it("MAP <65 且使用升压药升为高风险；不用药不升", () => {
    expect(evaluateSepsis({ ...BASE, map: 64, onVasopressor: true }).level).toBe("high");
    expect(evaluateSepsis({ ...BASE, map: 64, onVasopressor: false }).level).toBe("warn");
  });
  it("乳酸缺失时标注缺失且不按正常分层抬升", () => {
    const result = evaluateSepsis({ ...BASE, lactate: null });
    expect(result.missing).toContain("乳酸");
    expect(result.level).toBe("warn");
  });
});

describe("综合风险等级", () => {
  const args = {
    sepsisLevel: "stable" as const, sepsisTriggered: false,
    sofaTotal: 0, sofaComplete: true, qsofaTotal: 0, qsofaComplete: true,
    map: 85, spo2: 98, mapLowHours: 0, spo2LowHours: 0,
  };
  it("稳定患者", () => {
    expect(overallRisk(args).level).toBe("stable");
  });
  it("SOFA ≥10 为高风险；MAP/SpO2 须持续或极端值才定高风险", () => {
    expect(overallRisk({ ...args, sofaTotal: 10 }).level).toBe("high");
    expect(overallRisk({ ...args, map: 59 }).level).toBe("warn"); // 单点
    expect(overallRisk({ ...args, map: 59, mapLowHours: 2 }).level).toBe("high");
    expect(overallRisk({ ...args, map: 54 }).level).toBe("high"); // 极端值
    expect(overallRisk({ ...args, spo2: 87 }).level).toBe("warn");
    expect(overallRisk({ ...args, spo2: 87, spo2LowHours: 3 }).level).toBe("high");
    expect(overallRisk({ ...args, spo2: 84 }).level).toBe("high");
  });
  it("qSOFA ≥2 为警告，SOFA 3–5 为关注", () => {
    expect(overallRisk({ ...args, qsofaTotal: 2 }).level).toBe("warn");
    expect(overallRisk({ ...args, sofaTotal: 4 }).level).toBe("watch");
  });
  it("脓毒症触发至少警告", () => {
    expect(overallRisk({ ...args, sepsisTriggered: true, sepsisLevel: "warn" }).level).toBe("warn");
    expect(overallRisk({ ...args, sepsisTriggered: true, sepsisLevel: "high" }).level).toBe("high");
  });
});
