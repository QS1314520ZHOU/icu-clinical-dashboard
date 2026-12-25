import { describe, expect, it } from "vitest";
import { generateSeed } from "@/lib/seed";
import { getOverview, getPatientDetail } from "@/lib/repository";
import {
  LAB_CATEGORIES, abnormalEvents, buildWorkspace, classifySepsisStatus,
  computeOverviewStats, lactateClearance,
} from "@/lib/workspace-data";

function workspaceFor(patientId: string, mode: "demo" | "real") {
  const detail = getPatientDetail(patientId)!;
  return buildWorkspace({
    mode,
    patient: detail.patient,
    stay: detail.stay,
    series: detail.series,
    interventions: detail.interventions,
    latestHour: detail.snapshot.hour,
  });
}

describe("种子扩展：医疗组/住院号/责任医生", () => {
  it("每位患者都有医疗组、责任医生、唯一住院号", () => {
    const seed = generateSeed();
    const admissionNos = new Set<string>();
    for (const patient of seed.patients) {
      expect(patient.medicalGroup).toBeTruthy();
      expect(patient.bedDoctor).toBeTruthy();
      expect(patient.admissionNo).toBeTruthy();
      admissionNos.add(patient.admissionNo!);
    }
    expect(admissionNos.size).toBe(seed.patients.length);
    const groups = new Set(seed.patients.map((p) => p.medicalGroup));
    expect(groups.size).toBe(3);
  });
});

describe("演示派生数据", () => {
  it("确定性：同一患者两次派生一致", () => {
    expect(JSON.stringify(workspaceFor("p01", "demo")))
      .toBe(JSON.stringify(workspaceFor("p01", "demo")));
  });

  it("检验扩展覆盖全部数值分类且标注 DEMO 派生", () => {
    const workspace = workspaceFor("p01", "demo");
    for (const category of LAB_CATEGORIES) {
      if (category === "培养" || category === "影像") continue;
      expect(
        workspace.labs.some((l) => l.category === category),
        `分类 ${category} 应有指标`,
      ).toBe(true);
    }
    const derived = workspace.labs.filter((l) => l.source.includes("DEMO 派生"));
    expect(derived.length).toBeGreaterThanOrEqual(25);
    for (const lab of workspace.labs) {
      expect(lab.points.length).toBeGreaterThan(0);
      expect(lab.ref).not.toBeNull();
    }
    // 脓毒症恶化患者炎症指标应明显异常（派生与故事线一致）
    const pct = workspace.labs.find((l) => l.code === "pct")!;
    expect(pct.points[pct.points.length - 1].value).toBeGreaterThan(0.5);
  });

  it("监护参数：休克通气患者有 IBP/CVP/EtCO2，稳定患者不补假参数", () => {
    const shock = workspaceFor("p01", "demo");
    expect(shock.monitor.ibp).not.toBeNull();
    expect(shock.monitor.cvp).not.toBeNull();
    expect(shock.monitor.etco2).not.toBeNull();
    const stable = workspaceFor("p02", "demo");
    expect(stable.monitor.ibp).toBeNull();
    expect(stable.monitor.etco2).toBeNull();
    expect(stable.monitor.unavailable.length).toBeGreaterThanOrEqual(2);
  });

  it("出入量、用药、检查、历史入科齐全", () => {
    const workspace = workspaceFor("p01", "demo");
    expect(workspace.fluids.length).toBeGreaterThanOrEqual(10);
    expect(workspace.fluidTotals.intake24).not.toBeNull();
    expect(workspace.fluidTotals.balance24).toBe(
      workspace.fluidTotals.intake24! - workspace.fluidTotals.output24!,
    );
    expect(workspace.medications.some((m) => m.category === "抗感染")).toBe(true);
    expect(workspace.medications.some((m) => m.category === "血管活性药")).toBe(true);
    expect(workspace.exams.some((e) => e.category === "培养")).toBe(true);
    expect(workspace.exams.some((e) => e.category === "影像")).toBe(true);
    // 历史入科改由 detail.stays 真实选择器承载，workspace 不再派生假 priorStays
    expect(workspaceFor("p04", "demo").priorStays).toHaveLength(0);
    expect(workspaceFor("p01", "demo").priorStays).toHaveLength(0);
  });
});

describe("真实模式不回退种子", () => {
  it("只映射适配层已有指标，扩展项明确未接入", () => {
    const workspace = workspaceFor("p01", "real");
    expect(workspace.labs).toHaveLength(5);
    expect(workspace.labs.every((l) => l.source === "适配层观测")).toBe(true);
    expect(workspace.exams).toHaveLength(0);
    expect(workspace.monitor.ibp).toBeNull();
    expect(workspace.monitor.unavailable).toHaveLength(3);
    expect(workspace.fluidTotals.intake24).toBeNull();
    expect(workspace.fluidTotals.urine24).not.toBeNull();
    expect(workspace.unavailable.join("")).toContain("未接入");
    expect(workspace.priorStays).toHaveLength(0);
    // 用药只保留干预记录（抗感染/血管活性），无 DEMO 医嘱
    expect(workspace.medications.every((m) => !m.source.includes("DEMO"))).toBe(true);
  });
});

describe("脓毒症状态分类", () => {
  const base = {
    triggered: false, paired: false, hasEpisode: false,
    sofaComplete: true, missing: [] as string[],
    earlyWarningLevel: "stable" as const,
  };
  it("五类状态齐全", () => {
    expect(classifySepsisStatus({ ...base, triggered: true, paired: true }).status)
      .toBe("triggered");
    expect(classifySepsisStatus(base).status).toBe("not-triggered");
    expect(classifySepsisStatus({ ...base, paired: true }).status).toBe("pending");
    expect(classifySepsisStatus({ ...base, hasEpisode: true }).status).toBe("pending");
    expect(classifySepsisStatus({ ...base, sofaComplete: false }).status)
      .toBe("insufficient");
    expect(classifySepsisStatus({
      ...base, paired: true, sofaComplete: false, missing: ["肝"],
    }).status).toBe("insufficient");
    expect(classifySepsisStatus({
      ...base, paired: true, earlyWarningLevel: "warn",
    }).status).toBe("review");
  });
  it("真实模式只认后端判定", () => {
    expect(classifySepsisStatus({ ...base, backendSepsis: true }).status).toBe("triggered");
    expect(classifySepsisStatus({ ...base, triggered: true, backendSepsis: false }).status)
      .toBe("not-triggered");
    expect(classifySepsisStatus({ ...base, triggered: true, backendSepsis: null }).status)
      .toBe("insufficient");
  });
});

describe("总览统计与异常事件", () => {
  it("床位/使用率/医疗组分布口径", () => {
    const overview = getOverview();
    const stats = computeOverviewStats(
      overview.items.map((item) => ({
        risk: item.snapshot.risk,
        medicalGroup: item.patient.medicalGroup ?? null,
        sepsisTriggered: item.snapshot.sepsis.triggered,
        organScores: item.snapshot.sofa.subScores.map((s) => s.score),
        sofaComplete: item.snapshot.sofa.complete,
        pendingAlertCount: item.pendingAlertCount,
      })),
      overview.totalBeds,
    );
    expect(stats.totalBeds).toBe(14);
    expect(stats.occupied).toBe(12);
    expect(stats.emptyBeds).toBe(2);
    expect(stats.usageRate).toBe(86);
    expect(stats.groupDistribution.reduce((s, g) => s + g.count, 0)).toBe(12);
    expect(stats.groupDistribution).toHaveLength(3);
    expect(stats.sepsisAlerts).toBeGreaterThanOrEqual(1);
    expect(stats.pendingAlerts).toBe(overview.pendingAlerts);
  });

  it("异常事件只记转异常时刻", () => {
    const events = abnormalEvents([{
      label: "MAP", unit: "mmHg", decimals: 0, ref: [65, 105],
      points: [
        { hour: 0, value: 80 }, { hour: 1, value: 60 },
        { hour: 2, value: 58 }, { hour: 3, value: 70 },
        { hour: 4, value: 62 },
      ],
    }]);
    expect(events.map((e) => e.hour)).toEqual([4, 1]);
    expect(events.every((e) => e.direction === "low")).toBe(true);
  });

  it("乳酸清除率缺失不编造", () => {
    expect(lactateClearance([])).toBeNull();
    expect(lactateClearance([{ hour: 0, value: 4 }, { hour: 6, value: 2 }])).toBe(50);
  });

  it("评分历史带器官子分，待处理预警计数可用", () => {
    const detail = getPatientDetail("p01")!;
    expect(detail.scoreHistory.length).toBeGreaterThan(0);
    expect(Object.keys(detail.scoreHistory[0].organs)).toHaveLength(6);
    const overview = getOverview();
    expect(overview.items.every((i) => i.pendingAlertCount >= 0)).toBe(true);
  });
});
