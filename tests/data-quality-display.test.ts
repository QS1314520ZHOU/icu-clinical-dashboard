import { describe, expect, it } from "vitest";
import {
  buildDataQualityReport, dataQualityStateText,
} from "@/lib/data-quality";
import { emptyDataQuality, type IcuStay, type Observation, type Patient } from "@/lib/types";

/**
 * 数据质量状态展示文案：四状态区分，issues 为空不一律「无异常」，
 * no_data=无法检查（缺失≠正常），degraded 逐项列问题。
 */
const AS_OF = new Date("2026-01-02T08:00:00+08:00");
const patient: Patient = {
  id: "p1", name: "样例", age: 60, sex: "男", diagnosis: "肺炎",
};
const stay: IcuStay = {
  id: "s1", patientId: "p1", bed: "ICU-01",
  admitTime: "2026-01-01T08:00:00+08:00", archetype: "fixture",
};
const coreObs: Observation[] = (
  [["hr", 80, "bpm"], ["map", 80, "mmHg"], ["rr", 16, "/min"],
    ["spo2", 98, "%"], ["temp", 36.8, "℃"]] as const
).map(([code, value, unit]) => ({
  stayId: "s1", code, hour: 24, time: AS_OF.toISOString(),
  value, unit, source: "fixture" as const,
}));

describe("dataQualityStateText 四状态", () => {
  it("ok：检查通过且注明不等于临床正常", () => {
    const report = buildDataQualityReport({
      mode: "real", patients: [patient], stays: [stay],
      observations: coreObs, asOf: AS_OF, mapping: emptyDataQuality(),
    });
    expect(report.state).toBe("ok");
    expect(report.issues).toEqual([]);
    const text = dataQualityStateText(report);
    expect(text).toContain("检查通过");
    expect(text).toContain("不等于临床正常");
    expect(text).not.toContain("无异常");
  });

  it("degraded：存在数据质量问题并逐项列出", () => {
    const report = buildDataQualityReport({
      mode: "real",
      patients: [{ ...patient, age: null, diagnosis: null }],
      stays: [stay], observations: [], asOf: AS_OF,
    });
    expect(report.state).toBe("degraded");
    expect(report.issues.length).toBeGreaterThan(0);
    const text = dataQualityStateText(report);
    expect(text).toContain("存在数据质量问题");
    for (const issue of report.issues.slice(0, 3)) {
      expect(text).toContain(issue);
    }
    expect(text).not.toContain("无异常");
  });

  it("degraded 但 issues 为空（不一致输入）也不显示无异常", () => {
    const text = dataQualityStateText({ state: "degraded", issues: [] });
    expect(text).toContain("存在数据质量问题");
    expect(text).not.toContain("无异常");
  });

  it("no_data：无在科患者无法检查，不得显示无异常/检查通过", () => {
    const report = buildDataQualityReport({
      mode: "real", patients: [], stays: [], observations: [], asOf: AS_OF,
    });
    expect(report.state).toBe("no_data");
    expect(report.issues).toEqual([]);
    const text = dataQualityStateText(report);
    expect(text).toContain("无在科患者");
    expect(text).toContain("无法检查");
    expect(text).not.toContain("无异常");
    expect(text).not.toContain("检查通过");
  });

  it("demo：演示数据自检，有问题时列出、无问题时不称临床正常", () => {
    const clean = buildDataQualityReport({
      mode: "demo", patients: [patient], stays: [stay],
      observations: coreObs, asOf: AS_OF,
    });
    expect(clean.state).toBe("demo");
    expect(dataQualityStateText(clean)).toContain("演示数据自检");
    expect(dataQualityStateText(clean)).not.toContain("无异常");

    const dirty = buildDataQualityReport({
      mode: "demo", patients: [patient], stays: [stay],
      observations: [], asOf: AS_OF,
    });
    expect(dirty.state).toBe("demo");
    expect(dirty.issues.length).toBeGreaterThan(0);
    const text = dataQualityStateText(dirty);
    expect(text).toContain("演示数据自检");
    expect(text).toContain("存在数据质量问题");
    expect(text).toContain(dirty.issues[0]);
  });

  it("问题超过 3 项时列前 3 项并注明总项数，不静默截断", () => {
    const issues = ["问题一", "问题二", "问题三", "问题四", "问题五"];
    const text = dataQualityStateText({ state: "degraded", issues });
    expect(text).toContain("问题一");
    expect(text).toContain("问题三");
    expect(text).toContain("等 5 项");
  });
});
