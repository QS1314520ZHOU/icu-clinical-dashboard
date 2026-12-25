"use client";

/**
 * 科室分析：复用总览截面/预警/质控适配层聚合。
 * 演示流量指标 DEMO 派生并注明口径；真实无接口明确未接通不回退。
 */
import Link from "next/link";
import type { DepartmentStats } from "@/lib/department-stats";
import type { QualityTrendPoint } from "@/lib/quality-adapter";
import { ALERT_STATUS_LABEL, RISK_LABEL, type AlertStatus } from "@/lib/types";

export default function DepartmentBoard({
  stats, qualityTrend, qualityTrendLabel,
}: {
  stats: DepartmentStats;
  qualityTrend: QualityTrendPoint[];
  qualityTrendLabel: string;
}) {
  const demo = stats.mode === "demo";
  const flowValue = (value: number | null) =>
    value === null ? "未接通" : String(value);
  const stat = (label: string, value: string, note?: string, danger = false) => (
    <div className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
      <div className="text-[12px] text-host-muted">{label}</div>
      <div className={`text-[20px] font-bold tabular-nums ${danger ? "text-risk-high" : ""}`}>
        {value}
      </div>
      {note && <div className="text-[12px] leading-5 text-host-muted">{note}</div>}
    </div>
  );
  const trendMax = Math.max(1, ...qualityTrend.map((t) => t.denominator ?? 0));

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">科室分析{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            重症医学科 · 复用总览截面、预警与质控适配层聚合，不另建判定
          </span>
          {demo && (
            <span className="border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px text-[12px] font-semibold text-risk-warn">
              演示数据（流量指标为 DEMO 派生）
            </span>
          )}
          <Link href="/quality" className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            ICU-05 质控 →
          </Link>
        </div>
        <p className="pt-2 text-[13px] leading-6 text-host-muted">{stats.flowNote}。</p>
      </div>

      <section className="panel">
        <h2 className="panel-title">床位与流量{demo ? "（DEMO）" : ""}</h2>
        <div className="grid grid-cols-2 gap-2 px-4 py-3 md:grid-cols-4 xl:grid-cols-8">
          {stat("总床位", String(stats.totalBeds))}
          {stat("在院", String(stats.occupied))}
          {stat("空床", String(stats.emptyBeds),
            demo ? "总床位−在院推算（空床床号未接 config-beds）" : "总床位−在院推算")}
          {stat("床位使用率", stats.usageRate === null ? "未知" : `${stats.usageRate}%`)}
          {stat("今日收治", flowValue(stats.admissionsToday), demo ? "DEMO 派生" : "ADT 未接通")}
          {stat("转入", flowValue(stats.transfersIn), demo ? "DEMO 模拟" : "ADT 未接通")}
          {stat("转出", flowValue(stats.transfersOut), demo ? "DEMO 模拟" : "ADT 未接通")}
          {stat("今日出院", flowValue(stats.dischargesToday), demo ? "DEMO 模拟" : "ADT 未接通")}
        </div>
        <div className="grid grid-cols-2 gap-2 px-4 pb-3 md:grid-cols-4">
          {stat("平均住院日",
            stats.avgLosDays === null ? "未知" : `${stats.avgLosDays} 天`,
            stats.losMissing ? `${stats.losMissing} 人入科时间未知，未计入` : "在院患者均值")}
          {stat("高风险患者", String(stats.highRisk), undefined, stats.highRisk > 0)}
          {stat("脓毒症人数", String(stats.sepsisCount),
            demo ? "本地规则触发（DEMO）" : "本地规则参考，正式判定认后端",
            stats.sepsisCount > 0)}
          {stat("待签收预警", String(stats.pendingAlerts), undefined, stats.pendingAlerts > 0)}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">医疗组工作量</h2>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>医疗组</th><th>在院患者</th><th>高风险</th>
                  <th>脓毒症</th><th>待签收预警</th><th>平均住院日</th>
                </tr>
              </thead>
              <tbody>
                {stats.groups.map((group) => (
                  <tr key={group.group}>
                    <td className="font-semibold">{group.group}</td>
                    <td className="tabular-nums">{group.patients}</td>
                    <td className={`tabular-nums ${group.highRisk ? "font-bold text-risk-high" : ""}`}>
                      {group.highRisk}
                    </td>
                    <td className="tabular-nums">{group.sepsis}</td>
                    <td className={`tabular-nums ${group.pendingAlerts ? "font-bold text-risk-warn" : ""}`}>
                      {group.pendingAlerts}
                    </td>
                    <td className="tabular-nums">
                      {group.avgLosDays === null ? "未知" : `${group.avgLosDays} 天`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel">
          <h2 className="panel-title">主要操作与支持治疗（当前截面）</h2>
          <div className="grid grid-cols-3 gap-2 px-4 py-3">
            {stats.operations.map((op) => (
              <div key={op.label} className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2 text-center">
                <div className="text-[12px] text-host-muted">{op.label}</div>
                <div className="text-[22px] font-bold tabular-nums">{op.count}</div>
                <div className="text-[12px] text-host-muted">{op.note}（人）</div>
              </div>
            ))}
          </div>
          <p className="px-4 pb-3 text-[12.5px] text-host-muted">
            CRRT/通气/升压药人数由总览截面干预标签聚合；
            {demo ? "演示种子干预记录。" : "真实模式以适配层干预记录为准，未映射时可能低估。"}
          </p>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">预警数量</h2>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>口径</th><th>数量</th></tr></thead>
              <tbody>
                {(Object.keys(stats.alertsByLevel) as (keyof typeof stats.alertsByLevel)[])
                  .map((level) => (
                    <tr key={level}>
                      <td>{RISK_LABEL[level]}预警</td>
                      <td className="tabular-nums">{stats.alertsByLevel[level]}</td>
                    </tr>
                  ))}
                {Object.entries(stats.alertsByStatus).map(([status, count]) => (
                  <tr key={status}>
                    <td>{ALERT_STATUS_LABEL[status as AlertStatus] ?? status}</td>
                    <td className="tabular-nums">{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2 text-[12.5px] text-host-muted">
            <Link href="/alerts" className="font-semibold text-host-blue hover:underline">
              进入预警中心处置 →
            </Link>
          </p>
        </section>

        <section className="panel">
          <h2 className="panel-title">质量趋势（ICU-05）</h2>
          <div className="px-4 py-3 text-[13px] leading-6">
            <p className="text-host-muted">{qualityTrendLabel}</p>
            <p className="pt-1">{stats.qualityNote}</p>
            {qualityTrend.length > 0 && (
              <div className="space-y-1.5 pt-3">
                {qualityTrend.map((point) => (
                  <div key={point.label} className="flex items-center gap-2">
                    <span className="w-24 shrink-0 text-host-muted">{point.label}</span>
                    <div className="relative h-4 flex-1 bg-[#eef3fa]">
                      {point.denominator !== null && point.completed !== null && (
                        <div className="absolute left-0 top-0 h-4 bg-host-blue"
                          style={{ width: `${Math.min(100, (point.completed / trendMax) * 100)}%` }} />
                      )}
                    </div>
                    <span className="w-44 shrink-0 tabular-nums">
                      {point.completed === null || point.denominator === null
                        ? "未知（未返回）"
                        : `完成 ${point.completed} / 分母 ${point.denominator}`}
                      {point.rate !== null ? ` · ${point.rate}%（DEMO）` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
