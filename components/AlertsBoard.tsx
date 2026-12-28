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
  ALERT_SORT_MODES, LIFECYCLE_FILTERS, STATUS_TO_LIFECYCLE,
  alertSourceLabel, alertStageTimes, alertTimeliness, dispositionReason,
  escalationHint, formatDurationMinutes, lifecycleCounts, matchesLifecycle,
  pendingTimeout, sortAlerts,
  type AlertSortMode, type DurationSegmentStats, type LifecycleFilter,
} from "@/lib/alert-lifecycle";

const ACTIONS: { status: AlertStatus; label: string }[] = [
  { status: "acknowledged", label: "签收" },
  { status: "resolved", label: "解除" },
  { status: "ignored", label: "关闭（忽略）" },
];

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
  const [lifecycle, setLifecycle] = useState<LifecycleFilter>("all");
  const [level, setLevel] = useState<string>("all");
  const [source, setSource] = useState<string>("all");
  const [patientId, setPatientId] = useState<string>(initialPatientId ?? "all");
  const [search, setSearch] = useState("");
  const [sortMode, setSortMode] = useState<AlertSortMode>("pending-longest");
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
    return [...map.values()].sort((a, b) => (a.bed ?? "").localeCompare(b.bed ?? ""));
  }, [alerts]);
  const sources = useMemo(
    () => [...new Set(alerts.map(alertSourceLabel))],
    [alerts],
  );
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

  const visible = useMemo(() => sortAlerts(alerts.filter((alert) => {
    if (!matchesLifecycle(alert, lifecycle, now)) return false;
    if (level !== "all" && alert.level !== level) return false;
    if (source !== "all" && alertSourceLabel(alert) !== source) return false;
    if (patientId !== "all" && alert.patientId !== patientId) return false;
    if (search.trim()) {
      const hay = `${alert.bed} ${alert.patientName} ${alert.title} ${alert.evidence.reason}`;
      if (!hay.includes(search.trim())) return false;
    }
    return true;
  }), sortMode, now),
  [alerts, lifecycle, level, source, patientId, search, sortMode, now]);

  return (
    <div>
      <div className="panel mb-3 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {LIFECYCLE_FILTERS.map((filter) => (
            <button key={filter.value} type="button" title={filter.mapping}
              aria-pressed={lifecycle === filter.value} className={`chip-btn ${lifecycle === filter.value ? "active" : ""}`}
              onClick={() => setLifecycle(filter.value)}>
              {filter.label} {counts[filter.value]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
          <label className="text-[13px] text-host-muted">
            分级
            <select className="ml-2" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="all">全部等级</option>
              {(Object.keys(RISK_LABEL) as RiskLevel[]).map((l) => (
                <option key={l} value={l}>{RISK_LABEL[l]}</option>
              ))}
            </select>
          </label>
          <label className="text-[13px] text-host-muted">
            来源
            <select className="ml-2" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="all">全部来源</option>
              {sources.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="text-[13px] text-host-muted">
            患者
            <select className="ml-2" value={patientId}
              onChange={(e) => setPatientId(e.target.value)}>
              <option value="all">全部患者</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.bed || "床位未知"} {p.name || "未命名"}</option>
              ))}
            </select>
          </label>
          <label className="text-[13px] text-host-muted">
            排序
            <select className="ml-2" value={sortMode}
              onChange={(e) => setSortMode(e.target.value as AlertSortMode)}>
              {ALERT_SORT_MODES.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </label>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="检索床位/姓名/预警/证据" aria-label="检索预警" />
          {(patientId !== "all" || lifecycle !== "all" || level !== "all" || source !== "all" || search) && (
            <button type="button" className="btn btn-ghost" onClick={() => {
              setLifecycle("all"); setLevel("all"); setSource("all");
              setPatientId("all"); setSearch("");
            }}>
              清除筛选
            </button>
          )}
          <button type="button" className="btn btn-quiet" disabled={refreshing}
            onClick={() => void refresh()}>
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          <span className="ml-auto text-[12px] text-host-muted">
            {totalCount > alerts.length
              ? `共 ${totalCount} 条，本页仅加载前 ${alerts.length} 条，显示 ${visible.length} 条`
              : `共 ${alerts.length} 条，显示 ${visible.length} 条`}
          </span>
          {error && <span role="alert" className="text-[13px] font-semibold text-risk-high">{error}</span>}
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
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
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
