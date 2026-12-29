import { describe, expect, it } from "vitest";
import {
  OVERVIEW_FILTER_SPEC, cardSupports, filterOverviewCards,
  type OverviewCard,
} from "@/components/OverviewBoard";
import {
  alertsFilterSpec, filterAlerts,
} from "@/components/AlertsBoard";
import {
  applyFilterParams, countActiveFilters, parseFilterParams,
} from "@/lib/filter-params";
import type { Alert } from "@/lib/types";

let cardSeq = 0;
function card(patch: Partial<OverviewCard>): OverviewCard {
  cardSeq += 1;
  return {
    patientId: `p${cardSeq}`, bed: `ICU-${cardSeq}`, name: `患者${cardSeq}`,
    age: 60, sex: "男", diagnosis: "肺炎", losDays: 3, admitTime: null,
    mrn: null, admissionNo: `ZY${cardSeq}`, medicalGroup: "一组",
    bedDoctor: null, pendingAlertCount: 0, alertId: null, tags: [],
    risk: "stable", riskUncertain: false, sofa: 2, sofaComplete: true,
    qsofa: 0, vitals: {}, alertReason: null, alertLevel: null,
    ...patch,
  };
}
const tag = (label: string) => ({ label, level: "medium" as const, tooltip: label });
const defaults = (spec: typeof OVERVIEW_FILTER_SPEC) =>
  Object.fromEntries(Object.entries(spec).map(([k, r]) => [k, r.defaultValue]));

describe("总览多条件筛选（AND 组合）", () => {
  const cards = [
    card({ name: "甲", risk: "high", medicalGroup: "一组", bed: "ICU-01",
      tags: [tag("通气"), tag("升压")], pendingAlertCount: 2, sofa: 9 }),
    card({ name: "乙", risk: "high", medicalGroup: "二组", bed: "ICU-02",
      tags: [tag("CRRT")], pendingAlertCount: 0, sofa: 7 }),
    card({ name: "丙", risk: "warn", medicalGroup: "一组", bed: null,
      tags: [], pendingAlertCount: 1, sofa: 5 }),
    card({ name: "丁", risk: "stable", medicalGroup: null, bed: "  ",
      tags: [tag("升压")], pendingAlertCount: 0, sofa: 1 }),
  ];
  const base = defaults(OVERVIEW_FILTER_SPEC);
  const names = (values: Record<string, string>) =>
    filterOverviewCards(cards, { ...base, ...values }).map((c) => c.name);

  it("风险+医疗组+器官支持+预警状态同时生效", () => {
    expect(names({ risk: "high", group: "一组", support: "vent", alert: "pending" }))
      .toEqual(["甲"]);
    expect(names({ risk: "high", group: "一组", support: "crrt" })).toEqual([]);
  });

  it("床位有/未知（null 与空白都算未知）", () => {
    expect(names({ bed: "unknown", sort: "bed" }).sort()).toEqual(["丁", "丙"]);
    expect(names({ bed: "known" }).sort()).toEqual(["乙", "甲"]);
  });

  it("器官支持按标签识别，任一支持不含无标签者", () => {
    expect(names({ support: "vaso" }).sort()).toEqual(["丁", "甲"]);
    expect(names({ support: "any" }).sort()).toEqual(["丁", "乙", "甲"]);
    expect(names({ support: "crrt" })).toEqual(["乙"]);
  });

  it("预警状态与检索叠加", () => {
    expect(names({ alert: "none" }).sort()).toEqual(["丁", "乙"]);
    expect(names({ alert: "pending", q: "丙" })).toEqual(["丙"]);
    expect(names({ q: "icu-02" })).toEqual(["乙"]);
  });

  it("医疗组未知可筛，排序保留", () => {
    expect(names({ group: "医疗组未知" })).toEqual(["丁"]);
    expect(names({ sort: "sofa" })).toEqual(["甲", "乙", "丙", "丁"]);
    expect(names({})).toEqual(["甲", "乙", "丙", "丁"]); // 默认按风险
  });

  it("支持标签别名与 ECMO 标签只计入任一支持", () => {
    expect([...cardSupports(card({ tags: [tag("呼吸机")] }))]).toEqual(["vent"]);
    expect([...cardSupports(card({ tags: [tag("血管活性药")] }))]).toEqual(["vaso"]);
    const ecmo = card({ name: "戊", tags: [tag("ECMO")] });
    expect(filterOverviewCards([ecmo], { ...base, support: "any" })).toHaveLength(1);
    expect(filterOverviewCards([ecmo], { ...base, support: "vent" })).toHaveLength(0);
  });
});

describe("总览 URL 参数解析与回退", () => {
  it("合法值恢复，非法值回退默认（ECMO 不是合法支持选项）", () => {
    const v = parseFilterParams(
      "?risk=high&bed=unknown&support=ecmo&alert=pending&sort=xyz&q=甲&group=一组",
      OVERVIEW_FILTER_SPEC);
    expect(v).toMatchObject({
      risk: "high", bed: "unknown", support: "all",
      alert: "pending", sort: "risk", group: "一组",
    });
    // 检索词不入 URL：q 不在筛选 spec 中，解析结果不含 q
    expect(v).not.toHaveProperty("q");
  });

  it("写回 URL 保留 patient/embed，默认值不写入", () => {
    const href = applyFilterParams(
      "https://host.example/?patient=p1&embed=1&risk=warn",
      OVERVIEW_FILTER_SPEC,
      { ...defaults(OVERVIEW_FILTER_SPEC), risk: "high", support: "vaso" });
    const url = new URL(href);
    expect(url.searchParams.get("patient")).toBe("p1");
    expect(url.searchParams.get("embed")).toBe("1");
    expect(url.searchParams.get("risk")).toBe("high");
    expect(url.searchParams.get("support")).toBe("vaso");
    expect(url.searchParams.has("bed")).toBe(false);
    expect(url.searchParams.has("sort")).toBe(false);
  });

  it("activeCount 只数偏离默认的条件", () => {
    expect(countActiveFilters(OVERVIEW_FILTER_SPEC,
      { ...defaults(OVERVIEW_FILTER_SPEC), risk: "high", group: "一组" })).toBe(2);
  });
});

const T = (h: number, m = 0) =>
  `2026-12-25T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+08:00`;
const now = new Date(T(12));

let alertSeq = 0;
function alert(patch: Partial<Alert>): Alert {
  alertSeq += 1;
  return {
    id: `a${alertSeq}`, stayId: "s1", patientId: "p1", bed: "1",
    patientName: "甲", type: "sepsis", level: "high", title: "脓毒症预警",
    hour: 0, time: T(11), status: "pending", handledBy: null, handledAt: null,
    evidence: {
      reason: "乳酸升高", baselineSofa: null, currentSofa: null, sofaDelta: null,
      suspectedInfectionHour: null, lactate: null, map: null, urine: null,
      qsofa: null, window: "", missing: [],
    },
    ...patch,
  };
}

describe("预警多条件筛选（AND 组合）", () => {
  const alerts = [
    alert({ id: "a-1h", time: T(11) }), // pending high sepsis，未处理 1h
    alert({ id: "a-5h", time: T(7), level: "warn", type: "qsofa",
      title: "qSOFA 预警", patientId: "p2", patientName: "乙" }),
    alert({ id: "a-ack", time: T(6), status: "acknowledged" }),
    alert({ id: "a-res", time: T(5), status: "resolved", level: "warn" }),
    alert({ id: "a-unknown", time: "not-a-time" }),
    alert({ id: "a-old", time: "2026-12-24T11:00:00+08:00" }), // 25h
  ];
  const base = defaults(alertsFilterSpec(null));
  const ids = (values: Record<string, string>) =>
    filterAlerts(alerts, { ...base, ...values }, now).map((a) => a.id);

  it("级别+类型+状态同时生效", () => {
    expect(ids({ level: "high", type: "sepsis", status: "pending" }).sort())
      .toEqual(["a-1h", "a-old", "a-unknown"]);
    expect(ids({ type: "qsofa", status: "pending" })).toEqual(["a-5h"]);
  });

  it("生命周期 chips 与状态叠加，矛盾组合为 0", () => {
    expect(ids({ life: "resolved", status: "resolved" })).toEqual(["a-res"]);
    expect(ids({ life: "resolved", status: "pending" })).toEqual([]);
    expect(ids({ life: "awaiting-sign", level: "warn" })).toEqual(["a-5h"]);
  });

  it("未处理时长分档含边界，已处理不进时长筛选", () => {
    expect(ids({ dur: "lt1" })).toEqual([]);
    expect(ids({ dur: "1-4" })).toEqual(["a-1h"]); // 恰 1h 进 1–4
    expect(ids({ dur: "4-24" })).toEqual(["a-5h"]);
    expect(ids({ dur: "gt24" })).toEqual(["a-old"]);
    // a-ack 已签收触发 6h 前，不出现在 4–24
    expect(ids({ dur: "4-24" })).not.toContain("a-ack");
  });

  it("时长未知只收 pending 且触发时间不可用者", () => {
    expect(ids({ dur: "unknown" })).toEqual(["a-unknown"]);
    const future = alert({ id: "a-future", time: T(13) });
    expect(filterAlerts([future], { ...base, dur: "unknown" }, now)
      .map((a) => a.id)).toEqual(["a-future"]);
    expect(filterAlerts([future], { ...base, dur: "lt1" }, now)).toEqual([]);
  });

  it("来源+患者+检索叠加", () => {
    expect(ids({ source: "本地 qSOFA 规则" })).toEqual(["a-5h"]);
    expect(ids({ patient: "p2", q: "乙" })).toEqual(["a-5h"]);
    expect(ids({ q: "乳酸" })).toHaveLength(alerts.length);
  });
});

describe("预警 URL 参数解析与回退", () => {
  it("合法值恢复，非法值回退默认", () => {
    const v = parseFilterParams(
      "?life=awaiting-sign&level=critical&type=sepsis&status=pending&dur=1-4&sort=xyz",
      alertsFilterSpec(null));
    expect(v).toMatchObject({
      life: "awaiting-sign", level: "all", type: "sepsis",
      status: "pending", dur: "1-4", sort: "pending-longest",
    });
  });

  it("深链患者作初值，写回保留 patientId/alertId/embed", () => {
    const spec = alertsFilterSpec("p9");
    expect(parseFilterParams("?patientId=p9&alertId=a1", spec).patient).toBe("p9");
    expect(parseFilterParams("?patientId=p9&patient=all", spec).patient).toBe("all");
    const href = applyFilterParams(
      "https://host.example/alerts?patientId=p9&alertId=a1&embed=1",
      spec, { ...defaults(spec), patient: "all", level: "high" });
    const url = new URL(href);
    expect(url.searchParams.get("patientId")).toBe("p9");
    expect(url.searchParams.get("alertId")).toBe("a1");
    expect(url.searchParams.get("embed")).toBe("1");
    expect(url.searchParams.get("patient")).toBe("all");
    expect(url.searchParams.get("level")).toBe("high");
    expect(url.searchParams.has("dur")).toBe(false);
  });
});
