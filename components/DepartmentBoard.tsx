"use client";

/**
 * 科室分析：复用总览截面/预警/质控适配层聚合。
 * 演示流量指标 演示派生并注明口径；真实无接口明确未接通不回退。
 */
import Link from "next/link";
import type { DepartmentStats } from "@/lib/department-stats";
import type { QualityTrendPoint } from "@/lib/quality-adapter";
import { ALERT_STATUS_LABEL, RISK_LABEL, type AlertStatus } from "@/lib/types";
import EmptyState from "./EmptyState";
import { humanizeClinicalText } from "@/lib/display-text";

export default function DepartmentBoard({
  stats, qualityTrend,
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
      <div className={`text-[20px] font-semibold tabular-nums ${danger ? "text-risk-high" : ""}`}>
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
          <h1 className="text-[16px] font-semibold">科室分析{demo ? "（演示）" : ""}</h1>
          {demo && (
            <span className="tag-demo">
              流量 演示派生
            </span>
          )}
          <Link prefetch={false} href="/quality" className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            ICU-05 质控 →
          </Link>
        </div>
        {!demo && <p className="pt-2 text-[13px] text-host-muted">收治/转入转出/出院流量接口未接通，相关指标显示未接通，不按 0 处理。</p>}
      </div>

      <section className="panel">
        <h2 className="panel-title">床位与流量</h2>
        <div className="grid grid-cols-2 gap-2 px-4 py-3 md:grid-cols-4 xl:grid-cols-8">
          {stat("总床位", stats.totalBeds === null ? "未知" : String(stats.totalBeds),
            stats.totalBeds === null ? "上游未提供" : undefined)}
          {stat("在院", String(stats.occupied))}
          {stat("空床", stats.emptyBeds === null ? "未知" : String(stats.emptyBeds),
            stats.emptyBeds === null ? "总床位未知" : "推算")}
          {stat("床位使用率", stats.usageRate === null ? "未知" : `${stats.usageRate}%`)}
          {stat("今日收治", flowValue(stats.admissionsToday), demo ? "演示派生" : "流量接口未接通")}
          {stat("转入", flowValue(stats.transfersIn), demo ? "演示派生" : "流量接口未接通")}
          {stat("转出", flowValue(stats.transfersOut), demo ? "演示派生" : "流量接口未接通")}
          {stat("今日出院", flowValue(stats.dischargesToday), demo ? "演示派生" : "流量接口未接通")}
        </div>
        <div className="grid grid-cols-2 gap-2 px-4 pb-3 md:grid-cols-4">
          {stat("平均住院日",
            stats.avgLosDays === null ? "未知" : `${stats.avgLosDays} 天`,
            stats.losMissing ? `${stats.losMissing} 人未计入（入科时间未知）` : undefined)}
          {stat("高风险患者", String(stats.highRisk), undefined, stats.highRisk > 0)}
          {stat("脓毒症人数", String(stats.sepsisCount),
            demo ? "规则触发 · 演示" : "非正式判定",
            stats.sepsisCount > 0)}
          {stat("待签收预警", String(stats.pendingAlerts), undefined, stats.pendingAlerts > 0)}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">医疗组工作量</h2>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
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
                    <td className={`tabular-nums ${group.highRisk ? "font-semibold text-risk-high" : ""}`}>
                      {group.highRisk}
                    </td>
                    <td className="tabular-nums">{group.sepsis}</td>
                    <td className={`tabular-nums ${group.pendingAlerts ? "font-semibold text-risk-warn" : ""}`}>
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
          {stats.groups.length === 0 && (
            <EmptyState inline kind="empty" title="暂无医疗组数据"
              detail="当前没有在院患者可分组统计" />
          )}
        </section>

        <section className="panel">
          <h2 className="panel-title">主要操作与支持治疗</h2>
          {stats.operations.length === 0 ? (
            <EmptyState inline kind="missing" title="暂无操作与支持治疗数据"
              detail="接口未接入或尚未记录，不按未开展处理" />
          ) : (
          <div className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-3">
            {stats.operations.map((op) => (
              <div key={op.label} className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2 text-center">
                <div className="text-[12px] text-host-muted">{op.label}</div>
                <div className="text-[22px] font-semibold tabular-nums">{op.count ?? "未知"}</div>
                <div className="text-[12px] text-host-muted">{op.note}（人）</div>
              </div>
            ))}
          </div>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">预警数量</h2>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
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
                    <td>{ALERT_STATUS_LABEL[status as AlertStatus] ?? "状态未知"}预警</td>
                    <td className="tabular-nums">{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2 text-[12.5px] text-host-muted">
            <Link prefetch={false} href="/alerts" className="font-semibold text-host-blue hover:underline">
              进入预警中心处置 →
            </Link>
          </p>
        </section>

        <section className="panel">
          <h2 className="panel-title">质量趋势（ICU-05）</h2>
          <div className="px-4 py-3 text-[13px] leading-6">
            <p>{humanizeClinicalText(stats.qualityNote, "质控情况暂不可用")}</p>
            {qualityTrend.length === 0 && (
              <EmptyState inline kind="unavailable" title="暂无质量趋势数据"
                detail="质控规则源未接通或未返回趋势，暂不可评估" />
            )}
            {qualityTrend.length > 0 && (
              <div className="space-y-1.5 pt-3">
                {qualityTrend.map((point) => (
                  <div key={point.label} className="flex items-center gap-2">
                    <span className="w-20 shrink-0 text-host-muted sm:w-24">
                      {demo ? point.label : point.label.replace(/演示/g, "").trim() || "统计周期"}
                    </span>
                    <div className="relative h-4 flex-1 bg-[#eef3fa]">
                      {point.denominator !== null && point.completed !== null && (
                        <div className="absolute left-0 top-0 h-4 bg-host-blue"
                          style={{ width: `${Math.min(100, (point.completed / trendMax) * 100)}%` }} />
                      )}
                    </div>
                    <span className="w-36 shrink-0 tabular-nums sm:w-44">
                      {point.completed === null || point.denominator === null
                        ? "未知"
                        : `完成 ${point.completed} / 分母 ${point.denominator}`}
                      {point.rate !== null
                        ? ` · ${point.rate}%${demo ? "（演示）" : ""}` : ""}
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
