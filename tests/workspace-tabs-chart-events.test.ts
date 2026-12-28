import React, { createElement } from "react";

(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import PatientWorkspace, {
  PRIMARY_TAB_IDS, SECONDARY_TAB_IDS, WORKSPACE_TABS,
  isSecondaryTab, moreTabsLabel,
} from "@/components/PatientWorkspace";
import SeriesChart from "@/components/SeriesChart";
import TrendChart from "@/components/TrendChart";
import { interventionEventsForMetric } from "@/lib/chart-events";
import { loadPatient, type PatientBundle } from "@/lib/platform-data";
import type { Intervention } from "@/lib/types";

const render = (el: ReturnType<typeof createElement>) => renderToString(el);

describe("患者工作台页签精简（常用置前 + 更多折叠）", () => {
  it("14 页签不丢：常用 7 + 折叠 7，id 唯一且常用按频率置前", () => {
    expect(WORKSPACE_TABS).toHaveLength(14);
    expect(new Set(WORKSPACE_TABS.map((t) => t.id)).size).toBe(14);
    expect(PRIMARY_TAB_IDS).toEqual([
      "overview", "vitals", "monitor", "labs", "exams", "alerts", "meds",
    ]);
    expect(SECONDARY_TAB_IDS).toEqual([
      "fluids", "vaso", "vent", "organ", "sepsis", "risk", "timeline",
    ]);
    expect(isSecondaryTab("vent")).toBe(true);
    expect(isSecondaryTab("labs")).toBe(false);
    expect(isSecondaryTab("no-such-tab")).toBe(false);
  });

  it("折叠且当前在折叠区：「更多」带当前页签名；展开/常用页不带", () => {
    expect(moreTabsLabel("vent", false)).toBe("更多 · 呼吸支持 ▸");
    expect(moreTabsLabel("vent", true)).toBe("更多 ▾");
    expect(moreTabsLabel("overview", false)).toBe("更多 ▸");
  });

  describe("渲染", () => {
    let patientBundle: PatientBundle;
    beforeAll(async () => {
      patientBundle = (await loadPatient("p01"))!;
    });

    it("默认概览：折叠区收起（hidden + aria-expanded=false），常用页签常显", () => {
      const html = render(createElement(PatientWorkspace, {
        bundle: patientBundle, initialTab: "overview",
      }));
      expect(html).toContain("更多 ▸");
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain("hidden");
      for (const label of ["病情概览", "监护参数", "检验结果", "预警事件"]) {
        expect(html).toContain(label);
      }
    });

    it("深链折叠页签 vent：自动展开且当前页签高亮，内容可达", () => {
      const html = render(createElement(PatientWorkspace, {
        bundle: patientBundle, initialTab: "vent",
      }));
      expect(html).toContain('aria-expanded="true"');
      expect(html).toContain("更多 ▾");
      // 桌面 + 移动两处导航的呼吸支持均为 active
      expect(html.match(/tab-btn active[^>]*>呼吸支持/g)?.length).toBe(1);
      expect(html.match(/chip-btn whitespace-nowrap active[^>]*>呼吸支持/g)?.length).toBe(1);
      expect(html).toContain("氧合与通气趋势");
    });

    it("生命体征页：参考区间图例 + 干预事件标记（p01 去甲/通气等真实记录）", () => {
      const html = render(createElement(PatientWorkspace, {
        bundle: patientBundle, initialTab: "vitals",
      }));
      expect(html).toContain("参考 60–100"); // 心率 METRICS 口径
      expect(html).toContain("参考 65–105"); // MAP
      expect(html).toContain("用药/处置");
      expect(html).toContain("去甲肾上腺素"); // MAP 图事件 title
      expect(html).toContain("有创机械通气"); // SpO₂ 图事件 title
      expect(html).not.toContain("NaN");
    });
  });
});

describe("趋势图事件标记筛选（只用数据层干预，不编造）", () => {
  const iv = (
    type: Intervention["type"], label: string, startHour: number,
  ): Intervention => ({
    id: `${type}-${startHour}`, stayId: "s1", type, label,
    startHour, endHour: null, dose: null, doseUnit: null, note: "",
  });
  const interventions = [
    iv("ventilation", "有创机械通气", 30),
    iv("norepinephrine", "去甲肾上腺素", 26),
    iv("fluid", "晶体液复苏", 12),
    iv("antibiotic", "哌拉西林他唑巴坦", 12),
    iv("culture", "血培养", 11),
    iv("norepinephrine", "去甲肾上腺素", 26), // 重复记录去重
    iv("fluid", "坏时点", Number.NaN),
  ];

  it("MAP 只挂血管活性药+补液，排序去重、坏时点剔除", () => {
    expect(interventionEventsForMetric("map", interventions)).toEqual([
      { hour: 12, label: "晶体液复苏", kind: "处置" },
      { hour: 26, label: "去甲肾上腺素", kind: "用药" },
    ]);
  });

  it("SpO₂ 只挂通气，体温挂抗生素/培养，GCS 无相关记录不硬凑", () => {
    expect(interventionEventsForMetric("spo2", interventions))
      .toEqual([{ hour: 30, label: "有创机械通气", kind: "处置" }]);
    expect(interventionEventsForMetric("temp", interventions).map((e) => e.label))
      .toEqual(["血培养", "哌拉西林他唑巴坦"]);
    expect(interventionEventsForMetric("gcs", interventions)).toEqual([]);
    expect(interventionEventsForMetric("map", [])).toEqual([]);
  });
});

describe("SeriesChart / TrendChart 参考带与事件图例", () => {
  const points = [
    { hour: 0, value: 58 }, { hour: 12, value: 72 }, { hour: 24, value: 80 },
  ];
  const events = [{ hour: 12, label: "去甲肾上腺素", kind: "用药" as const }];

  it("SeriesChart：参考带图例、事件线 title、越界事件不画", () => {
    const html = render(createElement(SeriesChart, {
      label: "MAP", unit: "mmHg", decimals: 0, refRange: [65, 105],
      points, events: [...events, { hour: 99, label: "窗外事件", kind: "处置" as const }],
      formatHour: (h: number) => `第${h}h`,
    }));
    expect(html).toContain("参考 65–105");
    expect(html).toContain("用药/处置");
    expect(html).toContain("第12h 用药：去甲肾上腺素");
    expect(html).not.toContain("窗外事件");
  });

  it("SeriesChart 无参考口径：标注待确认、不画参考带图例", () => {
    const html = render(createElement(SeriesChart, {
      label: "未知指标", unit: "", decimals: 1, refRange: null, points,
    }));
    expect(html).toContain("无参考范围（待确认）");
    expect(html).not.toContain("用药/处置");
  });

  it("TrendChart：METRICS 参考口径 + 事件标记", () => {
    const html = render(createElement(TrendChart, {
      code: "hr", maxHour: 24,
      points: points.map((p) => ({ hour: p.hour, value: p.value + 20 })),
      events,
    }));
    expect(html).toContain("参考 60–100");
    expect(html).toContain("用药/处置");
    expect(html).toContain("去甲肾上腺素");
  });
});
