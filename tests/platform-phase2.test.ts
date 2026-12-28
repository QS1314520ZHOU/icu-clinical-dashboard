import { describe, expect, it } from "vitest";
import { getAlerts, getOverview, getPatientDetail } from "@/lib/repository";
import { buildWorkspace } from "@/lib/workspace-data";
import {
  RISK_TASKS, buildRiskTasks, riskInputFromSnapshot, type RiskInput,
} from "@/lib/risk-view";
import { buildAiSections, type AiWorkspaceInput } from "@/lib/ai-workspace";
import {
  QualityAdapter, QualityUnavailableError, buildDemoQuality, mapQualitySummary,
} from "@/lib/quality-adapter";
import { buildDepartmentStats } from "@/lib/department-stats";
import { buildTimelineEvents, filterTimelineEvents } from "@/lib/timeline-events";
import {
  escalationHint, lifecycleCounts, matchesLifecycle,
} from "@/lib/alert-lifecycle";
import type { Alert } from "@/lib/types";

function riskInputFor(patientId: string): RiskInput {
  const detail = getPatientDetail(patientId)!;
  return riskInputFromSnapshot({
    snapshot: detail.snapshot,
    interventions: detail.interventions,
    snapshotHour: detail.snapshot.hour,
  });
}

describe("风险预测：七任务趋势规则信号（非 ML）", () => {
  it("七任务齐全，等级/窗口/因素/完整性/适用状态齐备且无概率字段", () => {
    const tasks = buildRiskTasks(riskInputFor("p01"));
    expect(tasks.map((t) => t.code)).toEqual(RISK_TASKS.map((t) => t.code));
    for (const task of tasks) {
      expect(task.modelWindow).toBeTruthy();
      expect(task.trendWindow).toBeTruthy();
      expect(task.factors.length).toBeGreaterThan(0);
      expect(task.relatedData.length).toBeGreaterThan(0);
      expect(task.completeness.total).toBeGreaterThan(0);
      expect(task.applicability).toBeTruthy();
      expect(task).not.toHaveProperty("probability");
      expect(task).not.toHaveProperty("score");
    }
  });

  it("脓毒症恶化患者脓毒症/休克任务为警告以上，稳定患者整体稳定", () => {
    const sick = buildRiskTasks(riskInputFor("p01"));
    expect(["high", "warn"]).toContain(
      sick.find((t) => t.code === "sepsis")!.level);
    expect(["high", "warn"]).toContain(
      sick.find((t) => t.code === "shock")!.level);
    const stable = buildRiskTasks(riskInputFor("p02"));
    expect(stable.find((t) => t.code === "overall")!.level).toBe("stable");
  });

  it("关键输入全缺失时数据不足，不显示稳定", () => {
    const input = riskInputFor("p02");
    const empty: RiskInput = {
      ...input,
      latest: {},
      sofaComplete: false,
      organScores: {},
      sepsisTriggered: false,
      infectionPaired: false,
      hasInfectionEpisode: false,
      onVasopressor: null,
      ventilated: null,
    };
    const tasks = buildRiskTasks(empty);
    for (const code of ["shock", "respiratory", "aki", "circulatory", "organ"] as const) {
      const task = tasks.find((t) => t.code === code)!;
      expect(task.level, code).toBe("insufficient");
      expect(task.applicability).toContain("不适用");
    }
  });
});

function aiInputFor(patientId: string, mode: "demo" | "real"): AiWorkspaceInput {
  const detail = getPatientDetail(patientId)!;
  const workspace = buildWorkspace({
    mode,
    patient: detail.patient,
    stay: detail.stay,
    series: detail.series,
    interventions: detail.interventions,
    latestHour: detail.snapshot.hour,
  });
  return {
    mode,
    patientName: detail.patient.name,
    bed: detail.stay.bed,
    age: detail.patient.age,
    sex: detail.patient.sex,
    diagnosis: detail.patient.diagnosis,
    medicalGroup: detail.patient.medicalGroup ?? null,
    snapshotHour: detail.snapshot.hour,
    snapshotTime: detail.snapshot.time,
    formatHour: (h) => `第${Math.round(h)}h`,
    latest: detail.snapshot.latest,
    series: detail.series,
    sofa: detail.snapshot.sofa,
    qsofa: detail.snapshot.qsofa,
    sepsis: detail.snapshot.sepsis,
    infectionPaired: detail.snapshot.infectionPaired,
    suspectedInfectionHour: detail.snapshot.suspectedInfectionHour,
    earlyWarning: detail.snapshot.earlyWarning,
    risk: detail.snapshot.risk,
    riskReasons: detail.snapshot.riskDetail.reasons,
    labs: workspace.labs,
    medications: workspace.medications,
    alerts: detail.alerts.map((a) => ({
      title: a.title, level: a.level, status: a.status,
      time: a.time, evidenceReason: a.evidence.reason,
    })),
    backendAssessment: null,
    unavailable: workspace.unavailable,
  };
}

describe("AI 工作台：规则摘要与 LLM 分开", () => {
  it("八个规则分区齐全且全部标注规则生成待人工审核", () => {
    const sections = buildAiSections(aiInputFor("p01", "demo"));
    expect(sections.map((s) => s.code)).toEqual([
      "summary", "change24h", "vitals", "labs", "sofa", "sepsis", "sbar", "alerts",
    ]);
    for (const section of sections) {
      expect(section.provenance).toBe("规则生成，待人工审核");
      expect(section.lines.length).toBeGreaterThan(0);
    }
    const sbar = sections.find((s) => s.code === "sbar")!;
    expect(sbar.lines.join("")).toContain("不生成医嘱");
  });

  it("真实模式无后端评估时明说不可用，不用本地规则冒充", () => {
    const sections = buildAiSections(aiInputFor("p01", "real"));
    const sepsis = sections.find((s) => s.code === "sepsis")!;
    expect(sepsis.lines.join("")).toContain("正式判定不可用");
    expect(sepsis.missing).toContain("后端脓毒症评估");
  });
});

describe("ICU-05 质控适配层：严格口径 pending 不进分母", () => {
  const fixture = {
    indicators: [
      { code: "ICU-05-1h", denominator: 15, numerator: 10,
        candidate_mode: "shadow", ruleVersion: "bundle-v3" },
    ],
    detail: {
      denominator: 15, numerator: 10, incomplete: 5, candidate_mode: "shadow",
      pending_review: 5, excluded: 30, ruleVersion: "bundle-v3/candidate-1.1.0",
      period: "2026-12",
      patients: [
        { patientId: "x1", bed: "ICU-01", name: "甲", medicalGroup: "一组",
          candidateStatus: "confirmed", bundleSummary: "Bundle 4/5",
          completedItems: 4, totalItems: 5, issue: "液体复苏未完成" },
        { patientId: "x2", bed: "ICU-02", name: "乙", medicalGroup: "二组",
          candidateStatus: "pending_review", bundleSummary: "待复核" },
      ],
      bundleItems: [{ label: "血培养", completed: 18, applicable: 20 }],
      groups: [{ group: "一组", denominator: 10, completed: 7, pending_review: 2 }],
    },
    trend: [{ label: "2026-11", denominator: 18, numerator: 10, rate: 55.6 }],
  };

  it("shadow 严格口径映射：pending 单列不进分母，完成率按严格分母", () => {
    const summary = mapQualitySummary(fixture);
    expect(summary.denominator).toBe(15);
    expect(summary.completed).toBe(10);
    expect(summary.pendingReview).toBe(5);
    expect(summary.excluded).toBe(30);
    expect(summary.rate).toBeCloseTo(66.7);
    expect(summary.rateSuppressed).toBe(false);
    expect(summary.rateNote).toContain("pending_review 不进正式分母");
    expect(summary.ruleVersion).toContain("candidate-1.1.0");
    // 趋势比率口径未知，严格口径下抑制比率只展示计数
    expect(summary.trend[0].rate).toBeNull();
    expect(summary.patients).toHaveLength(2);
  });

  it("规则源未返回字段明说缺失，不推算分母", () => {
    const summary = mapQualitySummary({ indicators: [], detail: {}, trend: [] });
    expect(summary.denominator).toBeNull();
    expect(summary.completed).toBeNull();
    expect(summary.pendingReview).toBeNull();
    expect(summary.missingFields.join("")).toContain("正式分母");
  });

  it("契约：服务端转发三接口并携带令牌，失败明确抛错不回退", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        auth: (init?.headers as Record<string, string>)?.Authorization ?? null,
      });
      const body = String(url).includes("/api/indicators/list")
        ? fixture.indicators
        : String(url).includes("/detail") ? fixture.detail : fixture.trend;
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as typeof fetch;
    const adapter = new QualityAdapter({
      baseUrl: "http://quality.internal:9000/", token: "secret-token", fetchImpl,
      period: "2026-12",
    });
    const summary = await adapter.getIcu05Summary();
    expect(summary.denominator).toBe(15);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "http://quality.internal:9000/api/indicators/ICU-05-1h/detail?period=2026-12&part=denominator&icu_unit=all&limit=1000",
      "http://quality.internal:9000/api/indicators/ICU-05-1h/trend?year=2026&icu_unit=all",
      "http://quality.internal:9000/api/indicators/list?period=2026-12&icu_unit=all",
    ]);
    expect(calls.every((c) => c.auth === "Bearer secret-token")).toBe(true);

    const failing = new QualityAdapter({
      baseUrl: "http://quality.internal:9000",
      fetchImpl: (async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch,
    });
    await expect(failing.getIcu05Summary()).rejects.toBeInstanceOf(QualityUnavailableError);
  });

  it("演示质控标非正式，pending_review 不进演示分母", () => {
    const overview = getOverview();
    const summary = buildDemoQuality(overview.items.map((item) => {
      const detail = getPatientDetail(item.patient.id)!;
      return {
        patientId: item.patient.id, bed: item.stay.bed, name: item.patient.name,
        medicalGroup: item.patient.medicalGroup ?? null,
        diagnosis: item.patient.diagnosis,
        sepsisTriggered: item.snapshot.sepsis.triggered,
        infectionPaired: item.snapshot.infectionPaired,
        hasInfectionEpisode: item.snapshot.suspectedInfectionHour !== null,
        lactate: item.snapshot.latest.lactate ?? null,
        map: item.snapshot.latest.map ?? null,
        interventions: detail.interventions,
        snapshotHour: item.snapshot.hour,
      };
    }));
    expect(summary.source).toBe("demo");
    expect(summary.rateNote).toContain("非正式统计");
    const confirmed = summary.patients.filter((p) => p.candidateStatus === "confirmed").length;
    expect(summary.denominator).toBe(confirmed);
    expect(summary.pendingReview).toBe(
      summary.patients.filter((p) => p.candidateStatus === "pending_review").length);
    expect(summary.denominator! + summary.pendingReview! + summary.excluded!)
      .toBe(summary.patients.length);
    expect(summary.bundleItems.length).toBeGreaterThan(0);
    expect(summary.groups.length).toBeGreaterThan(0);
  });
});

describe("科室分析：演示派生注明口径，真实未接通不回退", () => {
  const overview = getOverview();
  const patients = overview.items.map((item) => ({
    patientId: item.patient.id, bed: item.stay.bed,
    medicalGroup: item.patient.medicalGroup ?? null,
    losDays: item.losDays, risk: item.snapshot.risk,
    sepsisTriggered: item.snapshot.sepsis.triggered,
    tags: item.tags, pendingAlertCount: item.pendingAlertCount,
  }));

  it("演示：床位/住院日/医疗组/操作/预警聚合，流量 DEMO 派生", () => {
    const stats = buildDepartmentStats({
      mode: "demo", totalBeds: overview.totalBeds, patients,
      alerts: getAlerts(), qualityNote: "test",
    });
    expect(stats.occupied).toBe(patients.length);
    expect(overview.totalBeds).toBe(14); // 演示种子总床位已知
    expect(stats.usageRate).toBe(Math.round((patients.length / 14) * 100));
    expect(stats.avgLosDays).not.toBeNull();
    expect(stats.groups.length).toBe(3);
    expect(stats.operations.find((o) => o.label === "CRRT")!.count).toBeGreaterThanOrEqual(1);
    expect(stats.admissionsToday).not.toBeNull();
    expect(stats.flowNote).toContain("DEMO");
  });

  it("真实：流量指标 null 未接通，截面聚合保留", () => {
    const stats = buildDepartmentStats({
      mode: "real", totalBeds: overview.totalBeds, patients,
      alerts: getAlerts(), qualityNote: "test",
    });
    expect(stats.admissionsToday).toBeNull();
    expect(stats.transfersIn).toBeNull();
    expect(stats.dischargesToday).toBeNull();
    expect(stats.flowNote).toContain("未接通");
    expect(stats.occupied).toBe(patients.length);
  });
});

describe("时间轴：统一事件保留原始时间与来源", () => {
  it("入科/感染/用药/预警/评分事件齐全，可按分类与范围筛选", () => {
    const detail = getPatientDetail("p01")!;
    const workspace = buildWorkspace({
      mode: "demo", patient: detail.patient, stay: detail.stay,
      series: detail.series, interventions: detail.interventions,
      latestHour: detail.snapshot.hour,
    });
    const snapshotMs = new Date(detail.snapshot.time).getTime();
    const events = buildTimelineEvents({
      mode: "demo",
      admitTime: detail.stay.admitTime,
      bed: detail.stay.bed,
      diagnosis: detail.patient.diagnosis,
      snapshotHour: detail.snapshot.hour,
      snapshotTime: detail.snapshot.time,
      hourToTime: (hour) => new Date(
        snapshotMs - (detail.snapshot.hour - hour) * 3600_000).toISOString(),
      series: detail.series,
      interventions: detail.interventions,
      medications: workspace.medications,
      exams: workspace.exams,
      alerts: detail.alerts,
      scoreHistory: detail.scoreHistory,
    });
    const categories = new Set(events.map((e) => e.category));
    expect(categories.has("admission")).toBe(true);
    expect(categories.has("infection")).toBe(true);
    expect(categories.has("medication")).toBe(true);
    expect(categories.has("ventilation")).toBe(true);
    expect(categories.has("monitor")).toBe(true);
    expect(events.every((e) => e.source.length > 0)).toBe(true);
    expect(events.every((e) => e.hour <= detail.snapshot.hour)).toBe(true);
    const sorted = [...events].sort((a, b) => a.hour - b.hour);
    expect(events.map((e) => e.hour)).toEqual(sorted.map((e) => e.hour));

    const alertsOnly = filterTimelineEvents(events, { categories: ["alert"] });
    expect(alertsOnly.every((e) => e.category === "alert")).toBe(true);
    const ranged = filterTimelineEvents(events, { fromHour: 10, toHour: 20 });
    expect(ranged.every((e) => e.hour >= 10 && e.hour <= 20)).toBe(true);
  });
});

describe("预警生命周期映射与待升级派生", () => {
  const base = getAlerts()[0];
  const make = (patch: Partial<Alert>): Alert => ({ ...base, ...patch });
  const now = new Date("2026-12-25T08:00:00+08:00");

  it("四种持久化状态映射到视图筛选，已签收与处理中同源", () => {
    expect(matchesLifecycle(make({ status: "pending" }), "awaiting-sign", now)).toBe(true);
    expect(matchesLifecycle(make({ status: "acknowledged" }), "signed", now)).toBe(true);
    expect(matchesLifecycle(make({ status: "acknowledged" }), "in-progress", now)).toBe(true);
    expect(matchesLifecycle(make({ status: "resolved" }), "resolved", now)).toBe(true);
    expect(matchesLifecycle(make({ status: "ignored" }), "closed", now)).toBe(true);
    expect(matchesLifecycle(make({ status: "resolved" }), "awaiting-sign", now)).toBe(false);
  });

  it("待升级仅派生提示：high 超 1h 未签收提示，已签收不提示", () => {
    const old = make({
      status: "pending", level: "high",
      time: "2026-12-25T05:00:00+08:00",
    });
    expect(escalationHint(old, now).hinted).toBe(true);
    expect(escalationHint(old, now).reason).toContain("派生提示");
    expect(escalationHint({ ...old, status: "acknowledged" }, now).hinted).toBe(false);
    const fresh = make({
      status: "pending", level: "high",
      time: "2026-12-25T07:30:00+08:00",
    });
    expect(escalationHint(fresh, now).hinted).toBe(false);
    const noTime = make({ status: "pending", level: "high", time: "" });
    expect(escalationHint(noTime, now).hinted).toBe(false);
  });

  it("计数与筛选一致", () => {
    const alerts = [
      make({ id: "a1", status: "pending", level: "high", time: "2026-12-25T05:00:00+08:00" }),
      make({ id: "a2", status: "acknowledged" }),
      make({ id: "a3", status: "resolved" }),
      make({ id: "a4", status: "ignored" }),
    ];
    const counts = lifecycleCounts(alerts, now);
    expect(counts.all).toBe(4);
    expect(counts["awaiting-sign"]).toBe(1);
    expect(counts.signed).toBe(1);
    expect(counts["in-progress"]).toBe(1);
    expect(counts["escalation-hint"]).toBe(1);
    expect(counts.resolved).toBe(1);
    expect(counts.closed).toBe(1);
  });
});
