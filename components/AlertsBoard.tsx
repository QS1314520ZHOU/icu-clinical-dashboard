"use client";

/**
 * 预警中心增强：生命周期筛选与计数（映射见 lib/alert-lifecycle.ts，
 * 不另造状态机）、分级/来源/患者筛选检索、触发依据/签收人/处置与
 * 升级记录/解除原因/审计记录展示、深链 ?patientId=&alertId= 定位高亮。
 * 处置操作保留现有持久化/后端回写（PATCH /api/alerts/[id]）。
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RiskBadge from "./RiskBadge";
import { AlertExplainInline } from "./AiFeaturesPanel";
import {
  ALERT_STATUS_LABEL, RISK_LABEL,
  type Alert, type AlertStatus, type RiskLevel,
} from "@/lib/types";
import { formatDateTime } from "./clinical-panels";
import { humanizeErrorText } from "@/lib/empty-state";
import { useHostAuthorization } from "./HostBridge";
import { HOST_GRANT_HEADER } from "@/lib/host-bridge";
import {
  ALERT_SORT_MODES, ALERT_TYPE_LABEL, LIFECYCLE_FILTERS, STATUS_TO_LIFECYCLE,
  alertSourceLabel, alertStageTimes, alertTimeliness, dispositionReason,
  escalationHint, formatDurationMinutes, lifecycleCounts, matchesLifecycle,
  pendingTimeout, sortAlerts,
  type AlertSortMode, type DurationSegmentStats, type LifecycleFilter,
} from "@/lib/alert-lifecycle";
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import type { FilterSpec } from "@/lib/filter-params";

const ACTIONS: { status: AlertStatus; label: string }[] = [
  { status: "acknowledged", label: "签收" },
  { status: "resolved", label: "解除" },
  { status: "ignored", label: "关闭（忽略）" },
];

/**
 * 多条件筛选（AND 组合）+ URL 同步。类型只有脓毒症/qSOFA 两类
 * （Alert.type 实际分类）；状态为四种持久化状态，与生命周期 chips
 * 同源可叠加；未处理时长只对 pending 分档（沿用 pendingTimeout 口径：
 * 触发时间未知/在截面之后为时长未知，已处理不进时长筛选）。
 * patient 参数与深链 patientId 并存：深链只作初值，用户改选后以
 * patient 为准，patientId/alertId 不被筛选同步改写。
 */
export function alertsFilterSpec(initialPatientId?: string | null): FilterSpec {
  return {
    life: {
      defaultValue: "all",
      allowed: LIFECYCLE_FILTERS.map((f) => f.value),
    },
    level: { defaultValue: "all", allowed: ["all", "high", "warn", "watch", "stable"] },
    type: { defaultValue: "all", allowed: ["all", "sepsis", "qsofa"] },
    status: {
      defaultValue: "all",
      allowed: ["all", "pending", "acknowledged", "resolved", "ignored"],
    },
    dur: {
      defaultValue: "all",
      allowed: ["all", "lt1", "1-4", "4-24", "gt24", "unknown"],
    },
    source: { defaultValue: "all" },
    patient: { defaultValue: initialPatientId ?? "all" },
    sort: {
      defaultValue: "pending-longest",
      allowed: ALERT_SORT_MODES.map((m) => m.value),
    },
  };
}

export const ALERT_DURATION_OPTIONS = [
  { value: "all", label: "全部时长" },
  { value: "lt1", label: "未处理 <1 小时" },
  { value: "1-4", label: "未处理 1–4 小时" },
  { value: "4-24", label: "未处理 4–24 小时" },
  { value: "gt24", label: "未处理 >24 小时" },
  { value: "unknown", label: "未处理时长未知" },
] as const;

function matchesDuration(alert: Alert, dur: string, now: Date): boolean {
  if (!dur || dur === "all") return true;
  if (alert.status !== "pending") return false;
  const waited = pendingTimeout(alert, now).waitedMinutes;
  if (dur === "unknown") return waited === null;
  if (waited === null) return false;
  const hours = waited / 60;
  if (dur === "lt1") return hours < 1;
  if (dur === "1-4") return hours >= 1 && hours < 4;
  if (dur === "4-24") return hours >= 4 && hours < 24;
  if (dur === "gt24") return hours >= 24;
  return true;
}

export function filterAlerts(
  alerts: Alert[], values: Record<string, string>, now: Date,
): Alert[] {
  const q = (values.q ?? "").trim();
  const filtered = alerts.filter((alert) => {
    if (!matchesLifecycle(alert, (values.life ?? "all") as LifecycleFilter, now)) {
      return false;
    }
    if (values.level && values.level !== "all" && alert.level !== values.level) {
      return false;
    }
    if (values.type && values.type !== "all" && alert.type !== values.type) {
      return false;
    }
    if (values.status && values.status !== "all" && alert.status !== values.status) {
      return false;
    }
    if (!matchesDuration(alert, values.dur ?? "all", now)) return false;
    if (values.source && values.source !== "all"
      && alertSourceLabel(alert) !== values.source) return false;
    if (values.patient && values.patient !== "all"
      && alert.patientId !== values.patient) return false;
    if (q) {
      const hay = `${alert.bed} ${alert.patientName} ${alert.title} ${alert.evidence.reason}`;
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortAlerts(filtered,
    (values.sort ?? "pending-longest") as AlertSortMode, now);
}

export default function AlertsBoard({
  initial, initialTotal, initialPatientId, initialAlertId, mode, asOfTime,
}: {
  initial: Alert[];
  /** 接口全量条数：初载截断（initial < total）时明示，不冒充全部 */
  initialTotal?: number;
  initialPatientId?: string | null;
  initialAlertId?: string | null;
  mode?: "demo" | "real";
  /** 截面时间（演示锚点截面/真实当前时间），待升级派生以此为 now */
  asOfTime?: string | null;
}) {
  const { grantToken } = useHostAuthorization();
  const [alerts, setAlerts] = useState<Alert[]>(initial);
  const spec = useMemo(
    () => alertsFilterSpec(initialPatientId), [initialPatientId]);
  const { values, set, reset, activeCount } = useFilterParams(spec);
  const lifecycle = values.life as LifecycleFilter;
  // 排序不是筛选：不计入筛选计数；深链患者初值也算已生效筛选
  const filterActive = activeCount
    - (values.sort !== "pending-longest" ? 1 : 0)
    + (initialPatientId && values.patient === initialPatientId ? 1 : 0);
  const resetFilters = () => {
    const sort = values.sort;
    reset();
    setSearchText("");
    set("patient", "all"); // 重置清掉深链患者初值，不只回默认
    if (sort !== "pending-longest") set("sort", sort);
  };
  // 检索词只存本地状态，永不入 URL
  const [searchText, setSearchText] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(initialAlertId ?? null);
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState<number>(
    initialTotal ?? initial.length);
  const highlightedRef = useRef<HTMLTableRowElement | null>(null);

  // 截面时间未知时不退回真实当前时间（演示/滞后截面会全误报超时）：
  // 以 epoch 派生使超时档位落 unknown，界面明示
  const asOfKnown = Boolean(asOfTime && Number.isFinite(new Date(asOfTime).getTime()));
  const now = useMemo(
    () => (asOfKnown ? new Date(asOfTime as string) : new Date(0)),
    [asOfKnown, asOfTime],
  );
  const counts = useMemo(() => lifecycleCounts(alerts, now), [alerts, now]);
  const timeliness = useMemo(() => alertTimeliness(alerts), [alerts]);
  const timeoutCounts = useMemo(() => {
    const result = { warn: 0, critical: 0, unknown: 0 };
    for (const alert of alerts) {
      const level = pendingTimeout(alert, now).level;
      if (level !== "none") result[level] += 1;
    }
    return result;
  }, [alerts, now]);
  const patients = useMemo(() => {
    const map = new Map<string, { id: string; bed: string | null; name: string | null }>();
    for (const alert of alerts) {
      if (!map.has(alert.patientId)) {
        map.set(alert.patientId, {
          id: alert.patientId, bed: alert.bed, name: alert.patientName,
        });
      }
    }
    const list = [...map.values()]
      .sort((a, b) => (a.bed ?? "").localeCompare(b.bed ?? ""));
    // URL/深链患者不在已加载列表时保留选项，结果为 0 可重置，不静默换人
    if (values.patient !== "all" && !list.some((p) => p.id === values.patient)) {
      list.push({ id: values.patient, bed: null, name: "不在已加载列表" });
    }
    return list;
  }, [alerts, values.patient]);
  const sources = useMemo(() => {
    const list = [...new Set(alerts.map(alertSourceLabel))];
    if (values.source !== "all" && !list.includes(values.source)) {
      list.push(values.source);
    }
    return list;
  }, [alerts, values.source]);
  const deepLinkMissing = initialAlertId
    && !alerts.some((a) => a.id === initialAlertId);

  const [refreshing, setRefreshing] = useState(false);
  const refreshSeq = useRef(0);
  const refreshAbort = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    // 序号+取消：旧刷新响应不得覆盖新列表/刚完成的处置
    const seq = ++refreshSeq.current;
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    setRefreshing(true);
    try {
      const res = await fetch("/api/alerts?size=100", {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        headers: grantToken ? { [HOST_GRANT_HEADER]: grantToken } : undefined,
      });
      const data = await res.json().catch(() => null);
      if (seq !== refreshSeq.current) return;
      if (!res.ok) {
        throw new Error(data?.error ?? `预警刷新失败（${res.status}）`);
      }
      if (!Array.isArray(data?.alerts)) {
        throw new Error("预警响应格式异常，已保留当前列表，请重试");
      }
      setAlerts(data.alerts);
      setTotalCount(typeof data.total === "number" ? data.total : data.alerts.length);
      setError(null);
    } catch (e) {
      if (seq !== refreshSeq.current) return;
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError(humanizeErrorText(
        e instanceof Error ? e.message : null,
        "预警刷新失败，已保留当前列表，请重试"));
    } finally {
      if (seq === refreshSeq.current) setRefreshing(false);
    }
  }, [grantToken]);
  // 初载数据已由页面装配传入，不再挂载即重拉同一接口；卸载取消在途刷新
  useEffect(() => () => {
    refreshSeq.current += 1;
    refreshAbort.current?.abort();
  }, []);

  useEffect(() => {
    if (initialAlertId && highlightedRef.current) {
      highlightedRef.current.scrollIntoView({ block: "center" });
    }
  }, [initialAlertId, alerts]);

  async function act(id: string, status: AlertStatus) {
    let reason: string | undefined;
    if (status === "resolved" || status === "ignored") {
      const label = status === "resolved" ? "解除" : "关闭（忽略）";
      const input = window.prompt(`确认${label}该预警？请填写处置原因（必填）：`, "");
      if (input === null) return;
      if (!input.trim()) { setError(`${label}预警必须填写处置原因`); return; }
      reason = input.trim();
    }
    setBusyIds((prev) => new Set(prev).add(id));
    setError(null);
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(grantToken ? { [HOST_GRANT_HEADER]: grantToken } : {}),
        },
        body: JSON.stringify({ status, reason }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `请求失败（${res.status}）`);
      }
      const updated = await res.json().catch(() => null) as Alert | null;
      if (!updated || typeof updated.id !== "string") {
        // 处置已提交但响应不可解析：不诱导重复处置，提示刷新确认
        refreshSeq.current += 1;
        setError("处置已提交，响应异常，请刷新确认状态，勿重复处置");
        return;
      }
      refreshSeq.current += 1; // 在途刷新快照作废，防打回旧状态
      setAlerts((prev) => prev.map((a) => (a.id === id ? updated : a)));
    } catch (e) {
      setError(humanizeErrorText(
        e instanceof Error ? e.message : null,
        "预警处置失败，请重试，仍失败请联系管理员"));
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev); next.delete(id); return next;
      });
    }
  }

  const visible = useMemo(
    () => filterAlerts(alerts, { ...values, q: searchText }, now),
    [alerts, values, searchText, now]);

  return (
    <div>
      <div className="panel mb-3 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {LIFECYCLE_FILTERS.map((filter) => (
            <button key={filter.value} type="button" title={filter.mapping}
              aria-pressed={lifecycle === filter.value} className={`chip-btn ${lifecycle === filter.value ? "active" : ""}`}
              onClick={() => set("life", filter.value)}>
              {filter.label} {counts[filter.value]}
            </button>
          ))}
        </div>
        <div className="pt-2">
          <FilterBar shown={visible.length} total={alerts.length} unit="条"
            activeCount={filterActive} onReset={resetFilters}>
            <FilterSelect label="级别" value={values.level}
              onChange={(v) => set("level", v)}
              options={[
                { value: "all", label: "全部等级" },
                ...(Object.keys(RISK_LABEL) as RiskLevel[])
                  .map((l) => ({ value: l, label: RISK_LABEL[l] })),
              ]} />
            <FilterSelect label="类型" value={values.type}
              onChange={(v) => set("type", v)}
              options={[
                { value: "all", label: "全部类型" },
                ...(Object.keys(ALERT_TYPE_LABEL) as Alert["type"][])
                  .map((t) => ({ value: t, label: ALERT_TYPE_LABEL[t] })),
              ]} />
            <FilterSelect label="状态" value={values.status}
              onChange={(v) => set("status", v)}
              options={[
                { value: "all", label: "全部状态" },
                ...(Object.keys(STATUS_TO_LIFECYCLE) as AlertStatus[])
                  .map((st) => ({ value: st, label: STATUS_TO_LIFECYCLE[st] })),
              ]} />
            <FilterSelect label="未处理时长" value={values.dur}
              onChange={(v) => set("dur", v)}
              options={ALERT_DURATION_OPTIONS} />
            <FilterSelect label="来源" value={values.source}
              onChange={(v) => set("source", v)}
              options={[
                { value: "all", label: "全部来源" },
                ...sources.map((src) => ({ value: src, label: src })),
              ]} />
            <FilterSelect label="患者" value={values.patient}
              onChange={(v) => set("patient", v)}
              options={[
                { value: "all", label: "全部患者" },
                ...patients.map((pt) => ({
                  value: pt.id,
                  label: `${pt.bed || "床位未知"} ${pt.name || "未命名"}`,
                })),
              ]} />
            <FilterSelect label="排序" value={values.sort}
              onChange={(v) => set("sort", v)}
              options={ALERT_SORT_MODES} />
            <input type="search" maxLength={100} value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="检索床位/姓名/预警/证据" aria-label="检索预警" />
            <button type="button" className="btn btn-quiet" disabled={refreshing}
              onClick={() => void refresh()}>
              {refreshing ? "刷新中…" : "刷新"}
            </button>
            {totalCount > alerts.length && (
              <span className="text-[12px] text-host-muted">
                {`共 ${totalCount} 条，本页仅加载前 ${alerts.length} 条`}
              </span>
            )}
            {error && <span role="alert" className="text-[13px] font-semibold text-risk-high">{error}</span>}
          </FilterBar>
        </div>
        {totalCount > alerts.length && (
          <p className="pt-2 text-[13px] text-risk-warn">
            预警列表已截断：共 {totalCount} 条，本页仅加载前 {alerts.length} 条，
            计数与时效按已加载预警统计，未加载预警不在此列。
          </p>
        )}
        {!asOfKnown && (
          <p className="pt-2 text-[13px] text-risk-warn">
            数据截面时间未知，待处理时长与超时档位不可统计，不按当前时间推算。
          </p>
        )}
        {deepLinkMissing && (
          <p className="pt-2 text-[13px] text-risk-warn">
            链接中的预警不在当前已加载列表中{totalCount > alerts.length
              ? "（列表已截断，可能在未加载部分）" : ""}，请用筛选查找。
          </p>
        )}
      </div>

      <div className="panel mb-3 px-4 py-2.5 text-[13px] leading-6">
        <div className="flex flex-wrap gap-x-8 gap-y-1">
          <SegmentStat label="触发→确认/处理" seg={timeliness.triggerToHandling}
            notReachedLabel="未处理" />
          <SegmentStat label="确认→解除" seg={timeliness.handlingToResolved}
            notReachedLabel="未解除" />
          <span>
            未处理超时：
            <span className="text-risk-warn">橙档 {timeoutCounts.warn} 条</span>
            {" · "}
            <span className="font-semibold text-risk-high">红档 {timeoutCounts.critical} 条</span>
            {timeoutCounts.unknown > 0 && (
              <span className="text-host-muted">
                {" · "}触发时间未知 {timeoutCounts.unknown} 条（时长不可统计）
              </span>
            )}
          </span>
        </div>
        <p className="text-[12px] text-host-muted">
          时效按当前加载的全部 {timeliness.total} 条预警统计；超时阈值：高风险超 1 小时橙、2 小时红，警告超 4 小时橙、8 小时红（待临床确认）
        </p>
      </div>

      <section className="panel">
        <div className="scroll-box max-h-[540px] overflow-x-auto" tabIndex={0} role="region"
          aria-label={`预警列表，共 ${visible.length} 条，可滚动`}>
          <table className="data-table">
            <thead>
              <tr>
                <th>等级</th><th>床位 / 患者</th><th>预警 / 来源</th><th>触发</th>
                <th>触发依据</th><th>状态 / 签收人</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((alert) => {
                const hint = escalationHint(alert, now);
                const timeout = pendingTimeout(alert, now);
                const highlighted = alert.id === initialAlertId;
                const expanded = expandedId === alert.id;
                return [
                  <tr key={alert.id}
                    ref={highlighted ? highlightedRef : undefined}
                    className={highlighted ? "bg-[#e8f1fd]" : ""}>
                    <td className="w-[76px]">
                      <RiskBadge level={alert.level} />
                      {timeout.level === "critical" ? (
                        <span className="mt-1 block whitespace-nowrap text-[12px] font-semibold text-risk-high">
                          超时未处理
                        </span>
                      ) : timeout.level === "warn" ? (
                        <span className="mt-1 block whitespace-nowrap text-[12px] text-risk-warn">
                          待升级
                        </span>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="font-semibold tabular-nums">{alert.bed || "床位未知"}</span>
                      <Link prefetch={false} href={`/patients/${encodeURIComponent(alert.patientId)}`}
                        className="ml-2 text-host-blue hover:underline">
                        {alert.patientName || "未命名"}
                      </Link>
                    </td>
                    <td className="min-w-[180px]">
                      <span className="font-semibold">{alert.title}</span>
                      <span className="block text-[12px] leading-5 text-host-muted">
                        {alertSourceLabel(alert)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">
                      {alert.time
                        ? formatDateTime(alert.time)
                        : "触发时间未知"}
                      {alert.escalatedHour !== null && alert.escalatedHour !== undefined && (
                        <span className="block text-[12px] text-risk-warn">
                          已升级（第 {Math.round(alert.escalatedHour)}h）
                        </span>
                      )}
                      {alert.status === "pending" && (
                        timeout.waitedMinutes !== null ? (
                          <span className={`block text-[12px] ${
                            timeout.level === "critical"
                              ? "font-semibold text-risk-high"
                              : timeout.level === "warn"
                                ? "text-risk-warn" : "text-host-muted"}`}>
                            未处理 {formatDurationMinutes(timeout.waitedMinutes)}
                            {timeout.level !== "none" && timeout.thresholdHours !== null
                              ? `（阈值 ${timeout.thresholdHours} 小时）` : ""}
                          </span>
                        ) : (
                          <span className="block text-[12px] text-risk-warn">
                            未处理时长不可统计
                          </span>
                        )
                      )}
                    </td>
                    <td className="max-w-[400px]">
                      <span className={evidenceId === alert.id ? "" : "line-clamp-2"}>
                        {alert.evidence.reason || "证据缺失"}
                      </span>
                      {evidenceId === alert.id && (
                        <span className="block pt-0.5 text-[12px] text-host-muted tabular-nums">
                          SOFA {alert.evidence.baselineSofa ?? "缺失"} → {alert.evidence.currentSofa ?? "缺失"}
                          {alert.evidence.lactate !== null && alert.evidence.lactate !== undefined && Number.isFinite(alert.evidence.lactate) && ` · 乳酸 ${alert.evidence.lactate.toFixed(1)} mmol/L`}
                          {alert.evidence.map !== null && alert.evidence.map !== undefined && Number.isFinite(alert.evidence.map) && ` · MAP ${Math.round(alert.evidence.map)} mmHg`}
                          {alert.evidence.qsofa !== null && ` · qSOFA ${alert.evidence.qsofa}`}
                          {alert.evidence.missing.length > 0 && ` · 缺失：${alert.evidence.missing.join("、")}`}
                        </span>
                      )}
                      <button
                        type="button" className="btn-text !px-0 !py-0 text-[12px] text-host-blue"
                        onClick={() => setEvidenceId(evidenceId === alert.id ? null : alert.id)}
                      >
                        {evidenceId === alert.id ? "收起依据" : "展开依据"}
                      </button>
                    </td>
                    <td className="whitespace-nowrap">
                      <span className={alert.status === "pending" ? "text-risk-warn" : ""}>
                        {STATUS_TO_LIFECYCLE[alert.status]}
                      </span>
                      {alert.handledBy && (
                        <span className="block text-[12px] leading-5 text-host-muted">
                          {alert.handledBy}
                          {alert.handledAt
                            ? ` · ${formatDateTime(alert.handledAt)}`
                            : ""}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      {/* 操作收敛：签收为主操作（高风险实心、其余描边），
                          解除描边，关闭/审计文字按钮 */}
                      <div className="flex flex-nowrap items-center gap-1.5">
                        {ACTIONS.filter((a) => a.status !== alert.status).map((action) => (
                          <button key={action.status} type="button"
                            className={
                              action.status === "acknowledged"
                                ? alert.level === "high" ? "btn" : "btn btn-ghost"
                                : action.status === "resolved" ? "btn btn-quiet" : "btn-text"
                            }
                            disabled={busyIds.has(alert.id)}
                            onClick={() => act(alert.id, action.status)}>
                            {action.status === "ignored" ? "关闭" : action.label}
                          </button>
                        ))}
                        {alert.status !== "pending" && (
                          <button type="button" className="btn btn-quiet"
                            disabled={busyIds.has(alert.id)}
                            onClick={() => act(alert.id, "pending")}>
                            重开
                          </button>
                        )}
                        <button type="button" className="btn-text"
                          onClick={() => setExpandedId(expanded ? null : alert.id)}>
                          {expanded ? "收起" : "审计"}
                        </button>
                      </div>
                    </td>
                  </tr>,
                  expanded ? (
                    <tr key={`${alert.id}-audit`} className="bg-[#f7fafd]">
                      <td colSpan={7} className="px-4 py-3 text-[13px] leading-6">
                        <div>
                          <strong>解除/处置原因：</strong>{dispositionReason(alert)}
                        </div>
                        <div>
                          <strong>待升级：</strong>{hint.reason}
                        </div>
                        <div>
                          <strong>时效：</strong>{stageDurationText(alert)}
                        </div>
                        <AlertExplainInline
                          patientId={alert.patientId}
                          stayId={alert.stayId ?? undefined}
                          alertId={alert.id}
                        />
                        <div className="pt-1 font-semibold">处置/升级/审计记录</div>
                        {(alert.history?.length ?? 0) > 0 ? (
                          <ol className="list-decimal pl-5">
                            {alert.history!.map((entry, idx) => (
                              <li key={idx}>
                                <span className="tabular-nums text-host-muted">
                                  {entry.time
                                    ? formatDateTime(entry.time)
                                    : "时间未知"}
                                </span>
                                {" "}
                                {entry.kind === "triggered" ? "触发"
                                  : entry.kind === "escalated" ? "等级升级" : "状态处置"}
                                （{RISK_LABEL[entry.level]}）
                                {entry.fromStatus && entry.toStatus
                                  ? ` ${ALERT_STATUS_LABEL[entry.fromStatus]} → ${ALERT_STATUS_LABEL[entry.toStatus]}` : ""}
                                {entry.actor ? `，操作者 ${entry.actor}` : ""}
                                ：{entry.reason || "无原因记录"}
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <p className="text-host-muted">
                            无审计记录
                          </p>
                        )}
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
        {visible.length === 0 && (
          <p className="px-4 py-10 text-center text-host-muted">该筛选下暂无预警</p>
        )}
      </section>
    </div>
  );
}

function SegmentStat({ label, seg, notReachedLabel }: {
  label: string; seg: DurationSegmentStats; notReachedLabel: string;
}) {
  const excluded = [
    seg.missingTimestampCount > 0
      ? `${seg.missingTimestampCount} 条无可用时间戳不可统计` : null,
    seg.notReachedCount > 0 ? `${seg.notReachedCount} 条${notReachedLabel}` : null,
  ].filter(Boolean).join("，");
  if (seg.sampleCount === 0) {
    return (
      <span>
        {label}：<span className="text-host-muted">无可用时间戳样本，不可统计</span>
        {excluded && <span className="text-host-muted">（{excluded}）</span>}
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      {label}：平均 {formatDurationMinutes(seg.meanMinutes)}
      {" · "}中位 {formatDurationMinutes(seg.medianMinutes)}
      {" · "}最长 {formatDurationMinutes(seg.maxMinutes)}
      <span className="text-host-muted">
        （样本 {seg.sampleCount} 条{excluded ? `；${excluded}` : ""}）
      </span>
    </span>
  );
}

/** 单条预警阶段时长；任一端时刻缺失明示不可统计，不推算 */
function stageDurationText(alert: Alert): string {
  const t = alertStageTimes(alert);
  const seg = (from: number | null, to: number | null) =>
    from !== null && to !== null && to >= from
      ? formatDurationMinutes((to - from) / 60_000)
      : "不可统计";
  return `触发→确认/处理 ${seg(t.triggeredAt, t.firstHandledAt)}；确认→解除 ${seg(t.acknowledgedAt, t.resolvedAt)}`;
}
