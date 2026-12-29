import { describe, expect, it, vi } from "vitest";

// TimelineBoard 用 useRouter 做回放导航，导入纯函数时给空实现
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import {
  LAB_FILTER_SPEC, filterExamItems, filterLabItems, labAbnormalState,
} from "@/components/LabsBoard";
import {
  TIMELINE_FILTER_SPEC, parseTimelineCategories,
  serializeTimelineCategories, timelineWindowFromHour,
} from "@/components/TimelineBoard";
import {
  applyFilterParams, countActiveFilters, parseFilterParams,
} from "@/lib/filter-params";
import { filterTimelineEvents, type TimelineEvent } from "@/lib/timeline-events";
import type { ExamResult, LabItem } from "@/lib/workspace-data";

/**
 * 检验/时间轴多条件筛选：组合生效、缺失不算正常、时间窗按 hour
 * 相对截面、URL 同步保留 patient/embed。fixture 为构造数据，
 * 非真实联调。检验无危急分级口径，故无「仅危急」条件。
 */

const lab = (partial: Partial<LabItem>): LabItem => ({
  code: "x", label: "指标", category: "血常规", unit: "g/L",
  ref: [100, 200], decimals: 0, points: [], source: "fixture",
  ...partial,
});

const LABS: LabItem[] = [
  // 血常规：异常且近 6h
  lab({ code: "a", points: [{ hour: 95, value: 250 }] }),
  // 血常规：正常但 30h 前
  lab({ code: "b", points: [{ hour: 70, value: 150 }] }),
  // 血常规：缺失（无点）
  lab({ code: "c", points: [] }),
  // 血常规：参考未知，不判定
  lab({ code: "d", ref: null, points: [{ hour: 99, value: 150 }] }),
  // 肾功能：异常且近 24h
  lab({ code: "e", category: "肾功能", points: [{ hour: 80, value: 300 }] }),
];
const SNAP = 100;

describe("检验筛选组合", () => {
  it("类别与页签统一：只出该类别", () => {
    const out = filterLabItems(LABS, {
      category: "肾功能", abnormal: "all", windowHours: null, snapshotHour: SNAP,
    });
    expect(out.map((i) => i.code)).toEqual(["e"]);
  });

  it("仅异常按参考范围，缺失/参考未知不算正常也不算异常", () => {
    expect(labAbnormalState(LABS[2])).toBe("missing");
    expect(labAbnormalState(LABS[3])).toBe("missing");
    const abnormal = filterLabItems(LABS, {
      category: "血常规", abnormal: "abnormal", windowHours: null, snapshotHour: SNAP,
    });
    expect(abnormal.map((i) => i.code)).toEqual(["a"]);
    const normal = filterLabItems(LABS, {
      category: "血常规", abnormal: "normal", windowHours: null, snapshotHour: SNAP,
    });
    expect(normal.map((i) => i.code)).toEqual(["b"]);
    const missing = filterLabItems(LABS, {
      category: "血常规", abnormal: "missing", windowHours: null, snapshotHour: SNAP,
    });
    expect(missing.map((i) => i.code)).toEqual(["c", "d"]);
  });

  it("时间窗按最新点 hour 相对截面，无检测时间不纳入", () => {
    const near6 = filterLabItems(LABS, {
      category: "血常规", abnormal: "all", windowHours: 6, snapshotHour: SNAP,
    });
    expect(near6.map((i) => i.code)).toEqual(["a", "d"]);
    const near72 = filterLabItems(LABS, {
      category: "血常规", abnormal: "all", windowHours: 72, snapshotHour: SNAP,
    });
    expect(near72.map((i) => i.code)).toEqual(["a", "b", "d"]);
  });

  it("异常+时间窗+类别三条件取交集", () => {
    const out = filterLabItems(LABS, {
      category: "血常规", abnormal: "abnormal", windowHours: 6, snapshotHour: SNAP,
    });
    expect(out.map((i) => i.code)).toEqual(["a"]);
    const none = filterLabItems(LABS, {
      category: "肾功能", abnormal: "abnormal", windowHours: 6, snapshotHour: SNAP,
    });
    expect(none).toEqual([]);
  });

  it("培养/影像只按类别+时间窗，hour 为 null 不纳入时间窗", () => {
    const exams: ExamResult[] = [
      { id: "1", category: "培养", title: "血培养", hour: 98, result: "", conclusion: "", status: "待回报", source: "fixture" },
      { id: "2", category: "培养", title: "痰培养", hour: null, result: "", conclusion: "", status: "待回报", source: "fixture" },
      { id: "3", category: "影像", title: "胸片", hour: 99, result: "", conclusion: "", status: "已回报", source: "fixture" },
    ];
    expect(filterExamItems(exams, {
      category: "培养", windowHours: null, snapshotHour: SNAP,
    }).map((e) => e.id)).toEqual(["1", "2"]);
    expect(filterExamItems(exams, {
      category: "培养", windowHours: 24, snapshotHour: SNAP,
    }).map((e) => e.id)).toEqual(["1"]);
  });

  it("URL 同步保留 patient/embed，非法值回退默认，计数正确", () => {
    const values = parseFilterParams(
      "?patient=p1&embed=1&labCat=肾功能&labAbn=abnormal&labWin=99",
      LAB_FILTER_SPEC);
    expect(values).toEqual({
      labCat: "肾功能", labAbn: "abnormal", labWin: "all",
      labCode: "platelets", labJoint: "lactate",
    });
    expect(countActiveFilters(LAB_FILTER_SPEC, values)).toBe(2);
    const href = applyFilterParams(
      "http://x/labs?patient=p1&embed=1", LAB_FILTER_SPEC,
      { labCat: "血常规", labAbn: "normal", labWin: "24" });
    const params = new URL(href).searchParams;
    expect(params.get("patient")).toBe("p1");
    expect(params.get("embed")).toBe("1");
    expect(params.get("labCat")).toBeNull(); // 默认值不写 URL
    expect(params.get("labAbn")).toBe("normal");
    expect(params.get("labWin")).toBe("24");
  });
});

const event = (partial: Partial<TimelineEvent>): TimelineEvent => ({
  id: "e", category: "labs", hour: 0, time: null, title: "事件",
  detail: "", source: "fixture", severity: "info", ...partial,
});

const EVENTS: TimelineEvent[] = [
  event({ id: "1", category: "labs", hour: 97 }),
  event({ id: "2", category: "alert", hour: 90, severity: "high" }),
  event({ id: "3", category: "labs", hour: 50 }),
  event({ id: "4", category: "medication", hour: 99 }),
];

describe("时间轴筛选组合", () => {
  it("类别多选序列化稳定顺序、解析丢弃非法类别", () => {
    expect(serializeTimelineCategories(["alert", "labs"])).toBe("labs,alert");
    expect(parseTimelineCategories("labs,bogus,alert")).toEqual(["labs", "alert"]);
    expect(parseTimelineCategories("")).toEqual([]);
  });

  it("时间窗换算 hour 下界，全部时间为 null", () => {
    expect(timelineWindowFromHour("all", SNAP)).toBeNull();
    expect(timelineWindowFromHour("6", SNAP)).toBe(94);
    expect(timelineWindowFromHour("24", SNAP)).toBe(76);
  });

  it("类别多选+时间窗+既有范围取交集", () => {
    const visible = filterTimelineEvents(EVENTS, {
      categories: parseTimelineCategories("labs,alert"),
      // 组件层取 max(范围下界 60, 时间窗下界 94)
      fromHour: Math.max(60, timelineWindowFromHour("6", SNAP) ?? -Infinity),
      toHour: null,
    });
    expect(visible.map((e) => e.id)).toEqual(["1"]);
    const near24 = filterTimelineEvents(EVENTS, {
      categories: null,
      fromHour: timelineWindowFromHour("24", SNAP),
    });
    expect(near24.map((e) => e.id)).toEqual(["1", "2", "4"]);
  });

  it("URL 同步保留 patient 与范围参数，计数正确", () => {
    const values = parseFilterParams(
      "?patient=p1&fromHour=10&tlCat=labs,alert&tlWin=6", TIMELINE_FILTER_SPEC);
    expect(values).toEqual({ tlCat: "labs,alert", tlWin: "6" });
    expect(countActiveFilters(TIMELINE_FILTER_SPEC, values)).toBe(2);
    const href = applyFilterParams(
      "http://x/timeline?patient=p1&fromHour=10&tlCat=labs&tlWin=6",
      TIMELINE_FILTER_SPEC, { tlCat: "", tlWin: "all" });
    const params = new URL(href).searchParams;
    expect(params.get("patient")).toBe("p1");
    expect(params.get("fromHour")).toBe("10");
    expect(params.get("tlCat")).toBeNull();
    expect(params.get("tlWin")).toBeNull();
  });
});
