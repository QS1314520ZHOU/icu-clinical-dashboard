import { describe, expect, it } from "vitest";
import {
  cardiovascularScore, cnsScore, coagulationScore, computeQsofa, computeSofa,
  liverScore, renalScore, respiratoryScore, type SofaInputs,
} from "@/lib/sofa";

describe("SOFA 呼吸项", () => {
  it("PaO2/FiO2 边界", () => {
    expect(respiratoryScore(400, false).score).toBe(0);
    expect(respiratoryScore(399, false).score).toBe(1);
    expect(respiratoryScore(300, false).score).toBe(1);
    expect(respiratoryScore(299, false).score).toBe(2);
    expect(respiratoryScore(200, true).score).toBe(2);
    expect(respiratoryScore(199, true).score).toBe(3);
    expect(respiratoryScore(100, true).score).toBe(3);
    expect(respiratoryScore(99, true).score).toBe(4);
  });
  it("无呼吸支持时 <200 封顶 2 分", () => {
    expect(respiratoryScore(150, false).score).toBe(2);
    expect(respiratoryScore(80, false).score).toBe(2);
  });
  it("缺失不计分", () => {
    const sub = respiratoryScore(null, false);
    expect(sub.score).toBeNull();
    expect(sub.missing).toBe(true);
  });
});

describe("SOFA 凝血/肝/中枢项", () => {
  it("血小板边界", () => {
    expect(coagulationScore(150).score).toBe(0);
    expect(coagulationScore(149).score).toBe(1);
    expect(coagulationScore(100).score).toBe(1);
    expect(coagulationScore(99).score).toBe(2);
    expect(coagulationScore(50).score).toBe(2);
    expect(coagulationScore(49).score).toBe(3);
    expect(coagulationScore(20).score).toBe(3);
    expect(coagulationScore(19).score).toBe(4);
  });
  it("胆红素边界", () => {
    expect(liverScore(1.19).score).toBe(0);
    expect(liverScore(1.2).score).toBe(1);
    expect(liverScore(2.0).score).toBe(2);
    expect(liverScore(6.0).score).toBe(3);
    expect(liverScore(12.0).score).toBe(4);
  });
  it("GCS 边界", () => {
    expect(cnsScore(15).score).toBe(0);
    expect(cnsScore(14).score).toBe(1);
    expect(cnsScore(13).score).toBe(1);
    expect(cnsScore(12).score).toBe(2);
    expect(cnsScore(10).score).toBe(2);
    expect(cnsScore(9).score).toBe(3);
    expect(cnsScore(6).score).toBe(3);
    expect(cnsScore(5).score).toBe(4);
  });
});

describe("SOFA 心血管项", () => {
  it("MAP 与升压药剂量", () => {
    const none = { norepinephrine: 0, epinephrine: 0, dopamine: 0, dobutamine: 0 };
    expect(cardiovascularScore(70, none).score).toBe(0);
    expect(cardiovascularScore(69, none).score).toBe(1);
    expect(cardiovascularScore(80, { ...none, dopamine: 5 }).score).toBe(2);
    expect(cardiovascularScore(80, { ...none, dobutamine: 3 }).score).toBe(2);
    expect(cardiovascularScore(80, { ...none, dopamine: 5.1 }).score).toBe(3);
    expect(cardiovascularScore(80, { ...none, dopamine: 15.1 }).score).toBe(4);
    expect(cardiovascularScore(80, { ...none, norepinephrine: 0.1 }).score).toBe(3);
    expect(cardiovascularScore(80, { ...none, epinephrine: 0.11 }).score).toBe(4);
  });
  it("MAP 缺失且未用药时不计分，用药时可计分", () => {
    const none = { norepinephrine: 0, epinephrine: 0, dopamine: 0, dobutamine: 0 };
    expect(cardiovascularScore(null, none).score).toBeNull();
    expect(cardiovascularScore(null, { ...none, norepinephrine: 0.05 }).score).toBe(3);
  });
});

describe("SOFA 肾项", () => {
  it("肌酐边界", () => {
    expect(renalScore(1.19, { totalMl: 1000, coverageHours: 24, expectedHours: 24 }).score).toBe(0);
    expect(renalScore(1.2, { totalMl: 1000, coverageHours: 24, expectedHours: 24 }).score).toBe(1);
    expect(renalScore(2.0, { totalMl: 1000, coverageHours: 24, expectedHours: 24 }).score).toBe(2);
    expect(renalScore(3.5, { totalMl: 1000, coverageHours: 24, expectedHours: 24 }).score).toBe(3);
    expect(renalScore(5.0, { totalMl: 1000, coverageHours: 24, expectedHours: 24 }).score).toBe(4);
  });
  it("尿量可抬高得分", () => {
    expect(renalScore(1.0, { totalMl: 499, coverageHours: 24, expectedHours: 24 }).score).toBe(3);
    expect(renalScore(1.0, { totalMl: 199, coverageHours: 24, expectedHours: 24 }).score).toBe(4);
    expect(renalScore(1.0, { totalMl: 500, coverageHours: 24, expectedHours: 24 }).score).toBe(0);
  });
  it("肌酐与尿量都缺失才不计分，单缺失仍计分并注明", () => {
    expect(renalScore(null, null).score).toBeNull();
    const sub = renalScore(null, { totalMl: 300, coverageHours: 24, expectedHours: 24 });
    expect(sub.score).toBe(3);
    expect(sub.basis).toContain("肌酐缺失");
  });
});

const NORMAL: SofaInputs = {
  pfRatio: 450, respiratorySupport: false, platelets: 250, bilirubin: 0.6,
  map: 85, norepinephrineDose: 0, epinephrineDose: 0, dopamineDose: 0, dobutamineDose: 0,
  gcs: 15, creatinine: 0.8, urine: { totalMl: 1500, coverageHours: 24, expectedHours: 24 },
};

describe("SOFA 总分与缺失处理", () => {
  it("全正常为 0 分且完整", () => {
    const result = computeSofa(NORMAL);
    expect(result.total).toBe(0);
    expect(result.complete).toBe(true);
  });
  it("多器官衰竭累加", () => {
    const result = computeSofa({
      pfRatio: 90, respiratorySupport: true, platelets: 30, bilirubin: 7,
      map: 60, norepinephrineDose: 0.2, epinephrineDose: 0, dopamineDose: 0, dobutamineDose: 0,
      gcs: 7, creatinine: 4.2, urine: { totalMl: 150, coverageHours: 24, expectedHours: 24 },
    });
    expect(result.subScores.map((s) => s.score)).toEqual([4, 3, 3, 4, 3, 4]);
    expect(result.total).toBe(21);
  });
  it("缺失子项不默认 0：总分为下限并标记不完整", () => {
    const result = computeSofa({ ...NORMAL, bilirubin: null, platelets: 80 });
    expect(result.total).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.missingOrgans).toEqual(["肝"]);
  });
});

describe("qSOFA", () => {
  it("三项全命中为 3 分高风险", () => {
    const result = computeQsofa({ rr: 22, sbp: 100, gcs: 14 });
    expect(result.total).toBe(3);
    expect(result.highRisk).toBe(true);
  });
  it("边界值：呼吸 21、收缩压 101、GCS 15 均不命中", () => {
    const result = computeQsofa({ rr: 21, sbp: 101, gcs: 15 });
    expect(result.total).toBe(0);
    expect(result.highRisk).toBe(false);
  });
  it("缺失项标注且不默认未命中计分完整性", () => {
    const result = computeQsofa({ rr: 26, sbp: null, gcs: 15 });
    expect(result.total).toBe(1);
    expect(result.complete).toBe(false);
    expect(result.items[1].hit).toBeNull();
  });
});
