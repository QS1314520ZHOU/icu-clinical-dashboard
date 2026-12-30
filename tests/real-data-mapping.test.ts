import { describe, expect, it, vi } from "vitest";
import { HttpClinicalAdapter } from "@/lib/adapters";
import {
  convertUnit, mapClinicalDataset, mapPatientCardDashboard,
  mapSepsisJavaDataset,
} from "@/lib/adapters/mapping";
import { buildDataQualityReport } from "@/lib/data-quality";
import { buildIntegrationStatus } from "@/lib/integration-status";
import {
  mapQualitySummary, QualityAdapter, QualityUnavailableError,
} from "@/lib/quality-adapter";
import { emptyDataQuality, type Observation } from "@/lib/types";

/**
 * 真实数据映射/数据质量/联调状态/quality 新透传契约测试。
 * 全部为脱敏 fixture，非真实联调、非真实患者数据。
 */

const JAVA_PATIENTS = [{
  id: "jp1", encounterId: "je1", label: "样例", bed: "ICU-03",
  admittedAt: "2026-01-01T00:00:00Z",
}];

function javaObs(items: Record<string, unknown>[]) {
  return new Map([["jp1", { code: "OK", data: { items } }]]);
}

describe("单位换算与溯源保留", () => {
  it("肌酐 μmol/L、胆红素 μmol/L、乳酸 mg/dL、体温 °F、FiO2 分数换算", () => {
    const q = emptyDataQuality();
    expect(convertUnit("creatinine", 88.4, "μmol/L", q)).toBeCloseTo(1);
    expect(convertUnit("bilirubin", 17.1, "umol/L", q)).toBeCloseTo(1);
    expect(convertUnit("lactate", 18.02, "mg/dL", q)).toBeCloseTo(2);
    expect(convertUnit("temp", 98.6, "°F", q)).toBeCloseTo(37);
    expect(convertUnit("temp", 37, "°C", q)).toBe(37);
    expect(convertUnit("fio2", 0.5, "fraction", q)).toBe(50);
    expect(convertUnit("gcs", 15, "score", q)).toBe(15);
    expect(convertUnit("platelets", 200, "10^9/L", q)).toBe(200);
    expect(convertUnit("map", 9, "kPa", q)).toBeCloseTo(67.5, 1);
    expect(convertUnit("hr", 80, "furlong", q)).toBeNull(); // 未知单位不猜
  });

  it("原始值/单位/时间原文与来源标识保留，标准化值并存", () => {
    const ds = mapSepsisJavaDataset(JAVA_PATIENTS, javaObs([{
      parameterCode: "CREA", value: 176.8, unit: "μmol/L",
      eventTime: "2026-01-01T02:00:00+08:00",
      ingestTime: "2026-01-01T10:00:00+08:00",
      sourceSystem: "LIS", sourceRecordId: "rec-1",
      sourceParameterCode: "CREA", qualityStatus: "valid",
    }]));
    const obs = ds.observations[0];
    expect(obs.value).toBeCloseTo(2);
    expect(obs.unit).toBe("mg/dL");
    expect(obs.rawValue).toBe(176.8);
    expect(obs.rawUnit).toBe("μmol/L");
    expect(obs.rawTime).toBe("2026-01-01T02:00:00+08:00");
    expect(obs.time).toBe("2025-12-31T18:00:00.000Z");
    expect(obs.sourceSystem).toBe("LIS");
    expect(obs.sourceRecordId).toBe("rec-1");
    expect(obs.sourceParameterCode).toBe("CREA");
    expect(obs.delayMinutes).toBe(480);
    expect(ds.dataQuality?.delayedObservations).toBe(1); // >360min 计数
  });

  it("encounterLinkStatus=unconfirmed 按待确认处理，不参与评分口径", () => {
    const ds = mapSepsisJavaDataset(JAVA_PATIENTS, javaObs([{
      parameterCode: "HR", value: 90, unit: "bpm",
      eventTime: "2026-01-01T02:00:00Z", qualityStatus: "valid",
      encounterLinkStatus: "unconfirmed",
    }]));
    expect(ds.observations[0].quality).toBe("suspect");
    expect(ds.dataQuality?.suspectQuality).toBe(1);
  });
});

describe("患者关联、时间边界、重复", () => {
  it("观测/干预关联失败分别计数剔除，不串患者", () => {
    const ds = mapClinicalDataset({
      patients: [{ externalPatientId: "p1", name: "样例", age: 60, sex: "男" }],
      stays: [{
        externalStayId: "s1", externalPatientId: "p1", bed: "ICU-01",
        admitTime: "2026-01-01T00:00:00Z",
      }],
      observations: [
        { externalStayId: "s1", code: "hr", time: "2026-01-01T01:00:00Z", value: 80, unit: "bpm" },
        { externalStayId: "ghost", code: "hr", time: "2026-01-01T01:00:00Z", value: 200, unit: "bpm" },
      ],
      interventions: [
        { externalStayId: "ghost", type: "antibiotic", startTime: "2026-01-01T01:00:00Z" },
      ],
    });
    expect(ds.observations).toHaveLength(1);
    expect(ds.observations[0].value).toBe(80);
    expect(ds.interventions).toHaveLength(0);
    expect(ds.dataQuality?.linkageFailures).toBe(2);
  });

  it("时间边界：asOf+5min 内保留，超出按未来时间剔除计数", () => {
    const asOf = new Date("2026-01-01T02:00:00Z");
    const ds = mapSepsisJavaDataset(JAVA_PATIENTS, javaObs([
      { parameterCode: "HR", value: 80, unit: "bpm", eventTime: "2026-01-01T02:05:00Z", qualityStatus: "valid" },
      { parameterCode: "MAP", value: 70, unit: "mmHg", eventTime: "2026-01-01T02:05:01Z", qualityStatus: "valid" },
    ]), { asOf });
    expect(ds.observations.map((o) => o.code)).toEqual(["hr"]);
    expect(ds.dataQuality?.droppedFutureTime).toBe(1);
  });

  it("冲突重复计数警告取最后一条；同值重复只计重复", () => {
    const ds = mapSepsisJavaDataset(JAVA_PATIENTS, javaObs([
      { parameterCode: "HR", value: 80, unit: "bpm", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
      { parameterCode: "HR", value: 130, unit: "bpm", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
      { parameterCode: "MAP", value: 70, unit: "mmHg", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
      { parameterCode: "MAP", value: 70, unit: "mmHg", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
    ]));
    expect(ds.observations).toHaveLength(2);
    expect(ds.observations.find((o) => o.code === "hr")?.value).toBe(130);
    expect(ds.dataQuality?.duplicateObservations).toBe(2);
    expect(ds.dataQuality?.conflictingDuplicates).toBe(1);
    expect(ds.dataQuality?.warnings.some((w) => w.includes("冲突"))).toBe(true);
  });

  it("服务不可用：真实适配器 401 明确鉴权错误，不回退演示", async () => {
    const fetch401 = vi.fn(async () => ({
      ok: false, status: 401, json: async () => ({}),
    }));
    const adapter = new HttpClinicalAdapter(
      "http://backend.invalid", "bad-token", null,
      fetch401 as unknown as typeof fetch,
    );
    await expect(adapter.getDataQualityReport()).rejects.toThrow(/鉴权失败/);
  });
});

describe("patient_card 字段映射", () => {
  it("medicalGroup 已映射；出入量字段未接入不编造时序", () => {
    const ds = mapPatientCardDashboard([{
      id: "c1", patientId: "cs1", name: "样例", hisBed: "ICU-01",
      medicalGroup: "一组", icuAdmissionTime: "2026-01-01T00:00:00Z",
      ioInMl: 2000, ioOutMl: 1500, urineMl: 1200, ioBalanceMl: 500,
    }]);
    expect(ds.patients[0].medicalGroup).toBe("一组");
    // io* 为 24h 汇总字段，dashboard 尚未接入出入量时序，禁止拆造观测
    expect(ds.observations).toHaveLength(0);
  });
});

describe("数据质量检查机制", () => {
  const patient = {
    id: "p1", name: "样例", age: null, sex: "未知" as const, diagnosis: "",
  };
  const stay = {
    id: "s1", patientId: "p1", bed: "ICU-01",
    admitTime: null, archetype: "real",
  };
  const obs = (code: Observation["code"], value: number, time: string): Observation => ({
    stayId: "s1", code, hour: 0, time, value, unit: "x", source: "real",
  });

  it("完整性/覆盖/时效/异常/重复/关联逐项检出，真实模式 degraded", () => {
    const report = buildDataQualityReport({
      mode: "real",
      patients: [patient], stays: [stay],
      observations: [
        obs("hr", 150, "2026-01-01T00:00:00Z"), // 异常且陈旧
        obs("hr", 150, "2026-01-01T00:00:00Z"), // 重复
        { ...obs("map", 70, "2026-01-01T09:00:00Z"), stayId: "ghost" }, // 关联失败
      ],
      mapping: emptyDataQuality(),
      asOf: new Date("2026-01-01T10:00:00Z"),
    });
    expect(report.state).toBe("degraded");
    const byKey = Object.fromEntries(report.checks.map((c) => [c.key, c]));
    expect(byKey["field-completeness"].count).toBeGreaterThan(0);
    expect(byKey["metric-coverage"].count).toBeGreaterThan(0);
    expect(byKey.freshness.count).toBe(1);
    expect(byKey.anomaly.count).toBe(1);
    expect(byKey.duplicates.count).toBe(1);
    expect(byKey.linkage.status).toBe("fail");
    expect(report.issues.length).toBeGreaterThan(0);
  });

  it("真实模式无患者明确 no_data 不造数；演示标 DEMO", () => {
    const empty = buildDataQualityReport({
      mode: "real", patients: [], stays: [], observations: [],
      mapping: emptyDataQuality(),
    });
    expect(empty.state).toBe("no_data");
    expect(empty.label).toContain("不造数");
    const demo = buildDataQualityReport({
      mode: "demo", patients: [], stays: [], observations: [],
    });
    expect(demo.state).toBe("demo");
    expect(demo.label).toContain("DEMO");
  });
});

describe("联调状态注册表", () => {
  it("演示全标 DEMO；真实未配置服务不可用、未实现单列", () => {
    const demo = buildIntegrationStatus({
      mode: "demo", clinicalConfigured: false, qualityConfigured: false,
    });
    expect(demo.every((i) => i.state === "demo")).toBe(true);
    const real = buildIntegrationStatus({
      mode: "real", clinicalConfigured: false, qualityConfigured: false,
    });
    const byKey = Object.fromEntries(real.map((i) => [i.key, i.state]));
    expect(byKey["patient-list"]).toBe("service_unavailable");
    expect(byKey["quality-stats"]).toBe("service_unavailable");
    expect(byKey["orders-execution"]).toBe("not_implemented");
    expect(byKey["nursing-records"]).toBe("not_implemented");
    expect(real.some((i) => i.state === "connected")).toBe(false);
  });

  it("已配置未探活只标代码完成未联通；探活成功才标已连接/部分缺失", () => {
    const configured = buildIntegrationStatus({
      mode: "real", clinicalConfigured: true, qualityConfigured: true,
    });
    expect(configured.find((i) => i.key === "vitals")?.state)
      .toBe("code_complete_not_connected");
    const probed = buildIntegrationStatus({
      mode: "real", clinicalConfigured: true, qualityConfigured: true,
      clinicalProbe: "ok", qualityProbe: "ok",
    });
    expect(probed.find((i) => i.key === "vitals")?.state).toBe("connected");
    expect(probed.find((i) => i.key === "labs-trend")?.state).toBe("data_missing");
    expect(probed.find((i) => i.key === "orders-execution")?.state)
      .toBe("not_implemented");
  });
});

describe("quality 新透传契约（fixture，非联调）", () => {
  const passthrough = (over: Record<string, unknown>) => mapQualitySummary({
    indicators: [{ code: "ICU-05-1h", ...over }],
    detail: { period: "2026-01", patients: [] },
    trend: [],
  });
  const complete = {
    strictDenominator: 10, formalCompleted: 7, formalIncomplete: 2,
    unknownCompletion: 1,
    pendingReview: 4, notEvaluable: 2, dataMissing: 1,
    rawDenominator: 17, denominatorComplete: true,
    ruleVersion: "candidate-1.1.0+bundle-v3",
  };

  it("分项齐全展示严格完成率，pending 单列不进分母", () => {
    const s = passthrough(complete);
    expect(s.denominator).toBe(10);
    expect(s.completed).toBe(7);
    expect(s.incomplete).toBe(2);
    expect(s.unknownCompletion).toBe(1);
    expect(s.pendingReview).toBe(4);
    expect(s.notEvaluable).toBe(2);
    expect(s.missingData).toBe(1);
    expect(s.rawDenominator).toBe(17);
    expect(s.denominatorComplete).toBe(true);
    expect(s.rate).toBe(70);
    expect(s.rateSuppressed).toBe(false);
    expect(s.ruleVersion).toBe("candidate-1.1.0+bundle-v3");
  });

  it("分母 0 不可评估，不显示 0%/100%", () => {
    const s = passthrough({
      ...complete, strictDenominator: 0, formalCompleted: 0,
      formalIncomplete: 0, unknownCompletion: 0, rawDenominator: 7,
    });
    expect(s.denominator).toBe(0);
    expect(s.rate).toBeNull();
    expect(s.rateSuppressed).toBe(false);
    expect(s.rateNote).toContain("不可评估");
    expect(s.pendingReview).toBe(4);
  });

  it("分项不全（denominatorComplete=false）抑制，pending 仍单列", () => {
    const s = passthrough({ ...complete, denominatorComplete: false });
    expect(s.rate).toBeNull();
    expect(s.rateSuppressed).toBe(true);
    expect(s.denominator).toBeNull();
    expect(s.pendingReview).toBe(4);
    expect(s.missingFields.some((f) => f.includes("分项不全"))).toBe(true);
  });

  it("denominatorComplete=true 但缺字段/计数不一致同样抑制", () => {
    const absent = passthrough({ ...complete, dataMissing: undefined });
    expect(absent.rateSuppressed).toBe(true);
    const inconsistent = passthrough({ ...complete, formalIncomplete: 5 });
    expect(inconsistent.rate).toBeNull();
    expect(inconsistent.rateSuppressed).toBe(true);
    expect(inconsistent.missingFields.some((f) =>
      f.includes("正式完成＋正式未完成＋完成状态未知不等于正式分母"))).toBe(true);
    // 未知完成数未返回属分项不全，抑制完成率（不按 0 冒充）
    const noUnknown = passthrough({ ...complete, unknownCompletion: undefined });
    expect(noUnknown.rate).toBeNull();
    expect(noUnknown.rateSuppressed).toBe(true);
  });

  it("quality 服务不可用明确抛错，不回退演示", async () => {
    const failing = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const adapter = new QualityAdapter({
      baseUrl: "http://quality.invalid",
      fetchImpl: failing as unknown as typeof fetch,
      period: "2026-01",
    });
    await expect(adapter.getIcu05Summary())
      .rejects.toBeInstanceOf(QualityUnavailableError);
    await expect(adapter.getIcu05Summary()).rejects.toThrow(/不回退演示/);
  });
});
