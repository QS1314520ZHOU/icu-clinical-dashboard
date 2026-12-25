import { describe, expect, it } from "vitest";
import { generateSeed } from "@/lib/seed";
import {
  detailFromEngine, getAlerts, getObservations, getOverview,
  getPatientDetail, getScores,
} from "@/lib/repository";
import { ClinicalEngine } from "@/lib/clinical-engine";
import { buildWorkspace } from "@/lib/workspace-data";
import { formatChartTooltip, chartPointStatus } from "@/lib/chart-tooltip";
import { buildPrintReport } from "@/lib/print-report";

const HISTORICAL_PATIENTS = ["p04", "p09", "p12"];

function historicalStayId(patientId: string): string {
  const detail = getPatientDetail(patientId)!;
  const stay = detail.stays.find((s) => s.dischargeTime);
  expect(stay, `${patientId} 应有历史 stay`).toBeTruthy();
  return stay!.id;
}

describe("历史住院种子与隔离", () => {
  it("至少 3 名患者有已出科历史 stay，床位/时段与当前不同", () => {
    const seed = generateSeed();
    const historical = seed.stays.filter((s) => s.dischargeTime);
    expect(historical.length).toBeGreaterThanOrEqual(3);
    for (const stay of historical) {
      const current = seed.stays.find(
        (s) => s.patientId === stay.patientId && !s.dischargeTime,
      )!;
      expect(stay.bed).not.toBe(current.bed);
      expect(new Date(stay.dischargeTime!).getTime())
        .toBeLessThan(new Date(current.admitTime!).getTime());
      const obs = seed.observations.filter((o) => o.stayId === stay.id);
      expect(obs.length).toBeGreaterThan(0);
      expect(obs.every((o) => o.source === "seed")).toBe(true);
      // hour 为该 stay 入科后小时，time 为历史绝对时间且与 hour 对齐
      const admit = new Date(stay.admitTime!).getTime();
      for (const o of obs) {
        expect(new Date(o.time).getTime()).toBe(admit + o.hour * 3600_000);
      }
      expect(seed.interventions.some((i) => i.stayId === stay.id)).toBe(true);
    }
  });

  it("历史 stay 不占当前床位，当前预警不混历史", () => {
    const overview = getOverview();
    expect(overview.occupied).toBe(12);
    expect(overview.items.every((i) => !i.stay.dischargeTime)).toBe(true);
    const historicalIds = new Set(
      generateSeed().stays.filter((s) => s.dischargeTime).map((s) => s.id),
    );
    expect(getAlerts().every((a) => !historicalIds.has(a.stayId))).toBe(true);
    expect(overview.pendingAlerts)
      .toBe(getAlerts().filter((a) => a.status === "pending").length);
  });

  it("切换历史 stay：series/interventions/alerts 不串，截面取末次观测", () => {
    for (const patientId of HISTORICAL_PATIENTS) {
      const stayId = historicalStayId(patientId);
      const current = getPatientDetail(patientId)!;
      const historical = getPatientDetail(patientId, { stayId })!;
      expect(historical.stay.id).toBe(stayId);
      expect(historical.isHistorical).toBe(true);
      expect(current.isHistorical).toBe(false);
      // 截面为历史末次观测小时，不套当前 47h（p09 历史恰为 48h 除外）
      const lastHr = historical.series.hr![historical.series.hr!.length - 1];
      expect(historical.snapshot.hour).toBe(lastHr.hour);
      expect(historical.snapshot.staleMetrics).toEqual([]);
      expect(new Date(historical.snapshot.time).getTime())
        .toBeLessThan(new Date(current.snapshot.time).getTime());
      // 预警/干预全部属于所选 stay，历史预警时间为历史日期
      expect(historical.alerts.every((a) => a.stayId === stayId)).toBe(true);
      expect(current.alerts.every((a) => a.stayId === current.stay.id)).toBe(true);
      expect(historical.interventions.every((i) => i.stayId === stayId)).toBe(true);
      for (const alert of historical.alerts) {
        expect(new Date(alert.time).getTime())
          .toBeLessThan(new Date(historical.stay.dischargeTime!).getTime());
      }
      // series 带采集时间/来源
      expect(lastHr.source).toBe("seed");
      expect(lastHr.time).toBeTruthy();
      expect(historical.historyCapability.supported).toBe(true);
    }
  });

  it("显式传当前 LATEST 小时看历史 stay 时钳制到末次观测，不全过期", () => {
    const stayId = historicalStayId("p04");
    const detail = getPatientDetail("p04", 47, { stayId })!;
    expect(detail.snapshot.hour).toBe(39);
    expect(detail.snapshot.latest.hr).not.toBeNull();
  });

  it("stay 不属于该患者或不存在时拒绝（null），不静默换当前 stay", () => {
    expect(getPatientDetail("p04", { stayId: historicalStayId("p09") })).toBeNull();
    expect(getPatientDetail("p04", { stayId: "不存在" })).toBeNull();
    expect(getObservations("p04", "hr", 0, undefined, "hour", "不存在")).toBeNull();
    expect(getScores("p04", undefined, "不存在")).toBeNull();
  });

  it("observations/scores 按 stay 过滤", () => {
    const stayId = historicalStayId("p12");
    const obs = getObservations("p12", "hr", 0, undefined, "hour", stayId)!;
    expect(obs.length).toBe(36);
    expect(obs.every((o) => o.stayId === stayId)).toBe(true);
    const scores = getScores("p12", undefined, stayId)!;
    expect(scores.stayId).toBe(stayId);
    expect(scores.isHistorical).toBe(true);
    expect(scores.hour).toBe(35);
  });

  it("真实 dataset 无历史时 capability 标记不支持，不伪造", () => {
    const engine = new ClinicalEngine({
      patients: [{
        id: "x1", name: "测试", age: 60, sex: "男", diagnosis: "肺炎",
      }],
      stays: [{
        id: "xs1", patientId: "x1", bed: "ICU-01",
        admitTime: "2026-12-24T08:00:00+08:00", archetype: "real",
      }],
      observations: [{
        stayId: "xs1", code: "hr", hour: 0,
        time: "2026-12-24T08:00:00+08:00", value: 90, unit: "bpm", source: "real",
      }],
      interventions: [], totalBeds: 1, anchorTime: null,
      vasoKnown: false, ventilationKnown: false,
      backendAssessments: [{
        source: "sepsis-java", patientId: "x1", stayId: null,
        sepsis: false, sofa: null, qsofa: 1, level: null,
        ruleVersion: null, assessedAt: null, evidence: [], bundle: null,
      }],
    });
    const detail = detailFromEngine(
      engine, [], "x1", { hour: 0 }, { historySupported: false },
    )!;
    expect(detail.historyCapability.supported).toBe(false);
    expect(detail.historyCapability.reason).toContain("暂不支持历史住院");
    expect(detail.backendAssessment).not.toBeNull();
  });

  it("workspace.priorStays 只来自真实 stays，不再按患者派生假历史", () => {
    const detail = getPatientDetail("p04")!;
    const withStays = buildWorkspace({
      mode: "demo", patient: detail.patient, stay: detail.stay,
      series: detail.series, interventions: detail.interventions,
      latestHour: detail.snapshot.hour, stays: detail.stays,
    });
    expect(withStays.priorStays).toHaveLength(1);
    expect(withStays.priorStays[0].id).toBe(historicalStayId("p04"));
    const withoutStays = buildWorkspace({
      mode: "demo", patient: detail.patient, stay: detail.stay,
      series: detail.series, interventions: detail.interventions,
      latestHour: detail.snapshot.hour,
    });
    expect(withoutStays.priorStays).toHaveLength(0);
  });
});

describe("图表 Tooltip 格式化", () => {
  it("异常点：指标/数值/单位/时间/来源/状态齐全", () => {
    const tip = formatChartTooltip({
      label: "乳酸", unit: "mmol/L", decimals: 1, refRange: [0.5, 2],
      point: { hour: 12, value: 3.6, time: "2026-12-23T20:00:00+08:00", source: "seed" },
    });
    expect(tip.abnormal).toBe(true);
    expect(tip.status).toBe("异常");
    expect(tip.text).toContain("乳酸 3.6 mmol/L");
    expect(tip.text).toContain("采集时间");
    expect(tip.text).toContain("2026");
    expect(tip.text).toContain("种子观测（DEMO）");
  });

  it("正常/参考未知/无时间回退 formatHour/来源未知", () => {
    expect(chartPointStatus(80, [60, 100])).toBe("正常");
    expect(chartPointStatus(80, null)).toBe("参考未知");
    const tip = formatChartTooltip({
      label: "CVP", unit: "mmHg", decimals: 1, refRange: null,
      point: { hour: 5, value: 9.2 },
      formatHour: (h) => `第${h}h`,
    });
    expect(tip.status).toBe("参考未知");
    expect(tip.text).toContain("第5h");
    expect(tip.text).toContain("来源未知");
  });
});

describe("打印报告构建", () => {
  it("演示历史住院：页眉/DEMO/基本信息/趋势/器官/脓毒症/预警齐全", () => {
    const stayId = historicalStayId("p04");
    const detail = getPatientDetail("p04", { stayId })!;
    const report = buildPrintReport({
      mode: "demo", patient: detail.patient, stay: detail.stay,
      snapshot: detail.snapshot, series: detail.series,
      alerts: detail.alerts, sepsisStatusLabel: "已触发",
      generatedAt: new Date("2026-12-25T08:00:00+08:00"),
    });
    expect(report.header).toContain("演示报告");
    expect(report.header).toContain("非正式病历");
    expect(report.basic.some((r) => r.value.includes("历史住院"))).toBe(true);
    expect(report.vitals.length).toBeGreaterThan(0);
    expect(report.labs.find((r) => r.label === "乳酸")!.value).toContain("→");
    expect(report.organs).toHaveLength(6);
    expect(report.sepsis.join("")).toContain("非诊断");
    expect(report.alerts.length).toBe(detail.alerts.length);
    expect(report.footer.join("")).toContain("DEMO");
  });

  it("真实模式页眉标数据来源；缺失显未知不按正常", () => {
    const detail = getPatientDetail("p10")!; // 胆红素缺失演示患者
    const report = buildPrintReport({
      mode: "real", patient: detail.patient, stay: detail.stay,
      snapshot: detail.snapshot, series: detail.series,
      alerts: [], sepsisStatusLabel: "数据不足",
    });
    expect(report.header).toContain("真实接口");
    expect(report.header).toContain("非正式病历");
    const bilirubin = report.labs.find((r) => r.label === "胆红素")!;
    expect(bilirubin.value).toBe("缺失");
    expect(bilirubin.status).toContain("不按正常");
    expect(report.alerts[0].value).toContain("未触发预警");
  });
});
