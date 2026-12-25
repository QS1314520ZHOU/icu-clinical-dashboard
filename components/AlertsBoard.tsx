"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import RiskBadge from "./RiskBadge";
import { ALERT_STATUS_LABEL, type Alert, type AlertStatus } from "@/lib/types";

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "pending", label: "未处理" },
  { value: "acknowledged", label: "已确认" },
  { value: "ignored", label: "已忽略" },
  { value: "resolved", label: "已处置" },
];

const ACTIONS: { status: AlertStatus; label: string }[] = [
  { status: "acknowledged", label: "确认" },
  { status: "resolved", label: "处置完成" },
  { status: "ignored", label: "忽略" },
];

export default function AlertsBoard({ initial }: { initial: Alert[] }) {
  const [alerts, setAlerts] = useState<Alert[]>(initial);
  const [filter, setFilter] = useState("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/alerts");
    if (res.ok) {
      const data = await res.json();
      setAlerts(data.alerts);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function act(id: string, status: AlertStatus) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/alerts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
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

  const visible = alerts.filter((a) => filter === "all" || a.status === filter);
  const pending = alerts.filter((a) => a.status === "pending").length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <label className="text-[13px] text-host-muted">
          状态
          <select className="ml-2" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>{f.label}</option>
            ))}
          </select>
        </label>
        <span className="text-[13px] text-host-muted">
          共 {alerts.length} 条，未处理 <strong className={pending ? "text-risk-high" : ""}>{pending}</strong> 条
          （演示模式处置落盘保存，重启恢复；真实模式回写后端）
        </span>
        {error && <span className="text-[13px] font-semibold text-risk-high">{error}</span>}
      </div>

      <section className="panel">
        <table className="data-table">
          <thead>
            <tr>
              <th>等级</th><th>床位 / 患者</th><th>预警</th><th>触发</th>
              <th>证据</th><th>状态</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((alert) => (
              <tr key={alert.id}>
                <td><RiskBadge level={alert.level} /></td>
                <td className="whitespace-nowrap">
                  <span className="font-bold tabular-nums">{alert.bed || "床位未知"}</span>
                  <Link href={`/patients/${alert.patientId}`} className="ml-2 font-semibold text-host-blue hover:underline">
                    {alert.patientName || "未命名"}
                  </Link>
                </td>
                <td className="font-semibold">{alert.title}</td>
                <td className="whitespace-nowrap tabular-nums">
                  {alert.time
                    ? new Date(alert.time).toLocaleString("zh-CN", { hour12: false })
                    : "触发时间未知"}
                </td>
                <td className="min-w-[260px]">
                  {alert.evidence.reason || "证据缺失"}
                  <span className="block text-[12px] text-host-muted tabular-nums">
                    SOFA {alert.evidence.baselineSofa ?? "缺失"} → {alert.evidence.currentSofa ?? "缺失"}
                    {alert.evidence.lactate !== null && ` · 乳酸 ${alert.evidence.lactate.toFixed(1)} mmol/L`}
                    {alert.evidence.missing.length > 0 && ` · 缺失：${alert.evidence.missing.join("、")}`}
                  </span>
                </td>
                <td className="whitespace-nowrap">
                  <span className={alert.status === "pending" ? "font-bold text-risk-high" : ""}>
                    {ALERT_STATUS_LABEL[alert.status]}
                  </span>
                  {alert.handledBy && (
                    <span className="block text-[12px] text-host-muted">{alert.handledBy}</span>
                  )}
                </td>
                <td className="whitespace-nowrap">
                  <div className="flex gap-1.5">
                    {ACTIONS.filter((a) => a.status !== alert.status).map((action) => (
                      <button
                        key={action.status}
                        className={action.status === "acknowledged" ? "btn" : "btn btn-ghost"}
                        disabled={busyId === alert.id}
                        onClick={() => act(alert.id, action.status)}
                      >
                        {action.label}
                      </button>
                    ))}
                    {alert.status !== "pending" && (
                      <button
                        className="btn btn-ghost"
                        disabled={busyId === alert.id}
                        onClick={() => act(alert.id, "pending")}
                      >
                        重开
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && (
          <p className="px-4 py-10 text-center text-host-muted">该状态下暂无预警</p>
        )}
      </section>
    </div>
  );
}
