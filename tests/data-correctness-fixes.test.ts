import React, { createElement } from "react";
(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import {
  mapClinicalDataset, mapPatientCardDashboard, mapSepsisJavaDataset,
} from "@/lib/adapters/mapping";
import { computeOverviewStats } from "@/lib/workspace-data";
import { buildDepartmentStats } from "@/lib/department-stats";
import {
  assessmentLevelText, dateTimeText, displaySource, humanizeClinicalText,
  localDateTimeInputValue, ruleVersionText,
} from "@/lib/display-text";
import { resolveEmbedMode } from "@/lib/embed-mode";
import { interventionLabel } from "@/lib/types";
import DepartmentBoard from "@/components/DepartmentBoard";
import QualityBoard from "@/components/QualityBoard";
import AlertsBoard from "@/components/AlertsBoard";
import type { QualitySummary } from "@/lib/quality-adapter";
import type { Alert } from "@/lib/types";

const src = (path: string) => readFileSync(path, "utf8");

describe("1 总床位编造：上游未给显未知", () => {
  it("临床数据集未给 totalBeds 为 null，不以在院人数充当；给了保留", () => {
    const base = {
      patients: [{ externalPatientId: "e1", name: "样例" }],
      stays: [{
        externalPatientId: "e1", externalStayId: "s1",
        admitTime: "2026-01-01T00:00:00+08:00",
      }],
      observations: [], interventions: [],
    };
    expect(mapClinicalDataset(base).totalBeds).toBeNull();
    expect(mapClinicalDataset({ ...base, totalBeds: 20 }).totalBeds).toBe(20);
    expect(mapClinicalDataset({ ...base, totalBeds: 0 }).totalBeds).toBeNull();
  });

  it("patient_card / Java 列表未给总床位为 null", () => {
    const card = mapPatientCardDashboard([{
      id: "1", patientId: "p1", name: "样例",
      icuAdmissionTime: "2026-01-01T00:00:00+08:00",
    }]);
    expect(card.totalBeds).toBeNull();
    const java = mapSepsisJavaDataset(
      [{ id: "1", encounterId: "s1", admittedAt: "2026-01-01T00:00:00+08:00" }],
      new Map(),
    );
    expect(java.totalBeds).toBeNull();
  });

  it("总览/科室统计：总床位未知时空床与使用率未知", () => {
    const item = {
      risk: "stable" as const, medicalGroup: null, sepsisTriggered: false,
      organScores: [0], sofaComplete: true, pendingAlertCount: 0,
    };
    const stats = computeOverviewStats([item, item], null);
    expect(stats.totalBeds).toBeNull();
    expect(stats.emptyBeds).toBeNull();
    expect(stats.usageRate).toBeNull();
    expect(stats.occupied).toBe(2);
    const dept = buildDepartmentStats({
      mode: "real", totalBeds: null, patients: [], alerts: [],
      qualityNote: "x",
    });
    expect(dept.emptyBeds).toBeNull();
    expect(dept.usageRate).toBeNull();
  });
});

describe("2 100 条截断不误判", () => {
  const item = {
    risk: "high" as const, medicalGroup: "一组", sepsisTriggered: true,
    organScores: [3], sofaComplete: true, pendingAlertCount: 1,
  };

  it("总览统计用 total：在院/空床/使用率按全量，截断明示标记", () => {
    const stats = computeOverviewStats([item], 200, 150);
    expect(stats.occupied).toBe(150);
    expect(stats.emptyBeds).toBe(50);
    expect(stats.usageRate).toBe(75);
    expect(stats.truncated).toBe(true);
    expect(stats.loadedCount).toBe(1);
    expect(computeOverviewStats([item], 200, 1).truncated).toBe(false);
  });

  it("选中患者深链不在前 100 按 id 直查，仅直查 404 报不存在", () => {
    const code = src("components/AuthorizedPages.tsx");
    expect(code).toContain("不在前 100 条可能是列表截断");
    expect(code).toContain("error.status === 404");
    expect(code).toContain("overview.total ?? null");
    expect(code).toContain("本页仅加载前");
  });

  it("预警初载截断明示（initialTotal）", () => {
    const alert: Alert = {
      id: "a1", stayId: "s1", patientId: "p1", bed: "1床",
      patientName: "样例", type: "sepsis", level: "high",
      title: "脓毒症预警", hour: 1, time: "2026-01-01T01:00:00+08:00",
      status: "pending", handledBy: null, handledAt: null,
      evidence: {
        reason: "依据", baselineSofa: 0, currentSofa: 3, sofaDelta: 3,
        suspectedInfectionHour: 0, lactate: 3, map: 60, urine: null,
        qsofa: 2, window: "评估窗", missing: [],
      },
    } as Alert;
    const html = renderToString(createElement(AlertsBoard, {
      initial: [alert], initialTotal: 250,
      initialPatientId: null, initialAlertId: null, mode: "real",
      asOfTime: "2026-01-01T02:00:00+08:00",
    }));
    expect(html).toContain("共 250 条，本页仅加载前 1 条");
    expect(html).toContain("预警列表已截断");
  });
});

describe("3/4 总览刷新与 embed", () => {
  it("总览刷新按钮触发授权数据重拉（retry 代次），非仅路由刷新", () => {
    expect(src("components/AuthorizedPages.tsx"))
      .toContain("onRefresh={() => state.retry()}");
    expect(src("components/OverviewBoard.tsx"))
      .toContain("onRefresh ? onRefresh() : router.refresh()");
  });

  it("embed 随 URL 生效、站内跳转保持、embed=0 退出", () => {
    expect(resolveEmbedMode("?embed=1", null)).toBe(true);
    expect(resolveEmbedMode("?embed=0", "1")).toBe(false);
    expect(resolveEmbedMode("?patient=p1", "1")).toBe(true);
    expect(resolveEmbedMode("", null)).toBe(false);
    const code = src("components/EmbedChrome.tsx");
    expect(code).toContain("useSearchParams");
    expect(code).toContain("popstate");
    expect(src("app/globals.css")).toContain("body.embed-mode .host-access-banner");
    expect(src("components/HostBridge.tsx")).toContain("host-access-banner");
  });
});

describe("5 科室质控趋势演示标注按 mode", () => {
  const trend = [{
    label: "2026-12", rate: 50, denominator: 10, completed: 5,
  }];
  const renderDept = (mode: "demo" | "real") => renderToString(
    createElement(DepartmentBoard, {
      stats: buildDepartmentStats({
        mode, totalBeds: null, patients: [], alerts: [],
        qualityNote: "正式统计按严格口径（pending_review 不进分母）",
      }),
      qualityTrend: trend,
      qualityTrendLabel: mode === "demo" ? "演示" : "规则源",
    }));

  it("真实不标演示、总床位/空床未知、qualityNote 人话", () => {
    const html = renderDept("real");
    expect(html).toContain("50%");
    expect(html).not.toContain("50%（演示）");
    expect(html).not.toContain("pending_review");
    expect(html).toContain("待人工审核不进分母");
    expect(html).toContain("未知");
    expect(html).not.toContain("null");
  });

  it("演示仍标演示", () => {
    expect(renderDept("demo")).toContain("50%（演示）");
  });
});

describe("6 字段名直出清理", () => {
  it("人话化映射与剥除", () => {
    expect(humanizeClinicalText(
      "无法证实分母已排除 pending_review")).toBe("无法证实分母已排除待人工审核");
    expect(humanizeClinicalText(
      "dept_code 为占位串，data_available=false 仍带数值"))
      .not.toMatch(/dept_code|data_available/);
    expect(humanizeClinicalText(
      "真实模式未配置 QUALITY_API_BASE_URL，正式统计未接通"))
      .not.toContain("QUALITY_API_BASE_URL");
    expect(humanizeClinicalText("缺 strictDenominator/formalCompleted"))
      .not.toMatch(/strictDenominator|formalCompleted/);
    expect(humanizeClinicalText("规则源未返回 formal_* 严格分项"))
      .toContain("正式口径分项");
  });

  it("规则版本串不直出、等级英文映射、顶栏时间格式化", () => {
    expect(ruleVersionText("ICU05-v3-local-20261225")).toBe("规则版本已记录");
    expect(ruleVersionText("v3.1")).toBe("规则版本 v3.1");
    expect(ruleVersionText(null)).toBe("规则版本未返回");
    expect(assessmentLevelText("high")).toBe("高风险");
    expect(assessmentLevelText("weird_code")).toBe("");
    expect(dateTimeText("2026-01-01T00:00:00.000Z")).not.toContain("T");
    expect(dateTimeText("bad")).toBe("时间未知");
    expect(src("components/RealtimeStatus.tsx")).toContain("dateTimeText(");
  });

  it("质控页 issues/dataQualityIssues 人话、版本串隐藏", () => {
    const summary: QualitySummary = {
      source: "quality-dashboard",
      ruleVersion: "ICU05-v3-local-k1-20261225",
      periodLabel: "2026-12",
      denominator: 10, completed: 5, incomplete: 5, pendingReview: 2,
      notEvaluable: 0, missingData: 0, unknownCompletion: null,
      sourceDenominator: 12, sourceCompleted: 5, candidateMode: "active",
      rawDenominator: 12, denominatorComplete: true,
      denominatorBasis: "严格口径", excluded: 0, rate: 50,
      rateSuppressed: false, rateNote: "", rateStatus: "ok",
      dataQualityIssues: ["dept_code 为占位串，pending_review 未排除"],
      patients: [], bundleItems: [], trend: [], groups: [],
      issues: ["1床 样例：pending_review 待确认，未配置 QUALITY_API_BASE_URL"],
      missingFields: [],
    };
    const html = renderToString(createElement(QualityBoard, {
      mode: "real", summary, unavailableReason: null,
    }));
    expect(html).not.toContain("pending_review");
    expect(html).not.toContain("dept_code");
    expect(html).not.toContain("QUALITY_API_BASE_URL");
    expect(html).not.toContain("ICU05-v3-local");
    expect(html).toContain("待人工审核");
    expect(html).toContain("规则版本已记录");
  });

  it("干预 label 英文 type 映射中文", () => {
    expect(interventionLabel({ type: "norepinephrine", label: "norepinephrine" }))
      .toBe("去甲肾上腺素");
    expect(interventionLabel({ type: "ventilation", label: null }))
      .toBe("有创机械通气");
    expect(interventionLabel({ type: "antibiotic", label: "美罗培南" }))
      .toBe("美罗培南");
    const ds = mapClinicalDataset({
      patients: [{ externalPatientId: "e1", name: "样例" }],
      stays: [{
        externalPatientId: "e1", externalStayId: "s1",
        admitTime: "2026-01-01T00:00:00+08:00",
      }],
      observations: [],
      interventions: [{
        externalStayId: "s1", type: "fluid",
        startTime: "2026-01-01T02:00:00+08:00",
      }],
    });
    expect(ds.interventions[0]?.label).toBe("液体复苏");
  });

  it("预警错误人话化（不直出原始报错/状态码）", () => {
    const code = src("components/AlertsBoard.tsx");
    expect(code).toContain("humanizeErrorText(");
    expect(code).not.toContain("setError(e instanceof Error ? e.message");
  });
});

describe("7 时间轴深链时区", () => {
  it("datetime-local 用本地时间分量，往返不偏移", () => {
    const local = new Date(2026, 0, 2, 3, 4, 0);
    expect(localDateTimeInputValue(local)).toBe("2026-01-02T03:04");
    expect(new Date(localDateTimeInputValue(local)).getTime())
      .toBe(local.getTime());
    expect(localDateTimeInputValue(new Date("bad"))).toBe("");
    expect(src("components/TimelineBoard.tsx"))
      .not.toContain("toISOString().slice(0, 16)");
  });
});

describe("8 页面密度收尾：来源标注人话化", () => {
  it("界面来源只出短中文，不带英文与括注；真实来源原样保留", () => {
    expect(displaySource("DEMO 派生（由种子时序确定性生成）")).toBe("演示派生");
    expect(displaySource("种子观测（DEMO）")).toBe("种子观测");
    expect(displaySource("种子干预记录（DEMO）")).toBe("种子干预记录");
    expect(displaySource("适配层观测")).toBe("适配层观测");
    expect(displaySource("规则计算")).toBe("规则计算");
  });
});
