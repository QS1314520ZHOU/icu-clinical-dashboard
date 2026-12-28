import { describe, expect, it } from "vitest";
import {
  demoNutrition, nutritionChecks, nutritionTargets, sbtScreen, vapChecks,
  REAL_NUTRITION_MISSING,
} from "@/lib/nutrition-respiratory";

describe("营养规则（迁移口径）", () => {
  it("分期目标：早期低热卡、恢复期全量", () => {
    expect(nutritionTargets(2)?.kcal).toEqual([10, 20]);
    expect(nutritionTargets(10)?.kcal).toEqual([25, 30]);
    expect(nutritionTargets(null)).toBeNull();
  });
  it("入科≥48h未启动判延迟异常", () => {
    const checks = nutritionChecks({ ...REAL_NUTRITION_MISSING, icuHours: 72, route: "未开始" });
    expect(checks[0].level).toBe("danger");
  });
  it("真实模式缺失全部未知，不编造达标", () => {
    const checks = nutritionChecks(REAL_NUTRITION_MISSING);
    expect(checks.every((c) => c.level === "unknown")).toBe(true);
  });
  it("电解质不全再喂养未知，偏低异常", () => {
    const base = { ...REAL_NUTRITION_MISSING, route: "肠内" as const, icuHours: 96 };
    expect(nutritionChecks(base).find((c) => c.label === "再喂养风险")?.level).toBe("unknown");
    expect(nutritionChecks({ ...base, phosphate: 0.6, potassium: 4, magnesium: 0.9 })
      .find((c) => c.label === "再喂养风险")?.level).toBe("danger");
  });
  it("DEMO 派生确定性", () => {
    expect(demoNutrition("p1", 96)).toEqual(demoNutrition("p1", 96));
  });
});

describe("呼吸规则（迁移口径）", () => {
  const base = {
    ventilated: true, ventHours: 72, fio2: 40, peep: 6, pfRatio: 220,
    rr: 18, spo2: 96, map: 75, rass: -1, onVasopressor: false,
  };
  it("门槛全过可进入初筛", () => {
    expect(sbtScreen(base).status).toBe("可进入初筛");
  });
  it("FiO2/PEEP 缺失不进入初筛，RASS 缺失待核实", () => {
    expect(sbtScreen({ ...base, peep: null }).status).toBe("暂不适合");
    expect(sbtScreen({ ...base, rass: null }).status).toBe("待核实");
  });
  it("升压药使用中暂不适合", () => {
    expect(sbtScreen({ ...base, onVasopressor: true }).status).toBe("暂不适合");
  });
  it("VAP 无结构化记录待核实，不冒充完成", () => {
    expect(vapChecks(true, null).every((c) => c.level === "unknown")).toBe(true);
    expect(vapChecks(false, null)[0].detail).toContain("不适用");
  });
});

import {
  airwayChecks, demoAirway, demoNutritionDetail, demoVentSeries,
  extubationRiskChecks, nrs2002, refeedingCheck, sbtFullChecks,
  REAL_AIRWAY_MISSING, REAL_NUTRITION_DETAIL,
} from "@/lib/nutrition-respiratory";

describe("营养深入临床", () => {
  it("NRS2002 要素不全待核实不给假分", () => {
    const r = nrs2002(REAL_NUTRITION_DETAIL.nrs);
    expect(r.score).toBeNull(); expect(r.risk).toBe("待核实");
  });
  it("NRS2002 高龄+受损+重症判有风险", () => {
    const r = nrs2002({ age: 75, bmi: 19, weightLossPct3m: 12, intakePctNormal: 40, diseaseSeverity: 3 });
    expect(r.score).toBeGreaterThanOrEqual(3); expect(r.risk).toBe("有营养风险");
  });
  it("DEMO 详情含达标趋势/耐受/中断且确定性", () => {
    const a = demoNutritionDetail("p1", 120, 70);
    expect(a).toEqual(demoNutritionDetail("p1", 120, 70));
    expect(a.days.length).toBeGreaterThan(1);
    expect(a.tolerance?.length).toBe(4);
    expect(a.interruptions).not.toBeNull();
  });
  it("磷下降>30% 再喂养异常，序列不足未知", () => {
    expect(refeedingCheck([{ hour: 0, value: 1.2 }, { hour: 24, value: 0.7 }]).level).toBe("danger");
    expect(refeedingCheck([{ hour: 0, value: 1 }]).level).toBe("unknown");
  });
});

describe("呼吸深入临床", () => {
  const full = {
    ventilated: true, ventHours: 72, fio2: 40, peep: 6, pfRatio: 220,
    rr: 18, spo2: 96, map: 75, rass: -1, onVasopressor: false,
    gcs: 14, temp: 37.2, hgb: 95, cough: "强" as const, secretions: "少" as const,
  };
  it("SBT 全项含意识/体温/咳嗽/分泌物，缺失待核实", () => {
    expect(sbtFullChecks(full).every((c) => c.level === "ok")).toBe(true);
    expect(sbtFullChecks({ ...full, cough: null }).find((c) => c.label === "咳嗽反射")?.level).toBe("unknown");
  });
  it("拔管风险因素清单，高龄长通气命中", () => {
    const checks = extubationRiskChecks({
      age: 80, ventHours: 300, cough: "弱", secretions: "多",
      fluidBalance24: 1800, pfRatio: 160,
    });
    expect(checks.every((c) => c.level === "warn")).toBe(true);
    expect(extubationRiskChecks({ age: null, ventHours: null, cough: null, secretions: null, fluidBalance24: null, pfRatio: null })
      .every((c) => c.level === "unknown")).toBe(true);
  });
  it("通气序列驱动压=平台压-PEEP", () => {
    const s = demoVentSeries("p1", [{ hour: 0, fio2: 60, pfRatio: 150 }, { hour: 6, fio2: 40, pfRatio: 260 }]);
    expect(s[0].pplat! - s[0].peep!).toBe(s[0].driving);
  });
  it("气道管理真实缺失全未知，DEMO 有记录", () => {
    expect(airwayChecks(REAL_AIRWAY_MISSING).every((c) => c.level === "unknown")).toBe(true);
    expect(demoAirway("p1", true).tube).not.toBeNull();
    expect(demoAirway("p1", false).tube).toBeNull();
  });
});

import { mechanicalPower, proneCheck } from "@/lib/nutrition-respiratory";
describe("指南口径", () => {
  it("再喂养磷下降分级", () => {
    expect(refeedingCheck([{hour:0,value:1.2},{hour:24,value:1.0}]).level).toBe("warn");
    expect(refeedingCheck([{hour:0,value:1.2},{hour:24,value:0.6}]).level).toBe("danger");
  });
  it("俯卧位评估条件", () => {
    expect(proneCheck(120, 70, 10).level).toBe("warn");
    expect(proneCheck(220, 40, 6).level).toBe("ok");
    expect(proneCheck(null, 70, 10).level).toBe("unknown");
  });
  it("机械功估算缺失未知", () => {
    expect(mechanicalPower(20, 420, 26, 16)).toBeGreaterThan(0);
    expect(mechanicalPower(null, 420, 26, 16)).toBeNull();
  });
});

import {
  cumulativeGap, dosingWeight, enReadinessChecks, intolerancePathwayChecks,
  nonNutritionalKcal, nutritionQcSummary, pnDecisionCheck, refeedingRiskCheck,
  specialPopulationChecks,
} from "@/lib/nutrition-respiratory";

describe("重症营养完整管理", () => {
  it("肥胖按校正体重计重，缺身高待核实", () => {
    const d = dosingWeight(110, 170);
    expect(d.bmi).toBeGreaterThanOrEqual(30);
    expect(d.dosingKg!).toBeLessThan(110);
    expect(dosingWeight(70, null).bmi).toBeNull();
  });
  it("累计缺口与非营养热量，未知不低估", () => {
    const gap = cumulativeGap([
      { day: 1, kcalTarget: 1000, kcalDelivered: 500, proteinTarget: 60, proteinDelivered: 30 },
      { day: 2, kcalTarget: 1500, kcalDelivered: 1200, proteinTarget: 80, proteinDelivered: 64 },
    ]);
    expect(gap.kcalDeficit).toBe(800); expect(gap.kcalPct).toBe(68);
    expect(cumulativeGap([]).kcalDeficit).toBeNull();
    expect(nonNutritionalKcal({ propofolMlH: 10, dextroseKcal24: 100, citrateKcal24: 0 })).toBe(364);
    expect(nonNutritionalKcal({ propofolMlH: null, dextroseKcal24: 0, citrateKcal24: 0 })).toBeNull();
  });
  it("启动门控：低血压暂缓、胃肠禁忌待核实", () => {
    const c = enReadinessChecks({ map: 58, lactate: 5, vasopressorDose: 0.5, onVasopressor: true });
    expect(c[0].level).toBe("danger");
    expect(c.find((x) => x.label === "胃肠禁忌")?.level).toBe("unknown");
    expect(enReadinessChecks({ map: 80, lactate: 1, vasopressorDose: null, onVasopressor: false })[0].level).toBe("ok");
  });
  it("肠外时机分风险层", () => {
    expect(pnDecisionCheck({ icuDays: 4, route: "未开始", attainmentPct: null, nrsScore: 6, parenteralPct: 0 }).level).toBe("warn");
    expect(pnDecisionCheck({ icuDays: 8, route: "肠内", attainmentPct: 45, nrsScore: 3, parenteralPct: 0 }).detail).toContain("补充性肠外");
    expect(pnDecisionCheck({ icuDays: 5, route: "肠内", attainmentPct: 90, nrsScore: 3, parenteralPct: 0 }).level).toBe("ok");
    expect(pnDecisionCheck({ icuDays: null, route: null, attainmentPct: null, nrsScore: null, parenteralPct: null }).level).toBe("unknown");
  });
  it("不耐受路径与再喂养分层", () => {
    const c = intolerancePathwayChecks(
      [{ hourAgo: 4, gastricResidualMl: 650, bloating: true, diarrheaStools: 5, vomiting: true }],
      [{ reason: "暂停", hours: 8 }]);
    expect(c.filter((x) => x.level === "warn").length).toBeGreaterThanOrEqual(3);
    expect(intolerancePathwayChecks(null, null)[0].level).toBe("unknown");
    expect(refeedingRiskCheck({ age: 70, bmi: 15, weightLossPct3m: 20, intakePctNormal: 20, diseaseSeverity: 3 }, true).level).toBe("danger");
    expect(refeedingRiskCheck({ age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null }, null).level).toBe("unknown");
  });
  it("特殊人群命中与未知", () => {
    const c = specialPopulationChecks({ age: 85, bmi: 33, diagnosis: "脓毒性休克", pfRatio: 180, onRrt: true, creatinineMgDl: 3, bilirubinMgDl: 1 });
    expect(c.map((x) => x.label)).toEqual(expect.arrayContaining(["脓毒症", "ARDS/低氧", "CRRT", "肥胖", "高龄"]));
    expect(specialPopulationChecks({ age: null, bmi: null, diagnosis: null, pfRatio: null, onRrt: null, creatinineMgDl: null, bilirubinMgDl: null })[0].level).toBe("unknown");
  });
  it("全科质控分母只含可判定者", () => {
    const qc = nutritionQcSummary([demoNutrition("p1", 120), REAL_NUTRITION_MISSING]);
    expect(qc.total).toBe(2);
    expect(nutritionQcSummary([REAL_NUTRITION_MISSING]).startedWithin48Pct).toBeNull();
  });
  it("低血糖异常、过度喂养待复核", () => {
    const low = nutritionChecks({ ...REAL_NUTRITION_MISSING, glucose: 3.2 });
    expect(low.find((c) => c.label === "血糖")?.level).toBe("danger");
    const over = nutritionChecks({ ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内",
      weightKg: 60, deliveredKcal24: 2400, deliveredProtein24: 120 });
    expect(over.find((c) => c.label === "热量达标")?.level).toBe("warn");
  });
});
