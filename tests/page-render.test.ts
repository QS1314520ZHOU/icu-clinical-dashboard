import React, { createElement, type ComponentType } from "react";

// 组件 JSX 经 vitest 转译为经典运行时，渲染时需全局 React
(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

// TimelineBoard 用 useRouter 做回放导航，服务端渲染时给空实现
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import MonitorBoard from "@/components/MonitorBoard";
import LabsBoard from "@/components/LabsBoard";
import OrganBoard from "@/components/OrganBoard";
import SepsisBoard from "@/components/SepsisBoard";
import RiskBoard from "@/components/RiskBoard";
import AiBoard from "@/components/AiBoard";
import TimelineBoard from "@/components/TimelineBoard";
import QualityBoard from "@/components/QualityBoard";
import DepartmentBoard from "@/components/DepartmentBoard";
import PatientWorkspace from "@/components/PatientWorkspace";
import {
  loadPatient, loadSelected,
  type PatientBundle, type SelectedBundle,
} from "@/lib/platform-data";
import { buildDepartmentStats } from "@/lib/department-stats";
import type { QualitySummary } from "@/lib/quality-adapter";

/**
 * 页面渲染逻辑测试（react-dom/server，无组件库新依赖）：
 * 空/未知/不完整状态不得渲染出 null/undefined/NaN，
 * 缺失须显未知/缺失/未接入，不得显正常。演示数据，非真实联调。
 */
const render = (el: ReturnType<typeof createElement>) => renderToString(el);

function expectClean(html: string, label: string) {
  for (const bad of ["null", "undefined", "NaN", "[object Object]"]) {
    expect(html, `${label} 不得含 ${bad}`).not.toContain(bad);
  }
}

let bundle: SelectedBundle;
let emptyBundle: SelectedBundle;
let patientBundle: PatientBundle;

beforeAll(async () => {
  bundle = await loadSelected("p01");
  emptyBundle = await loadSelected("zz-no-such-patient");
  patientBundle = (await loadPatient("p01"))!;
  expect(bundle.detail).not.toBeNull();
  expect(emptyBundle.detail).toBeNull();
  expect(emptyBundle.patientNotFound).toBe("zz-no-such-patient");
});

const BOARDS: [string, ComponentType<{ bundle: SelectedBundle }>][] = [
  ["监护", MonitorBoard],
  ["检验", LabsBoard],
  ["器官", OrganBoard],
  ["脓毒症", SepsisBoard],
  ["风险", RiskBoard],
  ["AI", AiBoard],
];

describe("Board 空/未知状态（深链患者不存在不换人）", () => {
  it.each(BOARDS)("%s Board 显示患者不存在且无脏值", (label, Board) => {
    const html = render(createElement(Board, { bundle: emptyBundle }));
    expect(html).toContain("患者不存在或已出科");
    expect(html).toContain("zz-no-such-patient");
    expectClean(html, label);
  });

  it("时间轴 Board 空状态同样明示且无脏值", () => {
    const html = render(createElement(TimelineBoard, {
      bundle: emptyBundle, initialFromHour: null, initialToHour: null,
    }));
    expectClean(html, "时间轴");
    expect(html).toMatch(/患者不存在|暂无/);
  });
});

describe("Board 正常演示数据渲染", () => {
  it.each(BOARDS)("%s Board 渲染无 null/undefined/NaN", (label, Board) => {
    const html = render(createElement(Board, { bundle }));
    expect(html.length).toBeGreaterThan(200);
    expectClean(html, label);
  });

  it("时间轴 Board 渲染无脏值", () => {
    const html = render(createElement(TimelineBoard, {
      bundle, initialFromHour: null, initialToHour: null,
    }));
    expect(html).toContain("事件");
    expectClean(html, "时间轴");
  });

  it("风险 Board 明示模型未启用/未接入，不输出预测概率冒充", () => {
    const html = render(createElement(RiskBoard, { bundle }));
    expect(html).toMatch(/模型未启用|未接入|未返回模型状态/);
  });
});

describe("Board 不完整/未知字段渲染（缺失≠正常）", () => {
  function incompleteBundle(): SelectedBundle {
    const clone = structuredClone(bundle) as unknown as Record<string, any>;
    clone.mode = "real";
    clone.detail.patient.name = null;
    clone.detail.patient.age = null;
    clone.detail.patient.sex = "未知";
    clone.detail.patient.diagnosis = null;
    clone.detail.stay.bed = null;
    clone.detail.stay.admitTime = null;
    clone.detail.series = {};
    clone.detail.snapshot.latest = {};
    clone.detail.snapshot.sofa.complete = false;
    clone.workspace.mode = "real";
    clone.workspace.labs = clone.workspace.labs.map(
      (lab: Record<string, unknown>) => ({ ...lab, points: [] }));
    clone.workspace.exams = [];
    clone.workspace.medications = [];
    clone.workspace.monitor.ibp = null;
    clone.workspace.monitor.cvp = null;
    clone.workspace.monitor.etco2 = null;
    clone.workspace.unavailable = ["检验扩展未接入", "监护设备参数未接入"];
    return clone as SelectedBundle;
  }

  it.each(BOARDS.filter(([label]) => label !== "AI"))(
    "%s Board 不完整数据无脏值", (label, Board) => {
      const html = render(createElement(Board, { bundle: incompleteBundle() }));
      expectClean(html, label);
    });

  // 已知缺陷（待 lib/ai-workspace.ts 责任方修，超出本轮可改范围）：
  // buildAiSections 病情摘要/SBAR 直接插值 bed/patientName，
  // 床位/姓名缺失（null）时渲染「null null」（ai-workspace.ts:120,235）。
  // 修好后本用例会因 it.fails 反转而报错，届时去掉 .fails 并入上方清单。
  it("AI Board 不完整数据无脏值", () => {
    const html = render(createElement(AiBoard, { bundle: incompleteBundle() }));
    expectClean(html, "AI");
  });

  it("检验 Board 缺失显缺失/未接入，不显正常", () => {
    const html = render(createElement(LabsBoard, { bundle: incompleteBundle() }));
    expect(html).toMatch(/缺失|未接入|无数据/);
    expect(html).not.toContain(">正常<");
  });

  it("监护 Board 无观测显无观测/未接入", () => {
    const html = render(createElement(MonitorBoard, { bundle: incompleteBundle() }));
    expect(html).toMatch(/无观测|未接入/);
  });
});

describe("患者工作台 15 页签与深链 initialTab", () => {
  const TABS: [string, string][] = [
    ["overview", "病情概览"], ["vitals", "生命体征"], ["monitor", "监护参数"],
    ["labs", "检验结果"], ["exams", "检查结果"], ["fluids", "出入量"],
    ["meds", "用药"], ["vaso", "血管活性药"], ["vent", "呼吸支持"],
    ["organ", "器官评估"], ["sepsis", "脓毒症评估"], ["risk", "风险预测"],
    ["alerts", "预警事件"], ["timeline", "临床时间轴"], ["ai", "AI 辅助"],
  ];

  it("15 页签 id 清单齐全，逐页签深链渲染无脏值", () => {
    expect(TABS).toHaveLength(15);
    const seen = new Set<string>();
    for (const [id, label] of TABS) {
      const html = render(createElement(PatientWorkspace, {
        bundle: patientBundle, initialTab: id,
      }));
      // 页签导航含全部 15 个标签
      for (const [, navLabel] of TABS) expect(html).toContain(navLabel);
      expect(html).toContain(label);
      expectClean(html, `工作台-${id}`);
      seen.add(html);
    }
    // 不同页签内容确实不同（深链生效，非一律落概览）
    expect(seen.size).toBeGreaterThan(10);
  });

  it("非法 initialTab 回退病情概览，与 overview 渲染一致", () => {
    const overview = render(createElement(PatientWorkspace, {
      bundle: patientBundle, initialTab: "overview",
    }));
    const invalid = render(createElement(PatientWorkspace, {
      bundle: patientBundle, initialTab: "no-such-tab",
    }));
    const absent = render(createElement(PatientWorkspace, {
      bundle: patientBundle,
    }));
    // 打印区生成时间逐秒变化，归一化后比较（跨秒渲染不误报）
    const normalize = (html: string) =>
      html.replace(/生成时间 [^·<]+/g, "生成时间 <time>");
    expect(normalize(invalid)).toBe(normalize(overview));
    expect(normalize(absent)).toBe(normalize(overview));
  });
});

describe("质控/科室空与不完整状态", () => {
  it("质控规则源未接通：明示未接通、不回退演示，无脏值", () => {
    const html = render(createElement(QualityBoard, {
      mode: "real", summary: null,
      unavailableReason: "真实模式未配置 QUALITY_API_BASE_URL。",
    }));
    expect(html).toContain("质控规则源未接通");
    expect(html).toContain("不回退演示数据");
    expectClean(html, "质控未接通");
  });

  it("质控汇总全 null：显未知/不可评估，不显 0 或正常", () => {
    const summary: QualitySummary = {
      source: "quality-dashboard", ruleVersion: null, periodLabel: "未知周期",
      denominator: null, completed: null, incomplete: null,
      pendingReview: null, notEvaluable: null, missingData: null,
      unknownCompletion: null, sourceDenominator: null, sourceCompleted: null,
      candidateMode: null, rawDenominator: null, denominatorComplete: null,
      denominatorBasis: "分项未返回", excluded: null, rate: null,
      rateSuppressed: false, rateNote: "分母未返回",
      rateStatus: "incomplete_breakdown", dataQualityIssues: [],
      patients: [], bundleItems: [], trend: [], groups: [], issues: [],
      missingFields: ["denominator"],
    };
    const html = render(createElement(QualityBoard, {
      mode: "real", summary, unavailableReason: null,
    }));
    expect(html).toContain("不可评估");
    expect(html).toContain("未知");
    expect(html).toContain("规则源未返回字段");
    expectClean(html, "质控全null");
  });

  it("科室真实空数据：流量未接通、占比未知，无 NaN", () => {
    const stats = buildDepartmentStats({
      mode: "real", totalBeds: 0, patients: [], alerts: [],
      qualityNote: "质控未接通",
    });
    const html = render(createElement(DepartmentBoard, {
      stats, qualityTrend: [], qualityTrendLabel: "质控规则源未接通",
    }));
    expect(html).toContain("未接通");
    expectClean(html, "科室空");
  });
});
