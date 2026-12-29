"use client";

/**
 * ICU-05 质控：正式判定只消费 icu-quality-dashboard 规则源（服务端转发）；
 * 严格口径已定：pending_review 不进正式分母、单独统计。规则源 active
 * 模式分母含 pending 时按分项区隔展示，分项不足抑制完成率。
 * 演示模式展示 DEMO 模拟质控，明确标「演示数据，非正式统计」。
 */
import Link from "next/link";
import { useState } from "react";
import {
  K01_CONFLICT_NOTICE, type QualityPatientRow, type QualitySummary,
} from "@/lib/quality-adapter";
import { icu05StatusLabel } from "@/lib/icu05-denominator";
import {
  humanizeClinicalText, numText as displayNum, ruleVersionText,
} from "@/lib/display-text";
import EmptyState from "./EmptyState";
import FoldPanel from "./FoldPanel";
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import { humanizeErrorText } from "@/lib/empty-state";

const CANDIDATE_KNOWN = [
  "confirmed", "high_probability", "probable", "septic_shock",
  "candidate", "included", "pending_review", "not_candidate",
  "not_met", "undetermined", "not_evaluable", "excluded",
] as const;

/**
 * 患者明细完成状态（只读规则源分项计数，不重算分母、不改严格口径）：
 * 分项计数缺失/适用数为 0 = 未知，不按未完成或已完成处理。
 * 注：患者明细与汇总均无月份字段（只有周期文本），不做月份假筛选。
 */
export function qualityCompletionStatus(
  patient: Pick<QualityPatientRow, "completedItems" | "totalItems">,
): "completed" | "incomplete" | "unknown" {
  const { completedItems, totalItems } = patient;
  if (completedItems === null || totalItems === null || totalItems <= 0
    || completedItems < 0 || completedItems > totalItems
    || !Number.isInteger(completedItems) || !Number.isInteger(totalItems)) {
    return "unknown"; // 非法计数不判完成
  }
  return completedItems >= totalItems ? "completed" : "incomplete";
}

/** 患者明细组合筛选：纳入状态 × 完成状态 × 床位/姓名/医疗组检索 */
export function filterQualityPatients(
  patients: readonly QualityPatientRow[],
  filters: { candidate: string; completion: string; search: string },
): QualityPatientRow[] {
  const keyword = filters.search.trim();
  return patients.filter((p) => {
    if (filters.candidate !== "all" && p.candidateStatus !== filters.candidate) {
      return false;
    }
    if (filters.completion !== "all"
      && qualityCompletionStatus(p) !== filters.completion) return false;
    if (keyword
      && !`${p.bed ?? ""} ${p.name ?? ""} ${p.medicalGroup ?? ""}`.includes(keyword)) {
      return false;
    }
    return true;
  });
}

export default function QualityBoard({
  mode, summary, unavailableReason, onRetry,
}: {
  mode: "demo" | "real";
  summary: QualitySummary | null;
  unavailableReason: string | null;
  onRetry?: () => void;
}) {
  // 多条件筛选 URL 同步（保留 patient/embed 等宿主参数）：
  // 纳入状态 × 完成状态（患者明细）+ Bundle 分项指标（分项表）
  const bundleLabels = (summary?.bundleItems ?? []).map((item) => item.label);
  // 筛选状态集 = 已知状态 ∪ 数据中实际出现的状态，不漏筛
  const candidateValues = ["all", ...new Set([
    ...CANDIDATE_KNOWN,
    ...(summary?.patients ?? []).map((p) => p.candidateStatus),
  ])];
  const { values: filters, set: setFilter, reset: resetFilters, activeCount } =
    useFilterParams({
      candidate: { defaultValue: "all", allowed: candidateValues },
      completion: {
        defaultValue: "all",
        allowed: ["all", "completed", "incomplete", "unknown"],
      },
      bundleItem: { defaultValue: "all", allowed: ["all", ...bundleLabels] },
    });
  const candidateFilter = filters.candidate;
  const [search, setSearch] = useState("");
  const [showAllPatients, setShowAllPatients] = useState(false);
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
  // 上游原文人话化：状态码/字段名/环境变量名不直出（pending_review→待人工审核等）
  const clean = (text: string) => humanizeClinicalText(
    text.replace(/（DEMO[^）]*）/g, ""), "相关问题待核对");
  const numText = displayNum;

  const patients = filterQualityPatients(summary?.patients ?? [], {
    candidate: candidateFilter, completion: filters.completion, search,
  });
  const bundleItems = (summary?.bundleItems ?? []).filter(
    (item) => filters.bundleItem === "all" || item.label === filters.bundleItem);
  const resetAllFilters = () => {
    resetFilters();
    setSearch("");
    setShowAllPatients(false);
  };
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
              {ruleVersionText(summary.ruleVersion)} · 周期：{humanizeClinicalText(summary.periodLabel, "统计周期未返回")}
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
              <div className="w-full shrink-0 rounded-md border border-[#b9dcf6] bg-[#f4f8ff] px-4 py-2.5 sm:w-52">
                <div className="text-[12px] leading-5 text-host-muted">
                  {demo ? "演示完成率" : "正式完成率"}
                </div>
                <div className={`text-[36px] font-semibold leading-[42px] tabular-nums ${summary.rateSuppressed ? "text-risk-warn" : "text-host-blue"}`}>
                  {summary.rateSuppressed ? "暂不展示"
                    : summary.rate === null
                      ? summary.denominator === 0 ? "不可评估（分母为0）" : "不可评估"
                      : `${summary.rate}%`}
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
                {stat("完成状态未知", numText(summary.unknownCompletion),
                  "在分母内", (summary.unknownCompletion ?? 0) > 0)}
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
                数据质量问题：{summary.dataQualityIssues.map((issue) => clean(issue)).join("；")}
              </p>
            )}
            <p className="px-4 pb-3 text-[13px] text-host-muted">
              {clean(summary.rateNote)}
              {summary.denominator === 0
                ? "。正式分母为0，不可评估（不等于达标，也不等于0%）" : ""}
            </p>
            {summary.missingFields.length > 0 && (
              <p className="px-4 pb-3 text-[13px] text-risk-warn">
                规则源未返回字段 {summary.missingFields.length} 项，相关指标按未知处理，不按正常或 0 计算。
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">
                Bundle 分项指标
                {summary.bundleItems.length > 0 && (
                  <span className="ml-auto font-normal">
                    <FilterSelect label="指标" value={filters.bundleItem}
                      onChange={(v) => setFilter("bundleItem", v)}
                      options={[
                        { value: "all", label: "全部指标" },
                        ...summary.bundleItems.map((item) => ({
                          value: item.label, label: item.label,
                        })),
                      ]} />
                  </span>
                )}
              </h2>
              {summary.bundleItems.length ? (
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
                  <table className="data-table">
                    <thead><tr><th>Bundle 项目</th><th>完成 / 适用</th><th className="w-[38%]">完成情况</th></tr></thead>
                    <tbody>
                      {bundleItems.map((item) => {
                        const invalid = item.completed !== null
                          && item.applicable !== null
                          && (item.completed < 0 || item.applicable < 0
                            || item.completed > item.applicable);
                        const pct = !invalid && item.completed !== null && item.applicable
                          ? Math.min(100, Math.round((item.completed / item.applicable) * 100)) : null;
                        return (
                          <tr key={item.label}>
                            <td>{item.label}</td>
                            <td className="tabular-nums">
                              {item.completed === null || item.applicable === null
                                ? "未知" : `${item.completed} / ${item.applicable}`}
                            </td>
                            <td>
                              {invalid ? <span className="text-risk-warn">计数不一致，待核对</span>
                                : item.applicable === 0
                                  ? <span className="text-host-muted">不适用（分母为0）</span>
                                  : pct === null ? <span className="text-host-muted">未知</span> : (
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
                        {point.rate !== null && (
                          <div className="absolute left-0 top-0 h-2.5 rounded bg-host-blue"
                            style={{ width: `${Math.min(100, Math.max(0, point.rate))}%` }} />
                        )}
                      </div>
                      <span className="w-32 shrink-0 text-right tabular-nums">
                        {point.completed === null || point.denominator === null
                          ? "未知"
                          : point.denominator === 0
                            ? "不可评估（分母为0）"
                            : `${point.completed}/${point.denominator}`}
                        {point.rate !== null ? ` · ${point.rate}%`
                          : point.denominator ? " · 比率暂不展示" : ""}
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
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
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
                            {group.rateSuppressed || group.rate == null
                              ? group.denominator === 0
                                ? "不可评估（分母为0）" : "暂不展示"
                              : `${group.rate}%`}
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
                <ul className="scroll-box max-h-[220px] list-disc space-y-1 px-8 py-3 text-[13px] leading-6"
                  tabIndex={0} aria-label={`问题追踪，共 ${summary.issues.length} 条，可滚动`}>
                  {summary.issues.map((issue) => <li key={issue}>{clean(issue)}</li>)}
                </ul>
              ) : (
                <EmptyState inline kind="empty" title="暂无问题记录"
                  detail="不等于无问题，未返回或未审核的问题不在此列" />
              )}
            </section>
          </div>


          <FoldPanel
            title={<>Bundle 时效复盘{demo && <span className="tag-demo">演示</span>}</>}
            hint={!summary.bundleReview
              ? "时效复盘未接入"
              : summary.bundleReview.cases === 0
                ? "暂无可复盘病例"
                : summary.bundleReview.bottlenecks.length > 0
                  ? <>复盘 {summary.bundleReview.cases} 例 · 卡点：<span className="font-semibold text-risk-warn">{summary.bundleReview.bottlenecks[0].label}</span></>
                  : `复盘 ${summary.bundleReview.cases} 例`}
            bodyClassName=""
          >
            {!summary.bundleReview ? (
              <EmptyState inline kind="missing" title="时效复盘未接入"
                detail="规则源未返回各 Bundle 项目的完成时间，实际耗时、卡点与月度分布暂不可评估，不编造数据；分项完成计数见上方。" />
            ) : summary.bundleReview.cases === 0 ? (
              <EmptyState inline kind="missing" title="暂无可复盘病例"
                detail={`已确认纳入且识别时刻已知的病例为 0 例；待人工审核 ${summary.bundleReview.pendingReview} 例不进复盘分母。`} />
            ) : (
              <div className="space-y-3 px-4 py-3">
                <p className="text-[13px] leading-6">
                  复盘病例 {summary.bundleReview.cases} 例（已确认纳入）
                  {summary.bundleReview.pendingReview > 0
                    ? `，待人工审核 ${summary.bundleReview.pendingReview} 例不进复盘分母` : ""}
                  {summary.bundleReview.bottlenecks.length > 0 && (
                    <>；卡点最明显：<strong className="text-risk-warn">
                      {summary.bundleReview.bottlenecks[0].label}
                    </strong>
                    （未达标 {summary.bundleReview.bottlenecks[0].late
                      + summary.bundleReview.bottlenecks[0].missing}
                    /{summary.bundleReview.bottlenecks[0].applicable} 例
                    {summary.bundleReview.bottlenecks[0].avgOverdueMinutes !== null
                      ? `，平均超时 ${summary.bundleReview.bottlenecks[0].avgOverdueMinutes} 分钟` : ""}）
                    {summary.bundleReview.bottlenecks[1]
                      ? `，其次 ${summary.bundleReview.bottlenecks[1].label}` : ""}
                    </>
                  )}
                </p>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Bundle 项目</th><th>时效目标</th><th>目标内</th>
                        <th>超窗</th><th>未记录</th><th>中位耗时</th><th>平均超时</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.bundleReview.items.map((item) => (
                        <tr key={item.code}>
                          <td>{item.label}</td>
                          <td className="tabular-nums">{item.windowHours} 小时</td>
                          <td className="tabular-nums">
                            {item.applicable === 0 ? "不适用"
                              : `${item.withinTarget}/${item.applicable}`
                                + (item.withinRate !== null ? `（${item.withinRate}%）` : "")}
                          </td>
                          <td className={`tabular-nums ${item.late > 0 ? "font-semibold text-risk-warn" : ""}`}>
                            {item.applicable === 0 ? "—" : item.late}
                          </td>
                          <td className={`tabular-nums ${item.missing > 0 ? "font-semibold text-risk-warn" : ""}`}>
                            {item.applicable === 0 ? "—" : item.missing}
                          </td>
                          <td className="tabular-nums">
                            {item.medianMinutes === null ? "无完成记录" : `${item.medianMinutes} 分钟`}
                          </td>
                          <td className="tabular-nums">
                            {item.avgOverdueMinutes === null ? "无超时" : `${item.avgOverdueMinutes} 分钟`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {summary.bundleReview.months.length > 0 && (
                  <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
                    <table className="data-table">
                      <thead>
                        <tr><th>月份（识别时刻）</th><th>病例</th>
                          {summary.bundleReview.items.map((item) => (
                            <th key={item.code}>{item.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {summary.bundleReview.months.map((month) => (
                          <tr key={month.month}>
                            <td className="whitespace-nowrap">{month.month}</td>
                            <td className="tabular-nums">{month.cases}</td>
                            {month.items.map((item) => (
                              <td key={item.code} className="tabular-nums">
                                {item.applicable === 0 ? "不适用"
                                  : `目标内 ${item.withinRate ?? "未知"}%`
                                    + (item.medianMinutes !== null
                                      ? ` · 中位 ${item.medianMinutes} 分钟` : " · 无完成记录")}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-[12.5px] leading-5 text-host-muted">
                  {summary.bundleReview.notes.join("")}
                  {demo ? "演示截面仅覆盖当前月份，历史月份无数据不编造。" : ""}
                </p>
              </div>
            )}
          </FoldPanel>

          <section className="panel">
            <h2 className="panel-title">
              患者明细
              <span className="ml-auto text-[13px] font-normal text-host-muted">
                {patients.length} 人 · 框内滚动看全
              </span>
            </h2>
            <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3">
              {candidateValues.map((value) => (
                <button key={value} type="button"
                  aria-pressed={candidateFilter === value} className={`chip-btn ${candidateFilter === value ? "active" : ""}`}
                  onClick={() => setFilter("candidate", value)}>
                  {value === "all" ? `全部 ${summary.patients.length}`
                    : `${icu05StatusLabel(value)} ${candidateCounts.get(value) ?? 0}`}
                </button>
              ))}
              <input type="search" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索床位/姓名/医疗组" aria-label="搜索患者明细"
                className="ml-auto w-44 max-w-full" />
            </div>
            <div className="px-4 pt-2">
              <FilterBar shown={patients.length} total={summary.patients.length}
                unit="人" activeCount={activeCount} onReset={resetAllFilters}>
                <FilterSelect label="完成状态" value={filters.completion}
                  onChange={(v) => setFilter("completion", v)}
                  options={[
                    { value: "all", label: "全部" },
                    { value: "completed", label: "全部完成" },
                    { value: "incomplete", label: "未全部完成" },
                    { value: "unknown", label: "完成状态未知" },
                  ]} />
              </FilterBar>
            </div>
            <div className="scroll-box max-h-[400px] overflow-x-auto" tabIndex={0} role="region"
              aria-label={`患者明细，${patients.length} 人，可滚动`}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>床位 / 患者</th><th>医疗组</th><th>候选状态</th>
                    <th>Bundle</th>
                  </tr>
                </thead>
                <tbody>
                  {(showAllPatients ? patients : patients.slice(0, 100)).map((p, idx) => (
                    <tr key={`${p.patientId ?? p.bed ?? idx}-${idx}`}>
                      <td className="whitespace-nowrap">
                        {p.patientId && demo ? (
                          <Link prefetch={false} href={`/sepsis?patient=${encodeURIComponent(p.patientId)}`}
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
                          {icu05StatusLabel(p.candidateStatus)}
                        </span>
                      </td>
<td>{clean(p.bundleSummary)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {patients.length > 100 && !showAllPatients && (
                <p className="px-4 py-2 text-[13px] text-host-muted">
                  仅显示前 100 条，共 {patients.length} 条。
                  <button type="button" className="ml-2 font-semibold text-host-blue hover:underline"
                    onClick={() => setShowAllPatients(true)}>显示全部</button>
                </p>
              )}
              {patients.length === 0 && (
                <EmptyState inline kind="empty" title="该筛选下暂无患者明细"
                  detail="切换纳入/完成状态、清除检索或重置筛选后再看" />
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
