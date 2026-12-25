/**
 * 预警生命周期视图映射（预警中心增强）。
 *
 * 状态机口径（不另造，对齐既有实现与审计结论）：
 * - 本系统持久化状态只有四种（lib/types.ts AlertStatus）：
 *   pending / acknowledged / resolved / ignored。
 * - Java 后端（icu-sepsis-intelligence）预警复核动作与状态映射见
 *   lib/adapters/mapping.ts mapSepsisJavaAlerts 与 adapters/index.ts
 *   updateAlertStatus：pending/deferred→pending、acknowledged→acknowledged、
 *   confirmed/closed→resolved、rejected→ignored；
 *   处置动作 acknowledge / confirm / false_positive。
 * - critical-care-alert-platform 生命周期仅借口径（审计结论：继续独立、
 *   只移植口径不接入，见 docs/SIX_REPOSITORY_ARCHITECTURE_AUDIT.md §5），
 *   本页的「待签收/已签收/处理中/待升级/已解除/已关闭」是视图筛选口径，
 *   映射关系如下，凡无数据来源的状态诚实标注，不造数据：
 *
 *   待签收   = pending（未处理）
 *   已签收   = acknowledged（已确认/已签收，尚在处理）
 *   处理中   = acknowledged（与已签收同源：后端无独立「处理中」状态，
 *              签收后未解除即视为处理中，页面明示同源）
 *   待升级   = 无后端状态来源；仅派生提示：pending 且等级 high/warn 且
 *              触发后超过阈值时长仍未签收（演示与真实均按此派生口径，
 *              页面标注「派生提示，非后端状态」）
 *   已解除   = resolved（已处置/已确认解除）
 *   已关闭   = ignored（已忽略关闭；Java rejected 映射至此，
 *              closed 在映射层并入 resolved，无法单独区分，页面明示）
 */
import type { Alert, AlertStatus, RiskLevel } from "./types";

export type LifecycleFilter =
  | "all" | "awaiting-sign" | "signed" | "in-progress"
  | "escalation-hint" | "resolved" | "closed";

export const LIFECYCLE_FILTERS: {
  value: LifecycleFilter; label: string; mapping: string;
}[] = [
  { value: "all", label: "全部", mapping: "全部预警" },
  { value: "awaiting-sign", label: "待签收", mapping: "pending（未处理）" },
  { value: "signed", label: "已签收", mapping: "acknowledged（已确认）" },
  { value: "in-progress", label: "处理中", mapping: "acknowledged（签收后未解除；后端无独立处理中状态，与已签收同源）" },
  { value: "escalation-hint", label: "待升级提示", mapping: "派生提示：pending + high/warn + 超时未签收（非后端状态）" },
  { value: "resolved", label: "已解除", mapping: "resolved（已处置；Java confirmed/closed 映射至此）" },
  { value: "closed", label: "已关闭", mapping: "ignored（已忽略；Java rejected 映射至此）" },
];

/** 待升级派生阈值（小时）：high 超 1h、warn 超 4h 未签收提示升级 */
export const ESCALATION_HINT_HOURS: Partial<Record<RiskLevel, number>> = {
  high: 1,
  warn: 4,
};

export interface EscalationHint {
  hinted: boolean;
  /** 触发后已等待小时数；触发时间未知为 null */
  waitedHours: number | null;
  reason: string;
}

/**
 * 待升级派生提示：只看等级 + 未签收时长，不冒充后端升级状态。
 * now 由调用方注入（演示截面时间/真实当前时间），便于测试。
 */
export function escalationHint(alert: Alert, now: Date): EscalationHint {
  if (alert.status !== "pending") {
    return { hinted: false, waitedHours: null, reason: "已签收/已处置，不适用待升级提示" };
  }
  const threshold = ESCALATION_HINT_HOURS[alert.level];
  if (threshold === undefined) {
    return { hinted: false, waitedHours: null, reason: "关注/稳定等级不设待升级提示" };
  }
  const triggeredAt = alert.time ? new Date(alert.time).getTime() : NaN;
  if (!Number.isFinite(triggeredAt)) {
    return { hinted: false, waitedHours: null, reason: "触发时间未知，无法派生待升级提示" };
  }
  const waitedHours = (now.getTime() - triggeredAt) / 3600_000;
  if (waitedHours < 0) {
    return { hinted: false, waitedHours: null, reason: "触发时间在截面之后，不派生" };
  }
  const hinted = waitedHours >= threshold;
  return {
    hinted,
    waitedHours: Number(waitedHours.toFixed(1)),
    reason: hinted
      ? `${alert.level === "high" ? "高风险" : "警告"}预警触发后 ${waitedHours.toFixed(1)} 小时仍未签收（阈值 ${threshold} 小时，派生提示）`
      : `未签收 ${waitedHours.toFixed(1)} 小时，未达 ${threshold} 小时提示阈值`,
  };
}

export function matchesLifecycle(
  alert: Alert, filter: LifecycleFilter, now: Date,
): boolean {
  switch (filter) {
    case "all": return true;
    case "awaiting-sign": return alert.status === "pending";
    case "signed":
    case "in-progress": return alert.status === "acknowledged";
    case "escalation-hint": return escalationHint(alert, now).hinted;
    case "resolved": return alert.status === "resolved";
    case "closed": return alert.status === "ignored";
  }
}

export function lifecycleCounts(
  alerts: Alert[], now: Date,
): Record<LifecycleFilter, number> {
  const counts = Object.fromEntries(
    LIFECYCLE_FILTERS.map((f) => [f.value, 0]),
  ) as Record<LifecycleFilter, number>;
  for (const alert of alerts) {
    for (const f of LIFECYCLE_FILTERS) {
      if (matchesLifecycle(alert, f.value, now)) counts[f.value] += 1;
    }
  }
  return counts;
}

/** 预警来源口径：类型 + 证据窗，区分本地规则与 Java 后端权威 */
export function alertSourceLabel(alert: Alert): string {
  if (alert.evidence.window.includes("Java")) return "Java 后端（权威）";
  return alert.type === "sepsis" ? "本地脓毒症规则" : "本地 qSOFA 规则";
}

export const ALERT_TYPE_LABEL: Record<Alert["type"], string> = {
  sepsis: "脓毒症",
  qsofa: "qSOFA",
};

/** 解除/关闭原因：取最近一条状态变更审计；无记录明说，不编造 */
export function dispositionReason(alert: Alert): string {
  const statusEntries = (alert.history ?? []).filter((h) => h.kind === "status");
  const last = statusEntries[statusEntries.length - 1];
  if (alert.status === "resolved" || alert.status === "ignored") {
    if (last) return last.reason;
    return alert.handledBy
      ? `由 ${alert.handledBy} 处置（无详细原因记录）`
      : "无解除/关闭原因记录";
  }
  if (alert.status === "acknowledged") {
    return last ? last.reason : "已签收，处理中（无详细记录）";
  }
  return "待签收，尚无处置记录";
}

export const STATUS_TO_LIFECYCLE: Record<AlertStatus, string> = {
  pending: "待签收",
  acknowledged: "已签收 / 处理中",
  resolved: "已解除",
  ignored: "已关闭",
};
