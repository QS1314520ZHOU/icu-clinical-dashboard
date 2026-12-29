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

/**
 * 全流程时效统计与未处理超时（预警闭环补缺）。
 *
 * 时间戳来源口径（只用真实记录，不推算、不编造）：
 * - 触发时刻：alert.time；无效时回退 history 中最早一条 triggered 记录，
 *   两者皆无 → 触发时刻未知，该条不进任何时长统计。
 * - 确认/处理时刻：history 状态记录中首次进入 acknowledged/resolved/ignored
 *   的时刻（直接解除/关闭也算首次处理）；无 history 时，仅当当前状态为
 *   acknowledged 才可用 handledAt 作为确认时刻（handledAt 是最近一次处置
 *   时刻，状态为 resolved/ignored 时它对应解除/关闭而非确认，不得冒充）。
 * - 解除时刻：history 中最近一条进入 resolved 的时刻；无 history 且当前
 *   状态为 resolved 时用 handledAt。ignored 是关闭而非解除，不进
 *   「处理→解除」统计。
 * - 任一端时刻缺失、或时长为负（时间戳互相矛盾）→ 该样本不可统计，
 *   计入 missingTimestampCount 并在页面明示，不按 0、不按正常处理。
 */
export interface AlertStageTimes {
  triggeredAt: number | null;
  /** 首次确认/处理（含直接解除/关闭） */
  firstHandledAt: number | null;
  /** 首次签收确认；直接解除/关闭而未签收者为 null */
  acknowledgedAt: number | null;
  resolvedAt: number | null;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function alertStageTimes(alert: Alert): AlertStageTimes {
  const history = [...(alert.history ?? [])]
    .map((h) => ({ ...h, ms: parseTime(h.time) }))
    .filter((h) => h.ms !== null)
    .sort((a, b) => (a.ms as number) - (b.ms as number));

  const triggeredAt = parseTime(alert.time)
    ?? history.find((h) => h.kind === "triggered")?.ms
    ?? null;

  const statusEntries = history.filter((h) => h.kind === "status" && h.toStatus);
  const firstHandled = statusEntries.find(
    (h) => h.toStatus === "acknowledged" || h.toStatus === "resolved" || h.toStatus === "ignored",
  );
  const firstAck = statusEntries.find((h) => h.toStatus === "acknowledged");
  const resolvedEntries = statusEntries.filter((h) => h.toStatus === "resolved");
  const lastResolved = resolvedEntries[resolvedEntries.length - 1];

  const handledAt = parseTime(alert.handledAt);
  const acknowledgedAt = firstAck?.ms
    ?? (alert.status === "acknowledged" ? handledAt : null);
  const resolvedAt = lastResolved?.ms
    ?? (alert.status === "resolved" ? handledAt : null);
  const firstHandledAt = firstHandled?.ms
    ?? (alert.status !== "pending" ? handledAt : null);

  return { triggeredAt, firstHandledAt, acknowledgedAt, resolvedAt };
}

export interface DurationSegmentStats {
  /** 有完整时间戳、进入统计的样本数 */
  sampleCount: number;
  meanMinutes: number | null;
  medianMinutes: number | null;
  maxMinutes: number | null;
  /** 已进入该阶段但时间戳缺失/矛盾、不可统计的条数 */
  missingTimestampCount: number;
  /** 尚未进入该阶段（如未处理、未解除）的条数 */
  notReachedCount: number;
}

export interface AlertTimeliness {
  total: number;
  /** 触发 → 首次确认/处理 */
  triggerToHandling: DurationSegmentStats;
  /** 签收确认 → 解除（直接解除未签收者无确认时刻，计入不可统计） */
  handlingToResolved: DurationSegmentStats;
}

function segmentStats(
  durationsMinutes: number[], missingTimestampCount: number, notReachedCount: number,
): DurationSegmentStats {
  if (durationsMinutes.length === 0) {
    return {
      sampleCount: 0, meanMinutes: null, medianMinutes: null, maxMinutes: null,
      missingTimestampCount, notReachedCount,
    };
  }
  const sorted = [...durationsMinutes].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
  return {
    sampleCount: sorted.length,
    meanMinutes: Number(mean.toFixed(1)),
    medianMinutes: Number(median.toFixed(1)),
    maxMinutes: Number(sorted[sorted.length - 1].toFixed(1)),
    missingTimestampCount,
    notReachedCount,
  };
}

export function alertTimeliness(alerts: Alert[]): AlertTimeliness {
  const seg1: number[] = [];
  const seg2: number[] = [];
  let seg1Missing = 0; let seg1NotReached = 0;
  let seg2Missing = 0; let seg2NotReached = 0;

  for (const alert of alerts) {
    const t = alertStageTimes(alert);
    if (alert.status === "pending") {
      seg1NotReached += 1;
    } else if (t.triggeredAt === null || t.firstHandledAt === null
      || t.firstHandledAt < t.triggeredAt) {
      seg1Missing += 1;
    } else {
      seg1.push((t.firstHandledAt - t.triggeredAt) / 60_000);
    }

    if (alert.status !== "resolved") {
      seg2NotReached += 1;
    } else if (t.acknowledgedAt === null || t.resolvedAt === null
      || t.resolvedAt < t.acknowledgedAt) {
      seg2Missing += 1;
    } else {
      seg2.push((t.resolvedAt - t.acknowledgedAt) / 60_000);
    }
  }

  return {
    total: alerts.length,
    triggerToHandling: segmentStats(seg1, seg1Missing, seg1NotReached),
    handlingToResolved: segmentStats(seg2, seg2Missing, seg2NotReached),
  };
}

/**
 * 未处理超时分档。橙色阈值沿用既有待升级派生口径
 * （ESCALATION_HINT_HOURS：high 1h、warn 4h，watch/stable 不设）；
 * 红色档为橙色阈值的 2 倍（high 2h、warn 8h）——此倍数为本页定版，
 * 待临床确认后可调整，调整只改 PENDING_TIMEOUT_RED_MULTIPLIER。
 */
export const PENDING_TIMEOUT_RED_MULTIPLIER = 2;

export type PendingTimeoutLevel = "none" | "warn" | "critical" | "unknown";

export interface PendingTimeout {
  level: PendingTimeoutLevel;
  /** 未处理时长（分钟）；非 pending 或触发时间未知/在截面之后为 null */
  waitedMinutes: number | null;
  /** 橙色阈值（小时）；该等级不设阈值为 null */
  thresholdHours: number | null;
  reason: string;
}

export function pendingTimeout(alert: Alert, now: Date): PendingTimeout {
  if (alert.status !== "pending") {
    return { level: "none", waitedMinutes: null, thresholdHours: null, reason: "已确认/已处置，不适用未处理超时" };
  }
  const thresholdHours = ESCALATION_HINT_HOURS[alert.level] ?? null;
  const { triggeredAt } = alertStageTimes(alert);
  if (triggeredAt === null || triggeredAt > now.getTime()) {
    return {
      level: "unknown", waitedMinutes: null, thresholdHours,
      reason: "触发时间未知，未处理时长不可统计",
    };
  }
  const waitedMinutes = (now.getTime() - triggeredAt) / 60_000;
  if (thresholdHours === null) {
    return {
      level: "none", waitedMinutes, thresholdHours,
      reason: "关注/稳定等级不设超时阈值",
    };
  }
  const waitedHours = waitedMinutes / 60;
  if (waitedHours >= thresholdHours * PENDING_TIMEOUT_RED_MULTIPLIER) {
    return {
      level: "critical", waitedMinutes, thresholdHours,
      reason: `未处理已超 ${thresholdHours * PENDING_TIMEOUT_RED_MULTIPLIER} 小时（红色档，阈值待临床确认）`,
    };
  }
  if (waitedHours >= thresholdHours) {
    return {
      level: "warn", waitedMinutes, thresholdHours,
      reason: `未处理已超 ${thresholdHours} 小时（橙色档）`,
    };
  }
  return {
    level: "none", waitedMinutes, thresholdHours,
    reason: `未处理未达 ${thresholdHours} 小时阈值`,
  };
}

export type AlertSortMode =
  | "pending-longest" | "trigger-newest" | "trigger-oldest" | "level";

export const ALERT_SORT_MODES: { value: AlertSortMode; label: string }[] = [
  { value: "pending-longest", label: "未处理最久在前" },
  { value: "trigger-newest", label: "触发最新在前" },
  { value: "trigger-oldest", label: "触发最早在前" },
  { value: "level", label: "等级优先" },
];

const LEVEL_ORDER: Record<RiskLevel, number> = {
  high: 0, warn: 1, watch: 2, stable: 3,
};

/** 未处理在前、处理中次之、已解除/关闭最后；同组内未处理最久在前 */
function pendingLongestCompare(a: Alert, b: Alert): number {
  const group = (s: AlertStatus) => (s === "pending" ? 0 : s === "acknowledged" ? 1 : 2);
  const byGroup = group(a.status) - group(b.status);
  if (byGroup !== 0) return byGroup;
  const ta = alertStageTimes(a).triggeredAt;
  const tb = alertStageTimes(b).triggeredAt;
  if (a.status === "pending") {
    // 触发时间未知者无法按时长排名，排在已知时长之后（页面明示不可统计）
    if (ta === null && tb === null) return a.id.localeCompare(b.id);
    if (ta === null) return 1;
    if (tb === null) return -1;
    if (ta !== tb) return ta - tb; // 触发越早 = 未处理越久
  } else {
    if (ta === null && tb === null) return a.id.localeCompare(b.id);
    if (ta === null) return 1;
    if (tb === null) return -1;
    if (ta !== tb) return tb - ta; // 已处置组内触发最新在前
  }
  return a.id.localeCompare(b.id);
}

export function sortAlerts(alerts: Alert[], mode: AlertSortMode, now: Date): Alert[] {
  void now; // 未处理时长排序只看触发先后，与截面时刻无关；保留参数与超时判定同签名
  const sorted = [...alerts];
  switch (mode) {
    case "pending-longest":
      sorted.sort((a, b) => pendingLongestCompare(a, b));
      break;
    case "level":
      sorted.sort((a, b) => (LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
        || pendingLongestCompare(a, b));
      break;
    case "trigger-newest":
    case "trigger-oldest": {
      const dir = mode === "trigger-newest" ? -1 : 1;
      sorted.sort((a, b) => {
        const ta = alertStageTimes(a).triggeredAt;
        const tb = alertStageTimes(b).triggeredAt;
        if (ta === null && tb === null) return a.id.localeCompare(b.id);
        if (ta === null) return 1;
        if (tb === null) return -1;
        return dir * (ta - tb) || a.id.localeCompare(b.id);
      });
      break;
    }
  }
  return sorted;
}

/** 时长人话格式：分钟级 / 小时+分钟 / 天+小时，不出原始分钟小数 */
export function formatDurationMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "不可统计";
  if (minutes < 1) return "不足 1 分钟";
  const total = Math.round(minutes);
  if (total < 60) return `${total} 分钟`;
  const hours = Math.floor(total / 60);
  const restMinutes = total % 60;
  if (hours < 24) return restMinutes ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} 天 ${restHours} 小时` : `${days} 天`;
}

/**
 * 预警处置状态机（服务端强制，演示文件/Mongo/Java 路径共用口径）：
 * - pending → acknowledged / resolved / ignored；
 * - acknowledged → resolved / ignored（签收后不得退回未处理，
 *   与 Java 后端不支持重开一致）；
 * - resolved / ignored 为终态，不得再流转（重开须后端新预警）；
 * - 同状态重复提交为幂等，不追加审计。
 */
export const ALERT_TRANSITIONS: Record<AlertStatus, AlertStatus[]> = {
  pending: ["pending", "acknowledged", "resolved", "ignored"],
  acknowledged: ["acknowledged", "resolved", "ignored"],
  resolved: ["resolved"],
  ignored: ["ignored"],
};

export function canTransitionAlert(from: AlertStatus, to: AlertStatus): boolean {
  return ALERT_TRANSITIONS[from].includes(to);
}

export class AlertTransitionError extends Error {
  readonly code = "alert_transition_invalid";
  constructor(from: AlertStatus, to: AlertStatus) {
    super(`预警状态不允许从「${STATUS_TO_LIFECYCLE[from]}」流转到「${STATUS_TO_LIFECYCLE[to]}」`);
    this.name = "AlertTransitionError";
  }
}

export function assertAlertTransition(from: AlertStatus, to: AlertStatus): void {
  if (!canTransitionAlert(from, to)) throw new AlertTransitionError(from, to);
}
