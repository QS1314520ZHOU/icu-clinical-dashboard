"use client";

/**
 * ICU-05 质控：正式判定只消费 icu-quality-dashboard 规则源（服务端转发）；
 * 严格口径已定：pending_review 不进正式分母、单独统计。规则源 active
 * 模式分母含 pending 时按分项区隔展示，分项不足抑制完成率。
 * 演示模式展示 DEMO 模拟质控，明确标「演示数据，非正式统计」。
 */
import Link from "next/link";
import { useState } from "react";
import { K01_CONFLICT_NOTICE, type QualitySummary } from "@/lib/quality-adapter";
import { icu05StatusLabel } from "@/lib/icu05-denominator";
import { numText as displayNum } from "@/lib/display-text";
import EmptyState from "./EmptyState";
import { humanizeErrorText } from "@/lib/empty-state";

const CANDIDATE_LABEL: Record<string, string> = {
  confirmed: "已确认纳入",
  high_probability: "已确认纳入（高概率）",
  probable: "已确认纳入（很可能）",
  pending_review: "待人工审核",
  not_candidate: "不纳入",
  undetermined: "不可评估",
};

export default function QualityBoard({
  mode, summary, unavailableReason, onRetry,
}: {
  mode: "demo" | "real";
  summary: QualitySummary | null;
  unavailableReason: string | null;
  onRetry?: () => void;
}) {
  const [candidateFilter, setCandidateFilter] = useState("all");
  const [search, setSearch] = useState("");
  const demo = mode === "demo";

  const stat = (label: string, value: string, note?: string, danger = false) => (
    <div className="rounded-md border border-[#e3ecf8] bg-[#f7fafd] px-3 py-2">
      <div className="text-[12px] leading-5 text-host-muted">{label}</div>
      <div className={`text-[20px] font-semibold leading-7 tabular-nums ${danger ? "text-risk-warn" : ""}`}>
        {value}
        {note && <span className="ml-1.5 text-[12px] font-normal text-host-muted">{note}</span>}
      </div>
    </div>
  );
  // 演示派生后缀是注释小字，页眉已有演示标记，展示时去掉
  const clean = (text: string) => text.replace(/（DEMO[^）]*）/g, "").trim();
  const numText = displayNum;

  const patients = (summary?.patients ?? []).filter((p) => {
    if (candidateFilter !== "all" && p.candidateStatus !== candidateFilter) return false;
    if (search.trim()) {
      const hay = `${p.bed ?? ""} ${p.name ?? ""} ${p.medicalGroup ?? ""}`;
      if (!hay.includes(search.trim())) return false;
    }
    return true;
  });
  const candidateCounts = new Map<string, number>();
  (summary?.patients ?? []).forEach((p) =>
    candidateCounts.set(p.candidateStatus, (candidateCounts.get(p.candidateStatus) ?? 0) + 1));


  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">ICU-05 质控</h1>
          <span className="text-[13px] text-host-muted">感染性休克 Bundle</span>
          {demo && <span className="tag-demo">演示数据，非正式统计</span>}
          {summary && (
            <span className="ml-auto text-[12px] text-host-muted">
              规则版本：{summary.ruleVersion?.replace(/DEMO/g, "演示") ?? "未知"} · 周期：{summary.periodLabel}
            </span>
          )}
        </div>
        <div className="mt-2.5 rounded-md border border-[#b9dcf6] bg-[#e5f2fc] px-3 py-1.5 text-[13px] leading-6 text-[#1558b0]">
          {K01_CONFLICT_NOTICE}
        </div>
      </div>

      {!summary ? (
        <EmptyState
          kind="unavailable"
          title="质控规则源未接通"
          detail={`${humanizeErrorText(unavailableReason, "正式统计服务尚未接通")} 暂无正式统计可显示，不回退演示数据。`}
          onRetry={onRetry}
        />
      ) : (
        <>
          <section className="panel">
            <h2 className="panel-title">
              {demo ? "演示质控汇总" : "严格口径汇总"}
            </h2>
            <div className="flex flex-wrap gap-2 px-4 py-3">
              {/* 完成率主视觉：大数字 + 进度条，其余指标小瓷砖 */}
              <div className="w-52 shrink-0 rounded-md border border-[#b9dcf6] bg-[#f4f8ff] px-4 py-2.5">
                <div className="text-[12px] leading-5 text-host-muted">
                  {demo ? "演示完成率" : "正式完成率"}
                </div>
                <div className={`text-[36px] font-semibold leading-[42px] tabular-nums ${summary.rateSuppressed ? "text-risk-warn" : "text-host-blue"}`}>
                  {summary.rateSuppressed ? "暂不展示" : summary.rate === null ? "不可评估" : `${summary.rate}%`}
                </div>
                {!summary.rateSuppressed && summary.rate !== null && (
                  <div className="mb-1 h-1.5 rounded bg-[#dbe7f8]">
                    <div
                      className="h-1.5 rounded bg-host-blue"
                      style={{ width: `${Math.min(100, summary.rate)}%` }}
                    />
                  </div>
                )}
                <div className="text-[12px] leading-5 text-host-muted tabular-nums">
                  完成 {numText(summary.completed)} / 分母 {numText(summary.denominator)}
                </div>
              </div>
              <div className="grid min-w-[min(320px,100%)] flex-1 grid-cols-2 gap-2 md:grid-cols-4">
                {stat(demo ? "演示分母" : "正式分母", numText(summary.denominator))}
                {stat("正式完成", numText(summary.completed))}
                {stat("正式未完成", numText(summary.incomplete))}
                {stat("待人工审核", numText(summary.pendingReview),
                  "不进分母", (summary.pendingReview ?? 0) > 0)}
                {stat("不可评估", numText(summary.notEvaluable))}
                {stat("数据缺失", numText(summary.missingData))}
                {stat("不纳入", numText(summary.excluded))}
                {!demo && stat("规则源原始分母", numText(summary.rawDenominator ?? summary.sourceDenominator),
                  summary.denominatorComplete === true
                    ? "分项齐全"
                    : summary.denominatorComplete === false
                      ? "分项不全"
                      : undefined)}
              </div>
            </div>
            {summary.dataQualityIssues.length > 0 && (
              <p className="px-4 pb-3 text-[13px] text-risk-warn">
                数据质量问题：{summary.dataQualityIssues.join("；")}
              </p>
            )}
            {summary.missingFields.length > 0 && (
              <p className="px-4 pb-3 text-[13px] text-risk-warn">
                规则源未返回字段 {summary.missingFields.length} 项，相关指标按未知处理，不按正常或 0 计算。
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">Bundle 分项指标</h2>
              {summary.bundleItems.length ? (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead><tr><th>Bundle 项目</th><th>完成 / 适用</th><th className="w-[38%]">完成情况</th></tr></thead>
                    <tbody>
                      {summary.bundleItems.map((item) => {
                        const pct = item.completed !== null && item.applicable
                          ? Math.round((item.completed / item.applicable) * 100) : null;
                        return (
                          <tr key={item.label}>
                            <td>{item.label}</td>
                            <td className="tabular-nums">
                              {item.completed === null || item.applicable === null
                                ? "未知" : `${item.completed} / ${item.applicable}`}
                            </td>
                            <td>
                              {pct === null ? <span className="text-host-muted">未知</span> : (
                                <span className="flex items-center gap-2">
                                  <span className="h-1.5 flex-1 rounded bg-[#eef3fa]">
                                    <span
                                      className={`block h-1.5 rounded ${pct < 100 ? "bg-risk-warn" : "bg-host-blue"}`}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </span>
                                  <span className={`w-10 text-right tabular-nums ${pct < 100 ? "text-risk-warn" : ""}`}>{pct}%</span>
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState inline kind="missing" title="分项数据未返回" detail="规则源未返回分项完成情况，不按已完成处理" />
              )}
            </section>

            <section className="panel">
              <h2 className="panel-title">时间趋势</h2>
              {summary.trend.length ? (
                <div className="space-y-2 px-4 py-3 text-[13px]">
                  {summary.trend.map((point) => (
                    <div key={point.label} className="flex items-center gap-2">
                      <span className="w-20 shrink-0 text-host-muted">{point.label}</span>
                      <div className="relative h-2.5 flex-1 rounded bg-[#eef3fa]">
                        {point.denominator !== null && point.completed !== null && (
                          <div className="absolute left-0 top-0 h-2.5 rounded bg-host-blue"
                            style={{ width: `${point.rate !== null ? Math.min(100, point.rate) : point.denominator ? Math.min(100, (point.completed / point.denominator) * 100) : 0}%` }} />
                        )}
                      </div>
                      <span className="w-24 shrink-0 text-right tabular-nums">
                        {point.completed === null || point.denominator === null
                          ? "未知"
                          : `${point.completed}/${point.denominator}`}
                        {point.rate !== null ? ` · ${point.rate}%` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState inline kind="missing" title="时间趋势未返回" detail="规则源未返回趋势数据，暂不可评估变化" />
              )}
            </section>
          </div>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">医疗组对比</h2>
              {summary.groups.length ? (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr><th>医疗组</th><th>分母</th><th>完成</th><th>完成率</th><th>待复核</th></tr>
                    </thead>
                    <tbody>
                      {summary.groups.map((group) => (
                        <tr key={group.group}>
                          <td>{group.group}</td>
                          <td className="tabular-nums">{numText(group.denominator)}</td>
                          <td className="tabular-nums">{numText(group.completed)}</td>
                          <td className="tabular-nums">
                            {group.completed === null || !group.denominator
                              ? "未知" : `${Math.round((group.completed / group.denominator) * 100)}%`}
                          </td>
                          <td className={`tabular-nums ${(group.pendingReview ?? 0) > 0 ? "text-risk-warn" : ""}`}>{numText(group.pendingReview)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState inline kind="missing" title="医疗组对比未返回" detail="规则源未返回分组数据，暂不可比较" />
              )}
            </section>

            <section className="panel">
              <h2 className="panel-title">问题追踪</h2>
              {summary.issues.length ? (
                <ul className="list-disc space-y-1 px-8 py-3 text-[13px] leading-6">
                  {summary.issues.map((issue) => <li key={issue}>{clean(issue)}</li>)}
                </ul>
              ) : (
                <EmptyState inline kind="empty" title="暂无问题记录"
                  detail="不等于无问题，未返回或未审核的问题不在此列" />
              )}
            </section>
          </div>

          <section className="panel">
            <h2 className="panel-title">患者明细</h2>
            <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3">
              {["all", "confirmed", "high_probability", "probable", "pending_review", "not_candidate", "undetermined"].map((value) => (
                <button key={value} type="button"
                  className={`chip-btn ${candidateFilter === value ? "active" : ""}`}
                  onClick={() => setCandidateFilter(value)}>
                  {value === "all" ? `全部 ${summary.patients.length}`
                    : `${CANDIDATE_LABEL[value] ?? icu05StatusLabel(value)} ${candidateCounts.get(value) ?? 0}`}
                </button>
              ))}
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索床位/姓名/医疗组" aria-label="搜索患者明细"
                className="ml-auto w-44 max-w-full" />
            </div>
            <div className="overflow-x-auto py-3">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>床位 / 患者</th><th>医疗组</th><th>候选状态</th>
                    <th>Bundle</th>
                  </tr>
                </thead>
                <tbody>
                  {patients.map((p, idx) => (
                    <tr key={`${p.patientId ?? p.bed ?? idx}-${idx}`}>
                      <td className="whitespace-nowrap">
                        {p.patientId && demo ? (
                          <Link href={`/sepsis?patient=${encodeURIComponent(p.patientId)}`}
                            className="text-host-blue hover:underline">
                            {p.bed ?? "床位未知"} {p.name ?? "姓名未知"}
                          </Link>
                        ) : (
                          <span>
                            {p.bed ?? "床位未知"} {p.name ?? "姓名未知"}
                          </span>
                        )}
                      </td>
                      <td>{p.medicalGroup ?? "医疗组未知"}</td>
                      <td>
                        <span className={`rounded border px-1.5 text-[12px] leading-5 ${
                          p.candidateStatus === "confirmed"
                            ? "border-[#b9dcf6] bg-[#e5f2fc] text-[#1558b0]"
                            : p.candidateStatus === "pending_review"
                              ? "border-[#f0dcbb] bg-[#fdf3e3] text-risk-warn"
                              : "border-[#d7d5d2] bg-[#f0efed] text-host-muted"
                        }`}>
                          {CANDIDATE_LABEL[p.candidateStatus] ?? icu05StatusLabel(p.candidateStatus)}
                        </span>
                      </td>
<td>{clean(p.bundleSummary)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {patients.length === 0 && (
                <EmptyState inline kind="empty" title="该筛选下暂无患者明细"
                  detail="切换候选状态或清除检索后再看" />
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
