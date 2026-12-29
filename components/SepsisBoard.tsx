"use client";

/**
 * 脓毒症专科：全科筛查列表 + 单患者感染时间轴/乳酸/血流动力学/
 * 升压药/SOFA 动态/器官障碍/待复核/依据。规则筛查非诊断；
 * 真实模式正式判定只认 Java 后端，本地规则仅作参考并明示。
 */
import Link from "next/link";
import EmptyState, { PatientEmptyState } from "./EmptyState";
import { icu05StatusLabel } from "@/lib/icu05-denominator";
import { useFilterParams } from "./useFilterParams";
import SeriesChart from "./SeriesChart";
import {
  ExamList, InterventionTimeline, MedTable, PatientPicker, RiskCell,
  SepsisStatusBadge, formatDateTime, hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  SEPSIS_STATUS_LABEL, classifySepsisStatus, lactateClearance,
  type SepsisStatus,
} from "@/lib/workspace-data";
import { findInfectionEpisodes } from "@/lib/infection";
import { METRICS } from "@/lib/types";
import { assessmentLevelText, ruleVersionText } from "@/lib/display-text";
import AntibioticPanel from "./AntibioticPanel";
import { AiDraftBlock } from "./AiFeaturesPanel";

const STATUS_FILTERS: (SepsisStatus | "all")[] = [
  "all", "triggered", "review", "pending", "insufficient", "not-triggered",
];

export default function SepsisBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  const filters = useFilterParams({
    sepsisStatus: { defaultValue: "all", allowed: STATUS_FILTERS },
  });
  const statusFilter = filters.values.sepsisStatus as SepsisStatus | "all";
  const setStatusFilter = (v: SepsisStatus | "all") =>
    filters.set("sepsisStatus", v);
  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const { patient, snapshot } = detail;
  const demo = mode === "demo";
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);

  const rows = overview.items.map((item) => {
    const status = classifySepsisStatus({
      triggered: item.snapshot.sepsis.triggered,
      paired: item.snapshot.infectionPaired,
      hasEpisode: item.snapshot.suspectedInfectionHour !== null,
      sofaComplete: item.snapshot.sofa.complete,
      missing: [...item.snapshot.sepsis.missing, ...item.snapshot.sofa.missingOrgans],
      earlyWarningLevel: item.snapshot.earlyWarning.level,
      // 列表不逐人调用带落盘副作用的后端评估；真实模式列表为规则参考
      backendSepsis: undefined,
    });
    return { item, status };
  });
  const visibleRows = rows.filter(
    (r) => statusFilter === "all" || r.status.status === statusFilter,
  );
  const counts = new Map<SepsisStatus, number>();
  rows.forEach((r) => counts.set(r.status.status, (counts.get(r.status.status) ?? 0) + 1));

  const selectedStatus = classifySepsisStatus({
    triggered: snapshot.sepsis.triggered,
    paired: snapshot.infectionPaired,
    hasEpisode: snapshot.suspectedInfectionHour !== null,
    sofaComplete: snapshot.sofa.complete,
    missing: [...snapshot.sepsis.missing, ...snapshot.sofa.missingOrgans],
    earlyWarningLevel: snapshot.earlyWarning.level,
    backendSepsis: detail.backendAssessment ? detail.backendAssessment.sepsis : undefined,
  });
  const episodes = findInfectionEpisodes(detail.interventions);
  const clearance = lactateClearance(detail.series.lactate ?? []);
  const vasoMeds = workspace.medications.filter((m) => m.category === "血管活性药");
  const reviewItems: string[] = [];
  if (!snapshot.sofa.complete) reviewItems.push(`SOFA 不完整：${[...snapshot.sofa.missingOrgans, ...snapshot.sofa.partialOrgans].join("、")}，需补测`);
  if ((snapshot.latest.lactate ?? 0) >= 2) reviewItems.push("乳酸 ≥2 mmol/L，需复查并评估灌注");
  if (snapshot.latest.map !== null && snapshot.latest.map !== undefined && snapshot.latest.map < 65) {
    reviewItems.push("MAP <65 mmHg，需复核升压药与容量状态");
  }
  if (workspace.exams.some((e) => e.category === "培养" && e.status === "待回报")) {
    reviewItems.push("血培养待回报，需追踪结果");
  }
  if (snapshot.infectionPaired === false && snapshot.suspectedInfectionHour !== null) {
    reviewItems.push("感染证据未配对（培养/抗生素缺一），需补齐");
  }
  const pending = detail.alerts.filter((a) => a.status === "pending").length;
  if (pending) reviewItems.push(`${pending} 条预警未处理`);

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[16px] font-semibold">脓毒症专科{demo ? "（演示）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            规则筛查，非诊断 · 截面 {formatDateTime(overview.asOf ?? overview.time)}
          </span>
          <Link prefetch={false} href={`/patients/${encodeURIComponent(patient.id)}?tab=sepsis`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            患者工作台 →
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pt-3">
          {STATUS_FILTERS.map((status) => (
            <button key={status} type="button"
              aria-pressed={statusFilter === status} className={`chip-btn ${statusFilter === status ? "active" : ""}`}
              onClick={() => setStatusFilter(status)}>
              {status === "all" ? `全部 ${rows.length}` : `${SEPSIS_STATUS_LABEL[status]} ${counts.get(status) ?? 0}`}
            </button>
          ))}
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/sepsis"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
      </div>

      <section className="panel">
        <h2 className="panel-title">
          全科筛查列表{demo ? "" : "（规则参考）"}
          <span className="ml-auto text-[13px] font-normal text-host-muted">
            {visibleRows.length} 人 · 框内滚动看全
          </span>
        </h2>
        <div className="scroll-box max-h-[320px] overflow-x-auto" tabIndex={0} role="region"
          aria-label={`全科筛查列表，${visibleRows.length} 人，可滚动`}>
          <table className="data-table">
            <thead>
              <tr>
                <th>床位 / 患者</th><th>状态</th><th>风险</th><th>SOFA</th>
                <th>基线→当前</th><th>乳酸</th><th>MAP</th><th>升压药</th>
                <th>待处理预警</th><th>依据</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ item, status }) => (
                <tr key={item.patient.id} className={item.patient.id === patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link prefetch={false} href={`/sepsis?patient=${encodeURIComponent(item.patient.id)}`} className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                    <span className="block text-host-muted lg:ml-2 lg:inline">{item.patient.medicalGroup ?? "医疗组未知"}</span>
                  </td>
                  <td><SepsisStatusBadge status={status.status} /></td>
                  <td><RiskCell level={item.snapshot.risk} /></td>
                  <td className="font-semibold tabular-nums">
                    {item.snapshot.sofa.complete ? item.snapshot.sofa.total : `≥${item.snapshot.sofa.total}`}
                  </td>
                  <td className="tabular-nums">
                    {item.snapshot.baselineSofa === null
                      ? "无感染事件"
                      : `${item.snapshot.baselineSofa} → ${item.snapshot.sofa.total}`}
                  </td>
                  <td className={`tabular-nums ${(item.snapshot.latest.lactate ?? 0) >= 2 ? "font-semibold text-risk-warn" : ""}`}>
                    {item.snapshot.latest.lactate?.toFixed(1) ?? "缺失"}
                  </td>
                  <td className={`tabular-nums ${(item.snapshot.latest.map ?? 99) < 65 ? "font-semibold text-risk-high" : ""}`}>
                    {item.snapshot.latest.map === null || item.snapshot.latest.map === undefined
                      ? "缺失" : Math.round(item.snapshot.latest.map)}
                  </td>
                  <td>{item.tags.some((t) => t.label === "升压") ? "使用中" : "未记录"}</td>
                  <td className="tabular-nums">
                    {item.pendingAlertCount > 0
                      ? <Link prefetch={false} href={`/alerts?patientId=${encodeURIComponent(item.patient.id)}`} className="font-semibold text-risk-high hover:underline">
                          {item.pendingAlertCount}
                        </Link>
                      : 0}
                  </td>
                  <td className="min-w-[180px] max-w-[320px] text-host-muted">{status.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visibleRows.length === 0 && (
          <EmptyState inline kind="empty" title="该状态下暂无患者"
            detail="切换上方状态筛选查看其他患者" />
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 评估
          <span className="ml-2"><SepsisStatusBadge status={selectedStatus.status} /></span>
        </h2>
        <div className="space-y-1.5 px-4 py-3 text-[13px] leading-6">
          <div>{selectedStatus.reason}</div>
          <ul className="list-disc pl-5">
            {snapshot.sepsis.reasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
          <div className="tabular-nums text-host-muted">
            基线 SOFA {snapshot.baselineSofa ?? "缺失"}
            {snapshot.baselineSofa !== null && !snapshot.baselineComplete ? "（不完整）" : ""}
            {" · "}当前 {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}
            {" · "}峰值 {snapshot.peakSofa ?? "缺失"}
            {" · "}乳酸清除率（窗内首末）{clearance === null ? "缺失" : `${clearance}%`}
            {" · "}缺失项 {snapshot.sepsis.missing.length ? snapshot.sepsis.missing.join("、") : "无"}
          </div>
          {detail.backendAssessment ? (
            <div className="border border-[#c4e2d0] bg-[#e9f5ee] px-3 py-2">
              Java 后端评估（权威）：{detail.backendAssessment.sepsis === true ? "需复核"
                : detail.backendAssessment.sepsis === false ? "未触发" : "数据不足/不可用"}
              {assessmentLevelText(detail.backendAssessment.level)
                ? `（${assessmentLevelText(detail.backendAssessment.level)}）` : ""}
              {" · "}{ruleVersionText(detail.backendAssessment.ruleVersion)}
              {" · "}{formatDateTime(detail.backendAssessment.assessedAt)}
              {detail.backendAssessment.bundle
                ? ` · ICU-05 Bundle：${icu05StatusLabel(detail.backendAssessment.bundle.status)}` : ""}
            </div>
          ) : (
            <p className="text-host-muted">
              {demo ? "本地规则筛查" : "后端评估未返回"}
            </p>
          )}
        </div>
      </section>

      <AntibioticPanel
        interventions={detail.interventions}
        exams={workspace.exams}
        ctx={ctx}
        suspectedInfectionHour={snapshot.suspectedInfectionHour}
        demo={demo}
      />
      <AiDraftBlock feature="antibiotic-timeliness" title="抗生素时效解读"
        patientId={patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成解读" rows={6} />

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">感染时间轴</h2>
          <InterventionTimeline
            interventions={detail.interventions} ctx={ctx}
            types={["culture", "antibiotic", "fluid", "norepinephrine", "epinephrine", "dopamine", "dobutamine"]}
          />
          {episodes.map((e, i) => (
            <div key={i} className="border-t border-[#e3ecf8] px-4 py-2 text-[12.5px] text-host-muted">
              事件 {fmtHour(e.episodeHour)}：{e.paired
                ? `培养 ${e.cultureHour !== null ? fmtHour(e.cultureHour) : "未知"} + 抗生素 ${e.antibioticHour !== null ? fmtHour(e.antibioticHour) : "未知"} 已配对`
                : "未配对弱信号，不作为触发依据"}
            </div>
          ))}
          <details className="explain border-t border-[#e3ecf8] px-4 py-2.5">
            <summary className="cursor-pointer text-[13px] font-semibold text-host-blue">
              培养结果明细
            </summary>
            <div className="-mx-4 pt-1">
              <ExamList exams={workspace.exams.filter((e) => e.category === "培养")} ctx={ctx} />
            </div>
          </details>
        </section>
        <section className="panel">
          <h2 className="panel-title">乳酸 / 血流动力学 / SOFA 动态</h2>
          <div className="space-y-3 px-4 py-3">
            <SeriesChart label="乳酸" unit="mmol/L" decimals={1} refRange={METRICS.lactate.ref} height={92}
              points={detail.series.lactate ?? []} formatHour={fmtHour}
              source={demo ? "种子观测（演示）" : "适配层观测"} />
            <SeriesChart label="MAP" unit="mmHg" decimals={0} refRange={METRICS.map.ref} height={92}
              points={detail.series.map ?? []} formatHour={fmtHour}
              source={demo ? "种子观测（演示）" : "适配层观测"} />
            <SeriesChart label="SOFA 总分" unit="分" decimals={0} refRange={[0, 2]} height={92}
              points={detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.sofa }))}
              formatHour={fmtHour} source="规则计算" />
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">升压药与器官功能障碍</h2>
          <MedTable medications={vasoMeds} ctx={ctx} latestHour={snapshot.hour} />
          {snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).length === 0 ? (
            <div className="border-t border-[#e3ecf8] px-4 py-3 text-[13px] text-host-muted">
              暂无子分 ≥2 的器官（缺失不算正常）
            </div>
          ) : (
            <details className="explain border-t border-[#e3ecf8] px-4 py-2.5">
              <summary className="cursor-pointer text-[13px] font-semibold text-host-blue">
                器官子分 ≥2 明细（{snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).length} 项）
              </summary>
              <div className="pt-2 text-[13px] leading-6">
                {snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).map((s) => (
                  <div key={s.organ}><strong>{s.label}</strong> {s.score} 分 · {s.basis}</div>
                ))}
              </div>
            </details>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">待复核项</h2>
          {reviewItems.length === 0
            ? <EmptyState inline kind="empty" title="暂无待复核项"
                detail="按当前已返回数据核查，缺失项补齐后可能新增" />
            : (
              <ul className="list-disc px-4 py-3 pl-9 text-[13px] leading-6">
                {reviewItems.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
        </section>
      </div>

      <AiDraftBlock feature="similar-cases" title="相似病例检索摘要"
        patientId={patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="检索同类病例" rows={6} />
    </div>
  );
}
