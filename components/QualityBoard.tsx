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

const CANDIDATE_LABEL: Record<string, string> = {
  confirmed: "已确认纳入",
  high_probability: "已确认纳入（高概率）",
  probable: "已确认纳入（很可能）",
  pending_review: "待人工审核",
  not_candidate: "不纳入",
  undetermined: "不可评估",
};

export default function QualityBoard({
  mode, summary, unavailableReason,
}: {
  mode: "demo" | "real";
  summary: QualitySummary | null;
  unavailableReason: string | null;
}) {
  const [candidateFilter, setCandidateFilter] = useState("all");
  const [search, setSearch] = useState("");
  const demo = mode === "demo";

  const stat = (label: string, value: string, note?: string, danger = false) => (
    <div className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
      <div className="text-[12px] text-host-muted">{label}</div>
      <div className={`text-[20px] font-bold tabular-nums ${danger ? "text-risk-warn" : ""}`}>
        {value}
      </div>
      {note && <div className="text-[12px] leading-5 text-host-muted">{note}</div>}
    </div>
  );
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

  const trendMax = Math.max(1, ...(summary?.trend.map((t) => t.denominator ?? 0) ?? []));

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">ICU-05 质控{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            感染性休克 Bundle 完成情况 · 正式统计唯一规则源 icu-quality-dashboard（服务端转发，浏览器不直连）
          </span>
          {demo && (
            <span className="border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px text-[12px] font-semibold text-risk-warn">
              演示数据，非正式统计
            </span>
          )}
        </div>
        <div className="mt-3 border border-[#f3c2c2] bg-[#fdecec] px-3 py-2 text-[13px] leading-6 text-[#8a1f1f]">
          <strong>{K01_CONFLICT_NOTICE}</strong>
        </div>
        {summary && (
          <p className="pt-2 text-[13px] text-host-muted">
            数据来源：{summary.source === "demo" ? "DEMO 派生（种子患者）" : "icu-quality-dashboard 规则源接口"}
            {" · "}规则版本：{summary.ruleVersion ?? "未知（规则源未返回）"}
            {" · "}统计周期：{summary.periodLabel}
          </p>
        )}
      </div>

      {!summary ? (
        <section className="panel px-4 py-10 text-center">
          <div className="text-[16px] font-bold text-risk-high">质控规则源未接通</div>
          <p className="pt-2 text-[13px] leading-6 text-host-muted">
            {unavailableReason ?? "真实模式未配置 QUALITY_API_BASE_URL，ICU-05 正式统计未接通。"}
            不回退演示数据、不在前端重算分母。配置 QUALITY_API_BASE_URL 后由服务端转发
            （quality API 未见鉴权，禁止浏览器直连，见 backlog K-09）。
          </p>
        </section>
      ) : (
        <>
          <section className="panel">
            <h2 className="panel-title">
              {demo ? "演示质控汇总（非正式统计）" : "严格口径汇总（pending_review 不进分母）"}
            </h2>
            <div className="grid grid-cols-2 gap-2 px-4 py-3 md:grid-cols-3 xl:grid-cols-6">
              {stat(demo ? "演示分母" : "正式分母（严格口径）", numText(summary.denominator),
                demo ? "confirmed 患者（DEMO）" : summary.denominatorBasis)}
              {stat("正式完成", numText(summary.completed))}
              {stat("正式未完成", numText(summary.incomplete))}
              {stat("完成率",
                summary.rateSuppressed ? "暂不展示" : summary.rate === null ? "不可评估" : `${summary.rate}%`,
                summary.rateNote, summary.rateSuppressed)}
              {stat("待人工审核", numText(summary.pendingReview),
                "pending_review 单独统计，不进正式分母", (summary.pendingReview ?? 0) > 0)}
              {stat("不可评估", numText(summary.notEvaluable),
                "undetermined 等，不等于正常")}
              {stat("数据缺失", numText(summary.missingData),
                "单独统计，不判阴性")}
              {stat("不纳入", numText(summary.excluded))}
              {!demo && stat("规则源原始分母", numText(summary.rawDenominator ?? summary.sourceDenominator),
                summary.denominatorComplete === true
                  ? "透传分项齐全（denominatorComplete=true，人工排除后严格口径）"
                  : summary.denominatorComplete === false
                    ? "透传分项不全（denominatorComplete=false），完成率抑制"
                    : summary.candidateMode
                      ? `candidate_mode=${summary.candidateMode}`
                        + (summary.candidateMode === "active" ? "（含 pending_review）" : "")
                      : "透传完整性/模式未返回")}
            </div>
            {summary.missingFields.length > 0 && (
              <p className="px-4 pb-3 text-[12.5px] font-semibold text-risk-warn">
                规则源未返回字段：{summary.missingFields.join("；")}（前端不推算、不重算分母）
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">Bundle 分项指标{demo ? "（DEMO）" : ""}</h2>
              {summary.bundleItems.length ? (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead><tr><th>Bundle 项目</th><th>完成 / 适用</th><th>说明</th></tr></thead>
                    <tbody>
                      {summary.bundleItems.map((item) => (
                        <tr key={item.label}>
                          <td className="font-semibold">{item.label}</td>
                          <td className="tabular-nums">
                            {item.completed === null || item.applicable === null
                              ? "未知（未返回）" : `${item.completed} / ${item.applicable}`}
                          </td>
                          <td className="text-host-muted">{item.note ?? "暂无说明"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-4 py-4 text-[13px] text-host-muted">Bundle 分项未返回，不编造。</p>
              )}
            </section>

            <section className="panel">
              <h2 className="panel-title">时间趋势{demo ? "（DEMO 模拟）" : "（严格口径分项不足时不展示比率）"}</h2>
              {summary.trend.length ? (
                <div className="space-y-1.5 px-4 py-3 text-[13px]">
                  {summary.trend.map((point) => (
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
                  {!demo && (
                    <p className="pt-1 text-[12.5px] text-host-muted">
                      趋势只展示规则源返回计数；比率口径含 pending_review 时按严格口径不展示。
                    </p>
                  )}
                </div>
              ) : (
                <p className="px-4 py-4 text-[13px] text-host-muted">时间趋势未返回，不编造。</p>
              )}
            </section>
          </div>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="panel">
              <h2 className="panel-title">医疗组对比{demo ? "（DEMO）" : ""}</h2>
              {summary.groups.length ? (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr><th>医疗组</th><th>分母</th><th>完成</th><th>待复核</th><th>说明</th></tr>
                    </thead>
                    <tbody>
                      {summary.groups.map((group) => (
                        <tr key={group.group}>
                          <td className="font-semibold">{group.group}</td>
                          <td className="tabular-nums">{numText(group.denominator)}</td>
                          <td className="tabular-nums">{numText(group.completed)}</td>
                          <td className="tabular-nums">{numText(group.pendingReview)}</td>
                          <td className="text-host-muted">{group.note ?? "暂无说明"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-4 py-4 text-[13px] text-host-muted">医疗组对比未返回，不编造。</p>
              )}
            </section>

            <section className="panel">
              <h2 className="panel-title">问题追踪</h2>
              {summary.issues.length ? (
                <ul className="list-disc space-y-1 px-8 py-3 text-[13px] leading-6">
                  {summary.issues.map((issue) => <li key={issue}>{issue}</li>)}
                </ul>
              ) : (
                <p className="px-4 py-4 text-[13px] text-host-muted">
                  暂无问题记录（无记录不等于无问题，待复核与未完成项见上方汇总）。
                </p>
              )}
            </section>
          </div>

          <section className="panel">
            <h2 className="panel-title">患者明细{demo ? "（DEMO 派生）" : "（规则源返回）"}</h2>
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
                className="ml-auto" />
            </div>
            <div className="overflow-x-auto py-3">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>床位 / 患者</th><th>医疗组</th><th>候选状态</th>
                    <th>Bundle</th><th>问题</th>
                  </tr>
                </thead>
                <tbody>
                  {patients.map((p, idx) => (
                    <tr key={`${p.patientId ?? p.bed ?? idx}-${idx}`}>
                      <td className="whitespace-nowrap">
                        {p.patientId && demo ? (
                          <Link href={`/sepsis?patient=${encodeURIComponent(p.patientId)}`}
                            className="font-semibold text-host-blue hover:underline">
                            {p.bed ?? "床位未知"} {p.name ?? "姓名未知"}
                          </Link>
                        ) : (
                          <span className="font-semibold">
                            {p.bed ?? "床位未知"} {p.name ?? "姓名未知"}
                          </span>
                        )}
                      </td>
                      <td>{p.medicalGroup ?? "医疗组未知"}</td>
                      <td>
                        <span className={`border px-1.5 py-px text-[12px] font-semibold ${
                          p.candidateStatus === "confirmed"
                            ? "border-[#f3c2c2] bg-[#fdecec] text-risk-high"
                            : p.candidateStatus === "pending_review"
                              ? "border-[#f0dcbb] bg-[#fdf3e3] text-risk-warn"
                              : "border-[#d7d5d2] bg-[#f0efed] text-host-muted"
                        }`}>
                          {CANDIDATE_LABEL[p.candidateStatus] ?? icu05StatusLabel(p.candidateStatus)}
                        </span>
                      </td>
                      <td>{p.bundleSummary}</td>
                      <td className="text-host-muted">{p.issue ?? "无问题记录"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {patients.length === 0 && (
                <p className="px-4 py-4 text-[13px] text-host-muted">该筛选下暂无患者明细</p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
