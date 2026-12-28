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
