import { describe, expect, it } from "vitest";
import {
  alertStageTimes, alertTimeliness, escalationHint, formatDurationMinutes,
  pendingTimeout, sortAlerts,
} from "@/lib/alert-lifecycle";
import type { Alert, AlertHistoryEntry } from "@/lib/types";

const T = (h: number, m = 0) =>
  `2026-12-25T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+08:00`;
const now = new Date(T(12));

let seq = 0;
function make(patch: Partial<Alert>): Alert {
  seq += 1;
  return {
    id: `a${seq}`, stayId: "s1", patientId: "p1", bed: "1", patientName: "甲",
    type: "sepsis", level: "high", title: "预警", hour: 0, time: T(8),
    status: "pending", handledBy: null, handledAt: null,
    evidence: {
      reason: "", baselineSofa: null, currentSofa: null, sofaDelta: null,
      suspectedInfectionHour: null, lactate: null, map: null, urine: null,
      qsofa: null, window: "", missing: [],
    },
    ...patch,
  };
}
const status = (time: string, toStatus: AlertHistoryEntry["toStatus"]): AlertHistoryEntry => ({
  hour: 0, time, kind: "status", level: "high", reason: "处置", toStatus,
});

describe("预警阶段时刻提取", () => {
  it("history 优先：首次签收、最近解除；直接解除无签收时刻", () => {
    const acked = make({
      status: "resolved", handledAt: T(11),
      history: [status(T(9), "acknowledged"), status(T(10), "resolved")],
    });
    const t = alertStageTimes(acked);
    expect(t.acknowledgedAt).toBe(new Date(T(9)).getTime());
    expect(t.resolvedAt).toBe(new Date(T(10)).getTime());
    expect(t.firstHandledAt).toBe(new Date(T(9)).getTime());

    const direct = make({
      status: "resolved", handledAt: T(10),
      history: [status(T(10), "resolved")],
    });
    expect(alertStageTimes(direct).acknowledgedAt).toBeNull();
    expect(alertStageTimes(direct).firstHandledAt).toBe(new Date(T(10)).getTime());
  });

  it("无 history 时 handledAt 只对应当前状态，不冒充签收时刻", () => {
    const acked = make({ status: "acknowledged", handledAt: T(9) });
    expect(alertStageTimes(acked).acknowledgedAt).toBe(new Date(T(9)).getTime());
    const resolved = make({ status: "resolved", handledAt: T(10) });
    expect(alertStageTimes(resolved).acknowledgedAt).toBeNull();
    expect(alertStageTimes(resolved).resolvedAt).toBe(new Date(T(10)).getTime());
  });

  it("触发时间无效回退 triggered 记录；皆无为未知", () => {
    const fallback = make({
      time: "",
      history: [{ hour: 0, time: T(7), kind: "triggered", level: "high", reason: "触发" }],
    });
    expect(alertStageTimes(fallback).triggeredAt).toBe(new Date(T(7)).getTime());
    expect(alertStageTimes(make({ time: "不是时间" })).triggeredAt).toBeNull();
  });
});

describe("全流程时效统计", () => {
  it("平均/中位/最长/样本数，缺时间戳与未到达分开计数", () => {
    const alerts = [
      // 触发8:00 签收9:00 解除11:00 → 段1 60分 段2 120分
      make({ status: "resolved", history: [status(T(9), "acknowledged"), status(T(11), "resolved")] }),
      // 触发8:00 签收8:30 解除9:30 → 段1 30分 段2 60分
      make({ status: "resolved", history: [status(T(8, 30), "acknowledged"), status(T(9, 30), "resolved")] }),
      // 直接解除：段1 120分，段2 无签收时刻不可统计
      make({ status: "resolved", history: [status(T(10), "resolved")] }),
      // 已签收无时间戳：段1 不可统计，段2 未解除
      make({ status: "acknowledged", handledAt: null }),
      // 未处理：两段均未到达
      make({ status: "pending" }),
      // 关闭：段1 计首次处理，段2 未解除（关闭不是解除）
      make({ status: "ignored", history: [status(T(8, 15), "ignored")] }),
    ];
    const stats = alertTimeliness(alerts);
    expect(stats.total).toBe(6);
    expect(stats.triggerToHandling.sampleCount).toBe(4);
    expect(stats.triggerToHandling.meanMinutes).toBe(56.3); // (60+30+120+15)/4，保留 1 位小数
    expect(stats.triggerToHandling.medianMinutes).toBe(45);
    expect(stats.triggerToHandling.maxMinutes).toBe(120);
    expect(stats.triggerToHandling.missingTimestampCount).toBe(1);
    expect(stats.triggerToHandling.notReachedCount).toBe(1);

    expect(stats.handlingToResolved.sampleCount).toBe(2);
    expect(stats.handlingToResolved.meanMinutes).toBe(90);
    expect(stats.handlingToResolved.medianMinutes).toBe(90);
    expect(stats.handlingToResolved.maxMinutes).toBe(120);
    expect(stats.handlingToResolved.missingTimestampCount).toBe(1);
    expect(stats.handlingToResolved.notReachedCount).toBe(3);
  });

  it("无样本时统计值为 null，不编造 0；负时长计入不可统计", () => {
    const stats = alertTimeliness([
      make({ status: "pending" }),
      // 签收时刻早于触发：时间戳矛盾
      make({ status: "acknowledged", history: [status(T(7), "acknowledged")] }),
    ]);
    expect(stats.triggerToHandling.sampleCount).toBe(0);
    expect(stats.triggerToHandling.meanMinutes).toBeNull();
    expect(stats.triggerToHandling.medianMinutes).toBeNull();
    expect(stats.triggerToHandling.maxMinutes).toBeNull();
    expect(stats.triggerToHandling.missingTimestampCount).toBe(1);
    expect(alertTimeliness([]).total).toBe(0);
  });
});

describe("未处理超时分档", () => {
  it("high 1h 橙、2h 红；warn 4h 橙、8h 红；与待升级派生一致", () => {
    expect(pendingTimeout(make({ level: "high", time: T(11, 30) }), now).level).toBe("none");
    expect(pendingTimeout(make({ level: "high", time: T(11) }), now).level).toBe("warn");
    expect(pendingTimeout(make({ level: "high", time: T(10) }), now).level).toBe("critical");
    expect(pendingTimeout(make({ level: "warn", time: T(8) }), now).level).toBe("warn");
    expect(pendingTimeout(make({ level: "warn", time: T(4) }), now).level).toBe("critical");
    const old = make({ level: "high", time: T(9) });
    expect(escalationHint(old, now).hinted).toBe(pendingTimeout(old, now).level !== "none");
  });

  it("watch/stable 不设阈值但给出时长；已处置不适用；触发未知明示不可统计", () => {
    const watch = pendingTimeout(make({ level: "watch", time: T(0) }), now);
    expect(watch.level).toBe("none");
    expect(watch.waitedMinutes).toBe(12 * 60);
    expect(watch.thresholdHours).toBeNull();
    expect(pendingTimeout(make({ status: "acknowledged", time: T(0) }), now).level).toBe("none");
    const unknown = pendingTimeout(make({ time: "" }), now);
    expect(unknown.level).toBe("unknown");
    expect(unknown.waitedMinutes).toBeNull();
    expect(unknown.reason).toContain("不可统计");
    expect(pendingTimeout(make({ time: T(13) }), now).level).toBe("unknown");
  });
});

describe("预警排序", () => {
  const alerts = [
    make({ id: "resolved-new", status: "resolved", time: T(11) }),
    make({ id: "pending-new", status: "pending", time: T(11) }),
    make({ id: "pending-old", status: "pending", level: "warn", time: T(6) }),
    make({ id: "pending-unknown", status: "pending", time: "" }),
    make({ id: "acked", status: "acknowledged", time: T(5) }),
  ];
  it("默认未处理最久在前，未知触发时间排未处理组末尾", () => {
    expect(sortAlerts(alerts, "pending-longest", now).map((a) => a.id)).toEqual([
      "pending-old", "pending-new", "pending-unknown", "acked", "resolved-new",
    ]);
  });
  it("可切换触发最新/最早/等级优先，未知时间始终最后", () => {
    expect(sortAlerts(alerts, "trigger-newest", now).map((a) => a.id)).toEqual([
      "pending-new", "resolved-new", "pending-old", "acked", "pending-unknown",
    ]);
    expect(sortAlerts(alerts, "trigger-oldest", now).map((a) => a.id)).toEqual([
      "acked", "pending-old", "pending-new", "resolved-new", "pending-unknown",
    ]);
    expect(sortAlerts(alerts, "level", now)[0].id).toBe("pending-new");
    expect(sortAlerts(alerts, "level", now).at(-1)?.id).toBe("pending-old");
  });
  it("不改动原数组", () => {
    const before = alerts.map((a) => a.id);
    sortAlerts(alerts, "level", now);
    expect(alerts.map((a) => a.id)).toEqual(before);
  });
});

describe("时长人话格式", () => {
  it("分钟/小时/天分档，null 不可统计", () => {
    expect(formatDurationMinutes(null)).toBe("不可统计");
    expect(formatDurationMinutes(0.5)).toBe("不足 1 分钟");
    expect(formatDurationMinutes(45)).toBe("45 分钟");
    expect(formatDurationMinutes(60)).toBe("1 小时");
    expect(formatDurationMinutes(135)).toBe("2 小时 15 分");
    expect(formatDurationMinutes(60 * 27)).toBe("1 天 3 小时");
  });
});
