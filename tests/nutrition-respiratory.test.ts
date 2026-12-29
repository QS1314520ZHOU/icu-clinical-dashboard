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

import { proneCheck } from "@/lib/nutrition-respiratory";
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
    expect(mechanicalPowerEstimate(20, 420, 26, 16)?.value).toBeGreaterThan(0);
    expect(mechanicalPowerEstimate(null, 420, 26, 16)).toBeNull();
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
    expect(nonNutritionalKcal({ propofolMlH: 10, dextroseG24: 30, citrateMmol24: 0 })).toBe(366); // 10×24×1.1+30×3.4
    expect(nonNutritionalKcal({ propofolMlH: null, dextroseG24: 0, citrateMmol24: 0 })).toBeNull();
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

import {
  idealBodyWeightDevine, mnutricScore, nutritionCalcRows,
  respiratoryCalcRows, respiratoryProcessSteps,
} from "@/lib/nutrition-respiratory";

describe("计算口径公式清单", () => {
  it("Devine 理想体重与 BMI 分档计重", () => {
    expect(idealBodyWeightDevine("男", 170)).toBe(65.9);
    expect(idealBodyWeightDevine("女", 160)).toBe(52.4);
    expect(idealBodyWeightDevine(null, 170)).toBeNull();
    const obese = dosingWeight(110, 170, "男");
    expect(obese.dosingKg).toBe(83.5); // 65.9+0.4×(110-65.9)
    expect(dosingWeight(60, 170, "男").dosingKg).toBe(60);
  });
  it("mNUTRIC 逐项计分，要素不全不给假分", () => {
    const m = mnutricScore({ age: 76, apache2: 22, sofa: 8, comorbidities: 2, preIcuDays: 1 });
    expect(m.score).toBe(7); // 2+2+1+1+1
    expect(mnutricScore({ age: 76, apache2: null, sofa: 8, comorbidities: 2, preIcuDays: 1 }).score).toBeNull();
  });
  it("营养口径行含公式代入，缺失不代入", () => {
    const rows = nutritionCalcRows({
      sex: "男", weightKg: 70, heightCm: 170, icuDays: 5,
      deliveredKcal24: 1000, deliveredProtein24: 70,
      days: [{ day: 1, kcalTarget: 1000, kcalDelivered: 500, proteinTarget: 60, proteinDelivered: 30 }],
      propofolMlH: 10, dextroseG24: 30, citrateMmol24: 0,
      nrs: { age: 72, bmi: 24.2, weightLossPct3m: 8, intakePctNormal: 40, diseaseSeverity: 2 },
      mnutric: { age: 72, apache2: 18, sofa: 7, comorbidities: 1, preIcuDays: 0 },
      phosphateSeries: [{ hour: 0, value: 1.2 }, { hour: 24, value: 0.8 }],
    });
    expect(rows.map((r) => r.item)).toEqual(expect.arrayContaining(
      ["BMI", "理想体重（Devine）", "计重体重（BMI 分档）", "热量目标（分期）", "蛋白目标（分期）",
       "热量达标率", "累计缺口", "非营养热量", "过度喂养判定", "NRS2002 评分", "mNUTRIC 评分", "再喂养磷下降"]));
    expect(rows.find((r) => r.item === "热量目标（分期）")?.substitution).toContain("× 70 kg");
    expect(rows.find((r) => r.item === "再喂养磷下降")?.result).toContain("下降 33.3%");
    const missing = nutritionCalcRows({
      sex: null, weightKg: null, heightCm: null, icuDays: null,
      deliveredKcal24: null, deliveredProtein24: null, days: [],
      propofolMlH: null, dextroseG24: null, citrateMmol24: null,
      nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
      mnutric: { age: null, apache2: null, sofa: null, comorbidities: null, preIcuDays: null },
      phosphateSeries: [],
    });
    expect(missing.every((r) => r.result.includes("未知") || r.result.includes("待核实"))).toBe(true);
  });
  it("呼吸口径行：PBW/潮气量/驱动压/氧合/机械功/SBT/VAP", () => {
    const rows = respiratoryCalcRows({
      sex: "男", heightCm: 170, ventilated: true, vtMl: 400,
      pplat: 24, peep: 8, fio2: 50, pao2: 90, pfRatio: 180, rr: 20,
      sbt: { ventilated: true, ventHours: 96, fio2: 50, peep: 8, pfRatio: 180, rr: 20,
        spo2: 94, map: 75, rass: -1, onVasopressor: false,
        gcs: 14, temp: 37.5, hgb: 90, cough: "强", secretions: "少" },
      vapRecorded: { "床头抬高30–45°": true },
    });
    expect(rows.find((r) => r.item === "预测体重 PBW")?.result).toBe("65.9 kg");
    expect(rows.find((r) => r.item === "驱动压")?.substitution).toBe("24 − 8");
    expect(rows.find((r) => r.item === "氧合指数")?.result).toBe("180 mmHg（中度降低）");
    expect(rows.find((r) => r.item === "SBT 脱机初筛标准")?.result).toBe("可进入初筛");
    expect(rows.find((r) => r.item === "VAP 预防核查判定")?.result).toBe("已完成 1/5");
  });
  it("呼吸九步流程，缺失待核实不放行", () => {
    const steps = respiratoryProcessSteps(
      { ventilated: true, ventHours: 200, fio2: 70, peep: 10, pfRatio: 120, rr: 24,
        spo2: 91, map: 70, rass: null, onVasopressor: true,
        gcs: null, temp: null, hgb: null, cough: null, secretions: null },
      { age: 80, sex: "女", heightCm: 160, vtMl: 420, pplat: 28,
        onNeuromuscularBlockade: null, sedationInterruptionToday: null,
        cuffLeakTest: null, postExtubationSupport: null,
        vapRecorded: null, fluidBalance24: 1500 });
    expect(steps.map((x) => x.step)).toEqual([
      "通气启动与肺保护", "氧合目标与 PEEP/FiO₂", "俯卧位/肌松指征",
      "每日镇静中断与脱机筛查", "SBT 实施与失败标准", "拔管评估",
      "拔管后支持", "再插管风险分层", "VAP 预防全程"]);
    expect(steps[2].checks[0].level).toBe("warn"); // 俯卧位评估条件
    expect(steps[5].checks.some((c) => c.level === "unknown")).toBe(true); // 气囊漏气待核实
    expect(steps[8].level).toBe("unknown"); // VAP 无记录待核实
  });
});

import {
  mechanicalPowerEstimate, pfGrade, refeedingAssessment,
} from "@/lib/nutrition-respiratory";

describe("公式修复（2026-12-28 九项）", () => {
  it("1 肥胖蛋白按理想体重，详情/质控/口径表统一计重", () => {
    const dw = dosingWeight(110, 170, "男");
    expect(dw.dosingKg).toBe(83.5); // 热量校正体重
    expect(dw.proteinKg).toBe(65.9); // 蛋白理想体重
    const checks = nutritionChecks({ ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内",
      weightKg: 110, dosingKg: dw.dosingKg, proteinKg: dw.proteinKg,
      deliveredKcal24: 2000, deliveredProtein24: 100 });
    const protein = checks.find((c) => c.label === "蛋白达标");
    expect(protein?.level).toBe("ok"); // 100/(1.65×65.9)=92%，按实际体重则严重不足
    expect(protein?.detail).toContain("蛋白计重体重 65.9 kg");
    const qc = nutritionQcSummary([{ ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内",
      weightKg: 110, dosingKg: dw.dosingKg, proteinKg: dw.proteinKg, deliveredKcal24: 1900 }]);
    expect(qc.attainment80Pct).toBe(100); // 按校正体重目标 2296 的 83%；按实际体重仅 63%
    const rows = nutritionCalcRows({
      sex: "男", weightKg: 110, heightCm: 170, icuDays: 10,
      deliveredKcal24: 2000, deliveredProtein24: 100, days: [],
      propofolMlH: 0, dextroseG24: 0, citrateMmol24: 0,
      nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
      mnutric: { age: null, apache2: null, sofa: null, comorbidities: null, preIcuDays: null },
      phosphateSeries: [],
    });
    expect(rows.find((r) => r.item === "蛋白目标（分期）")?.substitution).toContain("× 65.9 kg");
    expect(rows.find((r) => r.item === "热量目标（分期）")?.substitution).toContain("× 83.5 kg");
  });

  it("2 无峰压为弹性分量下限估算并明示低估，有峰压用峰压", () => {
    const lower = mechanicalPowerEstimate(20, 420, 26, 16);
    expect(lower?.kind).toBe("elastic-lower-bound");
    expect(lower?.label).toContain("下限");
    expect(lower?.label).toContain("低估");
    const full = mechanicalPowerEstimate(20, 420, 26, 16, 34);
    expect(full?.kind).toBe("full");
    expect(full!.value).toBeGreaterThan(lower!.value);
    const base = {
      sex: "男" as const, heightCm: 170, ventilated: true, vtMl: 420,
      pplat: 26, peep: 10, fio2: 50, pao2: 90, pfRatio: 180, rr: 20,
      sbt: { ventilated: true, ventHours: 96, fio2: 50, peep: 10, pfRatio: 180, rr: 20,
        spo2: 94, map: 75, rass: -1, onVasopressor: false,
        gcs: 14, temp: 37.5, hgb: 90, cough: "强" as const, secretions: "少" as const },
      vapRecorded: null,
    };
    const noPeak = respiratoryCalcRows(base).find((r) => r.item.includes("机械功"));
    expect(noPeak?.item).toContain("下限");
    expect(noPeak?.result).toContain("低估");
    expect(noPeak?.formula).toContain("不是完整机械功");
    const withPeak = respiratoryCalcRows({ ...base, ppeak: 34 })
      .find((r) => r.item.includes("机械功"));
    expect(withPeak?.item).toBe("机械功估算");
    expect(withPeak?.substitution).toContain("34 − 0.5×16");
  });

  it("3 再喂养单点未知、按 hour 排序、首值基线、未舍入分级", () => {
    expect(refeedingCheck([{ hour: 0, value: 1.0 }]).level).toBe("unknown");
    const rows = nutritionCalcRows({
      sex: null, weightKg: null, heightCm: null, icuDays: null,
      deliveredKcal24: null, deliveredProtein24: null, days: [],
      propofolMlH: null, dextroseG24: null, citrateMmol24: null,
      nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
      mnutric: { age: null, apache2: null, sofa: null, comorbidities: null, preIcuDays: null },
      phosphateSeries: [{ hour: 0, value: 1.0 }],
    });
    const row = rows.find((r) => r.item === "再喂养磷下降");
    expect(row?.result).toContain("未知");
    expect(row?.result).not.toContain("下降 0%");
    // 乱序输入按 hour 排序：首值 1.2 → 最新 0.8
    const sorted = refeedingCheck([{ hour: 24, value: 0.8 }, { hour: 0, value: 1.2 }]);
    expect(sorted.level).toBe("danger");
    expect(sorted.detail).toContain("参照基线");
    expect(sorted.detail).toContain("可能低估");
    // 首值基线而非峰值：1.0→1.4→1.0 不误判下降
    expect(refeedingCheck([{ hour: 0, value: 1.0 }, { hour: 12, value: 1.4 },
      { hour: 24, value: 1.0 }]).level).toBe("ok");
    // 未舍入分级：下降 30.4% 为重度（舍入 30% 会漏判）
    expect(refeedingAssessment([{ hour: 0, value: 1.0 }, { hour: 24, value: 0.696 }])?.grade)
      .toBe("重度下降");
    expect(refeedingCheck([{ hour: 0, value: 0.8 }, { hour: 24, value: 1.0 }]).detail)
      .toContain("上升");
  });

  it("4 累计缺口热量/蛋白分别按各自齐全日，缺失不按 0", () => {
    const gap = cumulativeGap([
      { day: 1, kcalTarget: 1000, kcalDelivered: 500, proteinTarget: 60, proteinDelivered: 30 },
      { day: 2, kcalTarget: 1500, kcalDelivered: 1500, proteinTarget: 80, proteinDelivered: null },
      { day: 3, kcalTarget: 1500, kcalDelivered: null, proteinTarget: 80, proteinDelivered: 80 },
    ]);
    expect(gap.kcalDays).toBe(2); expect(gap.proteinDays).toBe(2);
    expect(gap.kcalDeficit).toBe(500); expect(gap.proteinDeficit).toBe(30);
    const onlyProtein = cumulativeGap([
      { day: 1, kcalTarget: null, kcalDelivered: null, proteinTarget: 60, proteinDelivered: 30 },
    ]);
    expect(onlyProtein.kcalDeficit).toBeNull();
    expect(onlyProtein.proteinDeficit).toBe(30);
    expect(onlyProtein.proteinDays).toBe(1);
  });

  it("5 身高缺失暂按实际体重待核实，口径表代入与结果一致", () => {
    const dw = dosingWeight(70, null, "男");
    expect(dw.dosingKg).toBe(70); expect(dw.proteinKg).toBe(70);
    expect(dw.basis).toContain("暂按实际体重");
    expect(dw.basis).toContain("待核实");
    const rows = nutritionCalcRows({
      sex: "男", weightKg: 70, heightCm: null, icuDays: 5,
      deliveredKcal24: 1000, deliveredProtein24: 70, days: [],
      propofolMlH: 0, dextroseG24: 0, citrateMmol24: 0,
      nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
      mnutric: { age: null, apache2: null, sofa: null, comorbidities: null, preIcuDays: null },
      phosphateSeries: [],
    });
    const dosingRow = rows.find((r) => r.item === "计重体重（BMI 分档）");
    expect(dosingRow?.substitution).toContain("暂按实际体重 70 kg");
    expect(dosingRow?.result).toContain("热量 70 kg、蛋白 70 kg");
    expect(dosingRow?.result).toContain("待核实");
    expect(rows.find((r) => r.item === "热量目标（分期）")?.substitution).toContain("待核实");
    expect(rows.find((r) => r.item === "BMI")?.result).toBe("未知");
  });

  it("6 营养达标与总热量过度分别呈现，非营养缺失已超 110% 仍判过度", () => {
    const base = { ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内" as const,
      weightKg: 60, deliveredProtein24: 90 }; // 热量目标 27.5×60=1650
    const withNonNutri = nutritionChecks({ ...base, deliveredKcal24: 1400, nonNutriKcal: 500 });
    expect(withNonNutri.find((c) => c.label === "热量达标")?.level).toBe("ok"); // 营养 84.8%
    expect(withNonNutri.find((c) => c.label === "总热量过度")?.level).toBe("warn"); // 总 115.2%
    const missingOver = nutritionChecks({ ...base, deliveredKcal24: 1900, nonNutriKcal: null });
    expect(missingOver.find((c) => c.label === "总热量过度")?.level).toBe("warn");
    expect(missingOver.find((c) => c.label === "总热量过度")?.detail).toContain("必然过度");
    const missingOk = nutritionChecks({ ...base, deliveredKcal24: 1400, nonNutriKcal: null });
    expect(missingOk.find((c) => c.label === "总热量过度")?.level).toBe("unknown");
  });

  it("7 BMI/达标/潮气量判定用未舍入值", () => {
    expect(dosingWeight(86.58, 170, "男").dosingKg).toBe(86.58); // BMI 29.96 <30
    expect(dosingWeight(86.82, 170, "男").dosingKg!).toBeLessThan(86.82); // BMI 30.04 ≥30
    const base = { ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内" as const,
      weightKg: 60, deliveredProtein24: 90, nonNutriKcal: 0 };
    const justUnder = nutritionChecks({ ...base, deliveredKcal24: 1313.4 }); // 79.6%
    expect(justUnder.find((c) => c.label === "热量达标")?.level).toBe("warn");
    expect(justUnder.find((c) => c.label === "热量达标")?.detail).toContain("79.6%");
    const justOver = nutritionChecks({ ...base, deliveredKcal24: 1821.6 }); // 110.4%
    expect(justOver.find((c) => c.label === "热量达标")?.level).toBe("warn");
    expect(justOver.find((c) => c.label === "热量达标")?.detail).toContain("110.4%");
  });

  it("8 氧合指数柏林边界统一，代入与结果一致", () => {
    expect(pfGrade(100)?.label).toBe("重度降低");
    expect(pfGrade(100.1)?.label).toBe("中度降低");
    expect(pfGrade(200)?.label).toBe("中度降低");
    expect(pfGrade(300)?.label).toBe("轻度降低");
    expect(pfGrade(300.1)?.level).toBe("ok");
    expect(pfGrade(0)).toBeNull();
    const base = {
      sex: "男" as const, heightCm: 170, ventilated: true, vtMl: 530,
      pplat: 24, peep: 8, fio2: 50, pao2: 90, rr: 20,
      sbt: { ventilated: true, ventHours: 96, fio2: 50, peep: 8, pfRatio: 180, rr: 20,
        spo2: 94, map: 75, rass: -1, onVasopressor: false,
        gcs: 14, temp: 37.5, hgb: 90, cough: "强" as const, secretions: "少" as const },
      vapRecorded: null,
    };
    const consistent = respiratoryCalcRows({ ...base, pfRatio: 182 });
    expect(consistent.find((r) => r.item === "氧合指数")?.result).toContain("180 mmHg");
    expect(consistent.find((r) => r.item === "氧合指数")?.substitution).toContain("以复算为准");
    expect(consistent.find((r) => r.item === "潮气量（mL/kg PBW）")?.result).toContain("超过 8");
    const inconsistent = respiratoryCalcRows({ ...base, pfRatio: 260 });
    expect(inconsistent.find((r) => r.item === "氧合指数")?.result).toContain("260 mmHg");
    expect(inconsistent.find((r) => r.item === "氧合指数")?.substitution).toContain("适配层");
    const steps = respiratoryProcessSteps(
      { ...base.sbt, pfRatio: 300 },
      { age: 60, sex: "男", heightCm: 170, vtMl: 400, pplat: 24,
        onNeuromuscularBlockade: false, sedationInterruptionToday: true,
        cuffLeakTest: "通过", postExtubationSupport: null,
        vapRecorded: null, fluidBalance24: 0 });
    const pfCheck = steps[1].checks.find((c) => c.label === "氧合指数");
    expect(pfCheck?.level).toBe("warn"); // 300 为轻度，与页面一致
    expect(pfCheck?.detail).toContain("轻度降低");
  });

  it("9 异常输入判未知/数据异常，不出 Infinity/NaN/负值正常", () => {
    expect(dosingWeight(0, 170).dosingKg).toBeNull();
    expect(dosingWeight(-70, 170).dosingKg).toBeNull();
    expect(dosingWeight(70, -170).basis).toContain("数据异常");
    const bad = nutritionChecks({ ...REAL_NUTRITION_MISSING, icuHours: 240, route: "肠内",
      weightKg: -60, deliveredKcal24: -100, deliveredProtein24: -5, glucose: -1 });
    expect(bad.find((c) => c.label === "热量达标")?.level).toBe("unknown");
    expect(bad.find((c) => c.label === "热量达标")?.detail).toContain("数据异常");
    expect(bad.every((c) => !/Infinity|NaN/.test(c.detail))).toBe(true);
    const sbtBase = { ventilated: true, ventHours: 72, fio2: 40, peep: 6, pfRatio: 220,
      rr: 18, spo2: 96, map: 75, rass: -1, onVasopressor: false };
    expect(sbtScreen({ ...sbtBase, fio2: 120 }).status).toBe("暂不适合");
    expect(sbtScreen({ ...sbtBase, fio2: 10 }).checks[0].level).toBe("unknown");
    expect(sbtScreen({ ...sbtBase, peep: -1 }).status).toBe("暂不适合");
    expect(sbtScreen({ ...sbtBase, pfRatio: -5 }).status).toBe("待核实");
    expect(mechanicalPowerEstimate(20, 420, 10, -5)).toBeNull(); // 负驱动压
    expect(mechanicalPowerEstimate(0, 420, 26, 16)).toBeNull();
    expect(mechanicalPowerEstimate(20, 420, 26, 16, 20)).toBeNull(); // 峰压<平台压
    expect(nonNutritionalKcal({ propofolMlH: -1, dextroseG24: 0, citrateMmol24: 0 })).toBeNull();
    expect(cumulativeGap([{ day: 1, kcalTarget: 1000, kcalDelivered: -500,
      proteinTarget: 60, proteinDelivered: 30 }]).kcalDeficit).toBeNull();
    const rows = respiratoryCalcRows({
      sex: "男", heightCm: 170, ventilated: true, vtMl: 400,
      pplat: 10, peep: 15, fio2: 120, pao2: 90, pfRatio: null, rr: 20,
      sbt: { ...sbtBase, fio2: 120, gcs: 14, temp: 37.5, hgb: 90,
        cough: "强", secretions: "少" },
      vapRecorded: null,
    });
    expect(rows.find((r) => r.item === "驱动压")?.result).toContain("数据异常");
    expect(rows.find((r) => r.item === "氧合指数")?.result).toBe("未知");
    expect(rows.every((r) => !/Infinity|NaN/.test(r.result + r.substitution))).toBe(true);
  });
});
