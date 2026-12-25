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
import {
  ALERT_STATUS_LABEL, RISK_LABEL,
  type Alert, type AlertStatus, type RiskLevel,
} from "@/lib/types";
import { formatDateTime } from "./clinical-panels";
import {
  ALERT_TYPE_LABEL, LIFECYCLE_FILTERS, STATUS_TO_LIFECYCLE,
  alertSourceLabel, dispositionReason, escalationHint,
  lifecycleCounts, matchesLifecycle, type LifecycleFilter,
} from "@/lib/alert-lifecycle";

const ACTIONS: { status: AlertStatus; label: string }[] = [
  { status: "acknowledged", label: "签收" },
  { status: "resolved", label: "解除" },
  { status: "ignored", label: "关闭（忽略）" },
];

export default function AlertsBoard({
  initial, initialPatientId, initialAlertId, mode, asOfTime,
}: {
  initial: Alert[];
  initialPatientId?: string | null;
  initialAlertId?: string | null;
  mode?: "demo" | "real";
  /** 截面时间（演示锚点截面/真实当前时间），待升级派生以此为 now */
  asOfTime?: string | null;
}) {
  const [alerts, setAlerts] = useState<Alert[]>(initial);
  const [lifecycle, setLifecycle] = useState<LifecycleFilter>("all");
  const [level, setLevel] = useState<string>("all");
  const [source, setSource] = useState<string>("all");
  const [patientId, setPatientId] = useState<string>(initialPatientId ?? "all");
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(initialAlertId ?? null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const highlightedRef = useRef<HTMLTableRowElement | null>(null);

  const now = useMemo(
    () => (asOfTime ? new Date(asOfTime) : new Date()),
    [asOfTime],
  );
  const counts = useMemo(() => lifecycleCounts(alerts, now), [alerts, now]);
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
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/alerts?size=100");
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error ?? `预警刷新失败（${res.status}）`);
      }
      if (Array.isArray(data.alerts)) {
        setAlerts(data.alerts);
        if (data.total > data.alerts.length) {
          setError(`预警共 ${data.total} 条，本页仅加载前 ${data.alerts.length} 条，请用筛选缩小范围`);
        } else {
          setError(null);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "预警刷新失败（保留当前列表）");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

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
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, reason }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `请求失败（${res.status}）`);
      }
      const updated: Alert = await res.json();
      setAlerts((prev) => prev.map((a) => (a.id === id ? updated : a)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusyId(null);
    }
  }

  const visible = alerts.filter((alert) => {
    if (!matchesLifecycle(alert, lifecycle, now)) return false;
    if (level !== "all" && alert.level !== level) return false;
    if (source !== "all" && alertSourceLabel(alert) !== source) return false;
    if (patientId !== "all" && alert.patientId !== patientId) return false;
    if (search.trim()) {
      const hay = `${alert.bed} ${alert.patientName} ${alert.title} ${alert.evidence.reason}`;
      if (!hay.includes(search.trim())) return false;
    }
    return true;
  });

  return (
    <div>
      <div className="panel mb-3 px-4 py-3">
        <div className="flex flex-wrap gap-1.5">
          {LIFECYCLE_FILTERS.map((filter) => (
            <button key={filter.value} type="button" title={filter.mapping}
              className={`chip-btn ${lifecycle === filter.value ? "active" : ""}`}
              onClick={() => setLifecycle(filter.value)}>
              {filter.label} {counts[filter.value]}
            </button>
          ))}
        </div>
        <p className="pt-2 text-[12.5px] leading-5 text-host-muted">
          状态映射：待签收=pending、已签收/处理中=acknowledged（后端无独立处理中状态，两者同源）、
          已解除=resolved（Java confirmed/closed）、已关闭=ignored（Java rejected）；
          待升级为派生提示（pending + 高风险超 1h/警告超 4h 未签收），非后端状态。
          {mode === "demo"
            ? "演示模式处置落盘保存，重启恢复。"
            : "真实模式处置回写 Java 后端为权威，失败明确报错。"}
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-2">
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
          <button type="button" className="btn btn-ghost" disabled={refreshing}
            onClick={() => void refresh()}>
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          <span className="text-[13px] text-host-muted">
            共 {alerts.length} 条，当前显示 {visible.length} 条
          </span>
          {error && <span className="text-[13px] font-semibold text-risk-high">{error}</span>}
        </div>
        {initialPatientId && patientId === initialPatientId && (
          <p className="pt-2 text-[12.5px] text-host-muted">
            已按深链定位患者（patientId={initialPatientId}）
            {initialAlertId ? `，预警 ${initialAlertId} 已高亮` : ""}；清除筛选可看全科。
          </p>
        )}
        {deepLinkMissing && (
          <p className="pt-2 text-[12.5px] font-semibold text-risk-warn">
            深链预警 {initialAlertId} 不在当前预警列表中（可能已解除/超出截面/不存在），未伪造定位。
          </p>
        )}
      </div>

      <section className="panel">
        <div className="overflow-x-auto">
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
                const highlighted = alert.id === initialAlertId;
                const expanded = expandedId === alert.id;
                return [
                  <tr key={alert.id}
                    ref={highlighted ? highlightedRef : undefined}
                    className={highlighted ? "bg-[#fff3d6] outline outline-2 outline-[#d97706]" : ""}>
                    <td>
                      <RiskBadge level={alert.level} />
                      {hint.hinted && (
                        <span className="mt-1 block border border-[#f3c2c2] bg-[#fdecec] px-1.5 py-px text-[12px] font-semibold text-risk-high">
                          待升级提示
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="font-bold tabular-nums">{alert.bed || "床位未知"}</span>
                      <Link href={`/patients/${encodeURIComponent(alert.patientId)}`}
                        className="ml-2 font-semibold text-host-blue hover:underline">
                        {alert.patientName || "未命名"}
                      </Link>
                    </td>
                    <td className="min-w-[180px]">
                      <span className="font-semibold">{alert.title}</span>
                      <span className="block text-[12px] text-host-muted">
                        {ALERT_TYPE_LABEL[alert.type]} · {alertSourceLabel(alert)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">
                      {alert.time
                        ? formatDateTime(alert.time)
                        : "触发时间未知"}
                      {alert.escalatedHour !== null && alert.escalatedHour !== undefined && (
                        <span className="block text-[12px] font-semibold text-risk-warn">
                          已升级（第 {Math.round(alert.escalatedHour)}h）
                        </span>
                      )}
                      {hint.waitedHours !== null && alert.status === "pending" && (
                        <span className="block text-[12px] text-host-muted">
                          未签收 {hint.waitedHours} 小时
                        </span>
                      )}
                    </td>
                    <td className="min-w-[260px]">
                      {alert.evidence.reason || "证据缺失"}
                      <span className="block text-[12px] text-host-muted tabular-nums">
                        SOFA {alert.evidence.baselineSofa ?? "缺失"} → {alert.evidence.currentSofa ?? "缺失"}
                        {alert.evidence.lactate !== null && alert.evidence.lactate !== undefined && Number.isFinite(alert.evidence.lactate) && ` · 乳酸 ${alert.evidence.lactate.toFixed(1)} mmol/L`}
                        {alert.evidence.map !== null && alert.evidence.map !== undefined && Number.isFinite(alert.evidence.map) && ` · MAP ${Math.round(alert.evidence.map)} mmHg`}
                        {alert.evidence.qsofa !== null && ` · qSOFA ${alert.evidence.qsofa}`}
                        {alert.evidence.missing.length > 0 && ` · 缺失：${alert.evidence.missing.join("、")}`}
                      </span>
                      <span className="block text-[12px] text-host-muted">
                        评估窗：{alert.evidence.window || "未知"}
                      </span>
                    </td>
                    <td className="whitespace-nowrap">
                      <span className={alert.status === "pending" ? "font-bold text-risk-high" : "font-semibold"}>
                        {STATUS_TO_LIFECYCLE[alert.status]}
                      </span>
                      <span className="block text-[12px] text-host-muted">
                        {ALERT_STATUS_LABEL[alert.status]}（{alert.status}）
                      </span>
                      <span className="block text-[12px] text-host-muted">
                        签收/处置人：{alert.handledBy ?? "未签收"}
                        {alert.handledAt
                          ? ` · ${formatDateTime(alert.handledAt)}`
                          : ""}
                      </span>
                    </td>
                    <td className="whitespace-nowrap">
                      <div className="flex flex-wrap gap-1.5">
                        {ACTIONS.filter((a) => a.status !== alert.status).map((action) => (
                          <button key={action.status} type="button"
                            className={action.status === "acknowledged" ? "btn" : "btn btn-ghost"}
                            disabled={busyId === alert.id}
                            onClick={() => act(alert.id, action.status)}>
                            {action.label}
                          </button>
                        ))}
                        {alert.status !== "pending" && (
                          <button type="button" className="btn btn-ghost"
                            disabled={busyId === alert.id}
                            onClick={() => act(alert.id, "pending")}>
                            重开
                          </button>
                        )}
                        <button type="button" className="btn btn-ghost"
                          onClick={() => setExpandedId(expanded ? null : alert.id)}>
                          {expanded ? "收起审计" : "审计记录"}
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
                          <strong>待升级派生：</strong>{hint.reason}
                        </div>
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
                                  ? ` ${entry.fromStatus} → ${entry.toStatus}` : ""}
                                {entry.actor ? `，操作者 ${entry.actor}` : ""}
                                ：{entry.reason || "无原因记录"}
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <p className="text-host-muted">
                            无审计记录（后端未返回 history，不编造处置过程）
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
