"use client";

/**
 * 患者详情工作台：顶部患者信息 + 左侧页签导航 + 右侧内容。
 * 14 页签共享同一患者/stay 上下文与 asOf 截面。AI 嵌工作流：
 * 病情摘要在概览顶部，交班/查房在患者头入口，预警解释在预警详情，
 * 检验解读在检验页；不再有独立 AI 页签。
 */
import Link from "next/link";
import { icu05StatusLabel } from "@/lib/icu05-denominator";
import { assessmentLevelText, ruleVersionText } from "@/lib/display-text";
import { interventionLabel } from "@/lib/types";
import { useEffect, useMemo, useState } from "react";
import { useFilterParams } from "./useFilterParams";
import RiskBadge from "./RiskBadge";
import FoldPanel from "./FoldPanel";
import { AiDraftBlock, AlertExplainInline } from "./AiFeaturesPanel";
import AntibioticPanel from "./AntibioticPanel";
import SeriesChart, { MultiSeriesChart } from "./SeriesChart";
import {
  ExamList, FluidPanel, InterventionTimeline, LabTable, MedTable,
  OrganCards, SepsisStatusBadge, UnavailableNote, formatDateTime,
  hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { PatientBundle } from "@/lib/platform-data";
import {
  LAB_CATEGORIES, SEPSIS_STATUS_LABEL, classifySepsisStatus, isAbnormal,
  lactateClearance, type LabCategory,
} from "@/lib/workspace-data";
import { buildPrintReport } from "@/lib/print-report";
import {
  bundleCountdown, deteriorationChecks, keyIndicatorChecks, riskChangeLines,
} from "@/lib/clinical-checks";
import { labLatest } from "@/lib/workspace-data";
import { findInfectionEpisodes } from "@/lib/infection";
import {
  ALERT_STATUS_LABEL, METRICS, type MetricCode,
} from "@/lib/types";
import { interventionEventsForMetric } from "@/lib/chart-events";
import { formatDurationMinutes, pendingTimeout } from "@/lib/alert-lifecycle";

/**
 * 14 页签按临床使用频率分两层：常用置前常显，其余折叠到「更多」。
 * id 不变，深链 tab 参数仍可达折叠页签（进入时自动展开）。
 */
export const WORKSPACE_TABS = [
  { id: "overview", label: "病情概览", primary: true },
  { id: "vitals", label: "生命体征", primary: true },
  { id: "monitor", label: "监护参数", primary: true },
  { id: "labs", label: "检验结果", primary: true },
  { id: "exams", label: "检查结果", primary: true },
  { id: "alerts", label: "预警事件", primary: true },
  { id: "meds", label: "用药", primary: true },
  { id: "fluids", label: "出入量", primary: false },
  { id: "vaso", label: "血管活性药", primary: false },
  { id: "vent", label: "呼吸支持", primary: false },
  { id: "organ", label: "器官评估", primary: false },
  { id: "sepsis", label: "脓毒症评估", primary: false },
  { id: "risk", label: "风险预测", primary: false },
  { id: "timeline", label: "临床时间轴", primary: false },
] as const;

const TABS = WORKSPACE_TABS;
type TabId = (typeof TABS)[number]["id"];

export const PRIMARY_TAB_IDS = TABS.filter((t) => t.primary).map((t) => t.id);
export const SECONDARY_TAB_IDS = TABS.filter((t) => !t.primary).map((t) => t.id);
export function isSecondaryTab(id: string): boolean {
  return TABS.some((t) => t.id === id && !t.primary);
}
/** 折叠且当前页签在折叠区时，「更多」按钮带当前页签名并高亮，不藏当前页。 */
export function moreTabsLabel(tab: string, expanded: boolean): string {
  const current = TABS.find((t) => t.id === tab && !t.primary);
  if (!expanded && current) return `更多 · ${current.label} ▸`;
  return expanded ? "更多 ▾" : "更多 ▸";
}

const VITAL_CODES: MetricCode[] = ["hr", "sbp", "dbp", "map", "rr", "spo2", "temp", "gcs", "urine", "fio2"];

export default function PatientWorkspace({
  bundle, initialTab,
}: { bundle: PatientBundle; initialTab?: string }) {
  const { detail, workspace, mode } = bundle;
  const { patient, stay, snapshot } = detail;
  const [tab, setTab] = useState<TabId>(
    TABS.some((t) => t.id === initialTab) ? (initialTab as TabId) : "overview",
  );
  const labFilters = useFilterParams({
    labCat: { defaultValue: "血常规", allowed: LAB_CATEGORIES },
    labCode: { defaultValue: "platelets" },
    labJoint: { defaultValue: "lactate" },
    examCat: { defaultValue: "全部" },
  });
  const labCategory = labFilters.values.labCat as LabCategory;
  const labCode = labFilters.values.labCode;
  const jointCode = labFilters.values.labJoint;
  const examFilter = labFilters.values.examCat;
  const setLabCategory = (v: LabCategory) => labFilters.set("labCat", v);
  const setLabCode = (v: string) => labFilters.set("labCode", v);
  const setJointCode = (v: string) => labFilters.set("labJoint", v);
  const setExamFilter = (v: string) => labFilters.set("examCat", v);
  const [aiPanel, setAiPanel] = useState<"handover" | "rounds" | null>(null);
  // 深链落在折叠页签时自动展开，当前页签可见高亮
  const [moreOpen, setMoreOpen] = useState<boolean>(
    () => initialTab !== undefined && isSecondaryTab(initialTab),
  );

  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);
  const demo = mode === "demo";

  const episodes = useMemo(
    () => findInfectionEpisodes(detail.interventions), [detail.interventions],
  );
  const currentEpisode = [...episodes].reverse()
    .find((e) => e.episodeHour <= snapshot.hour && snapshot.hour - e.episodeHour <= 48);
  const sepsisStatus = classifySepsisStatus({
    triggered: snapshot.sepsis.triggered,
    paired: snapshot.infectionPaired,
    hasEpisode: Boolean(currentEpisode),
    sofaComplete: snapshot.sofa.complete,
    missing: [...snapshot.sepsis.missing, ...snapshot.sofa.missingOrgans],
    earlyWarningLevel: snapshot.earlyWarning.level,
    // 真实历史 stay 无后端评估（不调用当前评估接口），按数据不足不冒充
    backendSepsis: detail.backendAssessment
      ? detail.backendAssessment.sepsis
      : (!demo && detail.isHistorical ? null : undefined),
  });

  // tab 跟随浏览器前进/后退与外部深链变化
  useEffect(() => {
    const onPopState = () => {
      const next = new URLSearchParams(window.location.search).get("tab");
      if (next && TABS.some((t) => t.id === next)) {
        setTab(next as TabId);
        if (isSecondaryTab(next)) setMoreOpen(true);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const selectTab = (next: TabId) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url.toString());
  };

  const metricChart = (code: MetricCode, height = 120) => (
    <SeriesChart
      key={code}
      label={METRICS[code].label} unit={METRICS[code].unit}
      decimals={METRICS[code].decimals} refRange={METRICS[code].ref}
      points={detail.series[code] ?? []} height={height}
      events={interventionEventsForMetric(code, detail.interventions)}
      formatHour={fmtHour}
      source={demo ? "种子观测（演示）" : "适配层观测"}
    />
  );

  const reviewItems: string[] = [];
  if (!snapshot.sofa.complete) {
    reviewItems.push(`SOFA 数据不完整：${[...snapshot.sofa.missingOrgans, ...snapshot.sofa.partialOrgans.map((o) => `${o}不完整`)].join("、")}，需补测/复核`);
  }
  if ((snapshot.latest.lactate ?? 0) >= 2) reviewItems.push("乳酸 ≥2 mmol/L，需复查乳酸并评估灌注");
  if (snapshot.latest.map !== null && snapshot.latest.map !== undefined && snapshot.latest.map < 65) {
    reviewItems.push("MAP <65 mmHg，需复核血流动力学与升压药");
  }
  if ((snapshot.latest.urine ?? 99) < 30) reviewItems.push("尿量 <30 mL/h，需复核肾灌注与容量状态");
  if (workspace.exams.some((e) => e.status === "待回报")) reviewItems.push("培养结果待回报，需追踪并复核抗感染方案");
  const pendingAlerts = detail.alerts.filter((a) => a.status === "pending");
  if (pendingAlerts.length) {
    reviewItems.push(detail.isHistorical
      ? `${pendingAlerts.length} 条历史预警未处置（记录）`
      : `${pendingAlerts.length} 条预警未处理，需在预警中心处置`);
  }
  if (snapshot.staleMetrics.length) {
    reviewItems.push(`观测过期按缺失处理：${snapshot.staleMetrics.map((c) => METRICS[c].label).join("、")}`);
  }

  const sortedStays = [...detail.stays].sort((a, b) => {
    const aCurrent = !a.dischargeTime ? 0 : 1;
    const bCurrent = !b.dischargeTime ? 0 : 1;
    if (aCurrent !== bCurrent) return aCurrent - bCurrent;
    return (b.admitTime ? new Date(b.admitTime).getTime() : -Infinity)
      - (a.admitTime ? new Date(a.admitTime).getTime() : -Infinity);
  });
  const printReport = buildPrintReport({
    mode, patient, stay, snapshot,
    series: detail.series, alerts: detail.alerts,
    sepsisStatusLabel: SEPSIS_STATUS_LABEL[sepsisStatus.status],
  });

  const labItems = workspace.labs.filter((l) => l.category === labCategory);
  const selectedLab = workspace.labs.find((l) => l.code === labCode) ?? labItems[0];
  const jointLab = workspace.labs.find((l) => l.code === jointCode);

  return (
    <>
    <div className="screen-only space-y-3">
      <div className="panel px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link prefetch={false} href="/" className="text-[13px] text-host-blue hover:underline">← 总览</Link>
          <span className="text-[15px] font-semibold tabular-nums">{stay.bed || "床位未知"}</span>
          <span className="page-title">{patient.name || "未命名"}</span>
          <span className="text-host-muted tabular-nums">
            {patient.age === null ? "年龄未知" : `${patient.age}岁`} · {patient.sex || "未知"}
          </span>
          <span>{patient.diagnosis || "诊断未知"}</span>
          <RiskBadge level={snapshot.risk} />
          <SepsisStatusBadge status={sepsisStatus.status} />
          {demo && (
            <span className="tag-demo">演示数据</span>
          )}
          {detail.isHistorical && (
            <span className="rounded border border-[#b9cde8] bg-[#e8f1fd] px-1.5 text-[12px] leading-5 text-[#1558b0]">
              历史住院（已出科）
            </span>
          )}
          <span className="ml-auto text-[13px] text-host-muted tabular-nums">
            SOFA <strong className="text-[18px] text-host-text">
              {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}
            </strong>
            {" · "}qSOFA <strong className="text-[18px] text-host-text">{snapshot.qsofa.total}</strong>
            {" · "}截面 {formatDateTime(snapshot.asOf ?? snapshot.time)}
          </span>
          <button type="button" className={aiPanel === "handover" ? "btn btn-ghost border-host-blue bg-[#e8f1fd]" : "btn btn-ghost"}
            onClick={() => setAiPanel(aiPanel === "handover" ? null : "handover")}>
            交班草稿
          </button>
          <button type="button" className={aiPanel === "rounds" ? "btn btn-ghost border-host-blue bg-[#e8f1fd]" : "btn btn-ghost"}
            onClick={() => setAiPanel(aiPanel === "rounds" ? null : "rounds")}>
            查房要点
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => window.print()}>
            打印报告
          </button>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 pt-1.5 text-[12px] text-host-muted tabular-nums">
          <span>住院号：{patient.admissionNo ?? patient.mrn ?? "未知"}</span>
          <span>医疗组：{patient.medicalGroup ?? "未知"}</span>
          <span>责任医生：{patient.bedDoctor ?? "未知"}</span>
          <span>入科：{stay.admitTime ? formatDateTime(stay.admitTime) : "入科时间未知"}</span>
          {stay.dischargeTime && <span>出科：{formatDateTime(stay.dischargeTime)}</span>}
          <span>评分窗：{snapshot.window}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#e3ecf8] pt-2 text-[12px]">
          <span className="text-host-muted">住院记录</span>
          {sortedStays.map((s) => {
            const historical = Boolean(s.dischargeTime);
            const diagnosis = s.archetype?.startsWith("历史住院：")
              ? s.archetype.replace("历史住院：", "") : null;
            return (
              <Link prefetch={false}
                key={s.id}
                href={`/patients/${encodeURIComponent(patient.id)}?stay=${encodeURIComponent(s.id)}&tab=${tab}`}
                aria-pressed={s.id === stay.id}
                className={`chip-btn tabular-nums ${s.id === stay.id ? "active" : ""}`}
                aria-current={s.id === stay.id ? "page" : undefined}
              >
                {historical ? "历史" : "当前"} {s.bed || "床位未知"} · 入科{" "}
                {s.admitTime ? formatDateTime(s.admitTime) : "未知"}
                {historical
                  ? ` · 出科 ${formatDateTime(s.dischargeTime)}`
                  : " · 在科"}
                {diagnosis ? ` · ${diagnosis}` : ""}
              </Link>
            );
          })}
          {!detail.historyCapability.supported && (
            <span className="text-risk-warn">
              {detail.historyCapability.reason ?? "真实接口暂不支持历史住院"}
            </span>
          )}
        </div>
      </div>

      {aiPanel === "handover" && (
        <AiDraftBlock feature="handover-draft" title="交班草稿"
          patientId={patient.id} stayId={stay.id} demo={demo}
          buttonLabel="生成交班草稿" rows={8} />
      )}
      {aiPanel === "rounds" && (
        <AiDraftBlock feature="rounds-points" title="查房要点"
          patientId={patient.id} stayId={stay.id} demo={demo}
          buttonLabel="生成查房要点" rows={7} />
      )}

      <div className="flex items-start gap-3">
        <nav className="panel sticky top-3 w-36 shrink-0 py-2 max-md:hidden" aria-label="患者工作台页签">
          {TABS.filter((item) => item.primary).map((item) => (
            <button
              key={item.id} type="button"
              className={`tab-btn ${tab === item.id ? "active" : ""}`}
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => selectTab(item.id)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className={`tab-btn ${!moreOpen && isSecondaryTab(tab) ? "active" : ""}`}
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            {moreTabsLabel(tab, moreOpen)}
          </button>
          <div hidden={!moreOpen}>
            {TABS.filter((item) => !item.primary).map((item) => (
              <button
                key={item.id} type="button"
                className={`tab-btn ${tab === item.id ? "active" : ""}`}
                aria-current={tab === item.id ? "page" : undefined}
                onClick={() => selectTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </nav>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="panel flex gap-1 overflow-x-auto px-2 py-2 md:hidden" aria-label="患者工作台页签">
            {TABS.filter((item) => item.primary).map((item) => (
              <button
                key={item.id} type="button"
                aria-pressed={tab === item.id} className={`chip-btn whitespace-nowrap ${tab === item.id ? "active" : ""}`}
                aria-current={tab === item.id ? "page" : undefined}
                onClick={() => selectTab(item.id)}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={!moreOpen && isSecondaryTab(tab)} className={`chip-btn whitespace-nowrap ${!moreOpen && isSecondaryTab(tab) ? "active" : ""}`}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              {moreTabsLabel(tab, moreOpen)}
            </button>
            <span hidden={!moreOpen} className={moreOpen ? "contents" : "hidden"}>
              {TABS.filter((item) => !item.primary).map((item) => (
                <button
                  key={item.id} type="button"
                  aria-pressed={tab === item.id} className={`chip-btn whitespace-nowrap ${tab === item.id ? "active" : ""}`}
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => selectTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </span>
          </div>
          {renderTab()}
        </div>
      </div>
    </div>
    {printSection()}
    </>
  );

  function printSection() {
    const table = (rows: { label: string; value: string; status?: string }[]) => (
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th>{row.label}</th>
              <td>{row.value}</td>
              {row.status !== undefined && <td>{row.status}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    );
    return (
      <div className="print-only print-report" aria-hidden="true">
        <div className="print-header">
          <span>{printReport.header}</span>
          <span>{demo ? "DEMO" : "真实接口数据"}</span>
        </div>
        <h1>{printReport.title}</h1>
        <section><h2>基本信息</h2>{table(printReport.basic)}</section>
        <section><h2>重要生命体征（评估截面）</h2>{table(printReport.vitals)}</section>
        <section><h2>检验趋势摘要（本住院记录）</h2>{table(printReport.labs)}</section>
        <section><h2>器官评估（SOFA 子项）</h2>{table(printReport.organs)}</section>
        <section>
          <h2>脓毒症评估</h2>
          {printReport.sepsis.map((line, i) => <div key={i}>{line}</div>)}
        </section>
        <section><h2>预警记录（本住院记录）</h2>{table(printReport.alerts)}</section>
        <div className="print-footer">
          {printReport.footer.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      </div>
    );
  }


  function bundlePanel() {
    const bundle = bundleCountdown({
      episodeHour: currentEpisode?.episodeHour ?? snapshot.suspectedInfectionHour,
      nowHour: snapshot.hour,
      interventions: detail.interventions,
      lactateHours: (detail.series.lactate ?? []).map((point) => point.hour),
      mapLatest: snapshot.latest.map ?? null,
    });
    return (
      <section className="panel">
        <h2 className="panel-title">
          Bundle 时效倒计时
          <span className="text-[12px] font-normal text-host-muted">
            规则提醒，非正式判定
          </span>
        </h2>
        {bundle.t0Hour === null ? (
          <p className="px-4 py-3 text-[13px] text-risk-warn">
            资料不足：{bundle.missing.join("；")}
          </p>
        ) : (
          <div className="overflow-x-auto px-4 py-3" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
            <table className="data-table">
              <thead>
                <tr><th>项目</th><th>时效窗</th><th>状态</th><th>说明</th></tr>
              </thead>
              <tbody>
                {bundle.items.map((item) => (
                  <tr key={item.code}>
                    <td>{item.label}</td>
                    <td className="tabular-nums">{item.windowHours} 小时</td>
                    <td className={
                      item.status === "overdue" || item.status === "done-late" || item.status === "due"
                        ? "text-risk-warn" : ""
                    }>
                      {item.status === "done" || item.status === "done-late"
                        ? `已记录（${fmtHour(item.doneHour!)}${item.status === "done-late" ? "，超窗" : ""}）`
                        : item.status === "overdue"
                          ? `未记录，已超窗 ${Math.abs(item.remainingMinutes ?? 0)} 分钟`
                          : `未记录，剩余 ${item.remainingMinutes ?? 0} 分钟`}
                    </td>
                    <td className="text-host-muted">{item.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  }

  function clinicalChecksPanel() {
    const deterioration = deteriorationChecks(snapshot.earlyWarning.signals);
    const keyChecks = keyIndicatorChecks({
      latest: snapshot.latest,
      labs: workspace.labs.map((lab) => ({
        code: lab.code, label: lab.label, unit: lab.unit, ref: lab.ref,
        value: labLatest(lab)?.value ?? null, decimals: lab.decimals,
      })),
    });
    const riskLines = riskChangeLines({
      history: detail.scoreHistory,
      nowHour: snapshot.hour,
      sofaNow: snapshot.sofa.total,
      sofaComplete: snapshot.sofa.complete,
      missingOrgans: snapshot.sofa.missingOrgans,
      partialOrgans: snapshot.sofa.partialOrgans,
      subScores: snapshot.sofa.subScores,
      qsofaNow: snapshot.qsofa.total,
    });
    // 按严重度折叠：危急（high）全展开；轻异常默认折叠，点开看核查动作，
    // 避免核查项成墙。无危急时展开最重一项，其余折叠。
    const checkItem = (item: (typeof deterioration)[number]) => (
      <li key={item.code} className="text-[13px] leading-6">
        <span className={`${
          item.level === "high" ? "font-semibold text-risk-high"
            : item.level === "warn" ? "text-risk-warn" : "text-[#92580a]"
        }`}>{item.title}</span>
        <span className="ml-2 tabular-nums text-host-muted">{item.basis}</span>
        <span className="block text-host-muted">{item.action}</span>
      </li>
    );
    const checkList = (items: typeof deterioration, empty: string) => {
      if (items.length === 0) {
        return <p className="text-[13px] text-host-muted">{empty}</p>;
      }
      const rank = { high: 3, warn: 2, watch: 1, stable: 0 } as const;
      const sorted = [...items].sort((a, b) => rank[b.level] - rank[a.level]);
      const shown = sorted.filter((i) => i.level === "high");
      if (shown.length === 0) shown.push(sorted[0]);
      const folded = sorted.filter((i) => !shown.includes(i));
      return (
        <div>
          <ul className="space-y-1.5">{shown.map(checkItem)}</ul>
          {folded.length > 0 && (
            <details className="explain pt-1.5">
              <summary>其余 {folded.length} 项轻异常核查</summary>
              <ul className="space-y-1.5 pt-1.5">{folded.map(checkItem)}</ul>
            </details>
          )}
        </div>
      );
    };
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <section className="panel">
            <h2 className="panel-title">
              恶化趋势核查
              <span className="text-[12px] font-normal text-host-muted">
                趋势规则，非模型预测
              </span>
            </h2>
            <div className="px-4 py-3">
              {checkList(deterioration, "暂无恶化趋势信号（缺失不算正常）")}
            </div>
          </section>
          <section className="panel">
            <h2 className="panel-title">
              关键指标核查
              <span className="text-[12px] font-normal text-host-muted">
                只提示核查，不下医嘱
              </span>
            </h2>
            <div className="px-4 py-3">
              {checkList(keyChecks, "关键指标暂无异常核查项（缺失不算正常）")}
            </div>
          </section>
        </div>
        <FoldPanel title="评分变化解读" hint={riskLines[0]} bodyClassName="">
          <ul className="grid grid-cols-1 gap-x-8 px-4 py-3 pl-9 text-[13px] leading-6 md:grid-cols-2" style={{ listStyleType: "disc" }}>
            {riskLines.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </FoldPanel>
        {bundlePanel()}
      </div>
    );
  }

  function renderTab() {
    switch (tab) {
      case "overview": return overviewTab();
      case "vitals": return (
        <section className="panel">
          <h2 className="panel-title">生命体征趋势</h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-3 px-4 py-3 lg:grid-cols-2">
            {VITAL_CODES.map((code) => metricChart(code, 104))}
          </div>
          {snapshot.staleMetrics.length > 0 && (
            <p className="border-t border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]">
              观测已过期按缺失处理：{snapshot.staleMetrics.map((c) => METRICS[c].label).join("、")}
            </p>
          )}
        </section>
      );
      case "monitor": return monitorTab();
      case "labs": return labsTab();
      case "exams": return (
        <section className="panel">
          <h2 className="panel-title">检查结果</h2>
          <div className="flex flex-wrap gap-1.5 px-4 pt-3">
            {["全部", "培养", "影像", "心电", "超声"].map((f) => (
              <button key={f} type="button" aria-pressed={examFilter === f} className={`chip-btn ${examFilter === f ? "active" : ""}`}
                onClick={() => setExamFilter(f)}>{f}</button>
            ))}
            <Link prefetch={false} href={`/labs?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
              检验检查页 →
            </Link>
          </div>
          <ExamList
            exams={workspace.exams.filter((e) => examFilter === "全部" || e.category === examFilter)}
            ctx={ctx}
          />
          {!demo && <div className="px-4 pb-3"><UnavailableNote items={workspace.unavailable} /></div>}
        </section>
      );
      case "fluids": return (
        <section className="panel">
          <h2 className="panel-title">出入量{!demo ? "（仅尿量接入）" : ""}</h2>
          <FluidPanel workspace={workspace} ctx={ctx} />
        </section>
      );
      case "meds": return (
        <section className="panel">
          <h2 className="panel-title">用药{!demo ? "（抗感染/血管活性药）" : ""}</h2>
          <MedTable medications={workspace.medications} ctx={ctx} latestHour={snapshot.hour} />
          {!demo && <div className="px-4 pb-3"><UnavailableNote items={["非抗感染/血管活性药医嘱接口未接入"]} /></div>}
        </section>
      );
      case "vaso": return vasoTab();
      case "vent": return ventTab();
      case "organ": return organTab();
      case "sepsis": return sepsisTab();
      case "risk": return riskTab();
      case "alerts": return alertsTab();
      case "timeline": return timelineTab();
      default: return null;
    }
  }

  function overviewTab() {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
          <section className="panel xl:col-span-2">
            <h2 className="panel-title">关键指标</h2>
            <div className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-3 lg:grid-cols-5">
              {VITAL_CODES.concat(["lactate"]).map((code) => {
                const value = snapshot.latest[code];
                const abnormal = isAbnormal(value ?? null, METRICS[code].ref);
                const critical = value !== null && value !== undefined && (
                  (code === "map" && value < 65) || (code === "spo2" && value < 90)
                  || (code === "lactate" && value >= 4));
                return (
                  <div key={code} className={`rounded-md border px-2.5 py-1.5 ${critical ? "border-[#f3c2c2] bg-[#fdecec]" : "border-[#e3ecf8] bg-[#f7fafd]"}`}>
                    <div className="text-[12px] text-host-muted">{METRICS[code].label}</div>
                    <div className={`text-[20px] font-semibold leading-7 tabular-nums ${critical ? "text-risk-high" : abnormal ? "text-risk-warn" : ""}`}>
                      {value === null || value === undefined
                        ? "缺失" : value.toFixed(METRICS[code].decimals)}
                      <span className="ml-1 text-[12px] font-normal text-host-muted">{METRICS[code].unit}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 pb-3 lg:grid-cols-2">
              {metricChart("hr", 100)}{metricChart("map", 100)}{metricChart("spo2", 100)}{metricChart("lactate", 100)}
            </div>
          </section>
          <div className="space-y-3">
            <section className="panel">
              <h2 className="panel-title">评分与风险</h2>
              <div className="space-y-1.5 px-4 py-3 text-[13px] leading-6">
                <div>SOFA <strong className="text-[18px] tabular-nums">{snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}</strong> / 24
                  {!snapshot.sofa.complete && <span className="ml-1 text-risk-warn">不完整，总分为下限</span>}</div>
                <div>qSOFA <strong className="text-[18px] tabular-nums">{snapshot.qsofa.total}</strong> / 3
                  {snapshot.qsofa.items.map((i) => (
                    <span key={i.label} className="ml-2 text-host-muted">
                      {i.label} {i.hit === null ? "缺失" : i.hit ? "命中" : "未命中"}
                    </span>
                  ))}</div>
                <div>脓毒症筛查 <SepsisStatusBadge status={sepsisStatus.status} />
                  <span className="ml-2 text-host-muted">{sepsisStatus.reason}</span></div>
                <div>综合风险 <RiskBadge level={snapshot.risk} />
                  {snapshot.riskDetail.uncertain && <span className="ml-1 text-risk-warn">数据不完整，等级为下限</span>}</div>
                <ul className="list-disc pl-5 text-host-muted">
                  {snapshot.riskDetail.reasons.map((r) => <li key={r}>{r}</li>)}
                </ul>
                <div>{workspace.scoreAvailability.map((score) => (
                  <span key={score.key} className="mr-3">
                    {score.label} {score.value === null
                      ? (score.status === "not_connected" ? "未接入" : "未知")
                      : score.value}
                  </span>
                ))}</div>
                <div>24h 尿量 {snapshot.urine24h === null ? "缺失"
                  : `${Math.round(snapshot.urine24h)} mL（覆盖 ${snapshot.urineCoverageHours}/${snapshot.urineExpectedHours}h）`}</div>
              </div>
            </section>
            <section className="panel">
              <h2 className="panel-title">待复核项</h2>
              {reviewItems.length === 0
                ? <p className="px-4 py-3 text-[13px] text-host-muted">暂无待复核项</p>
                : <ul className="list-disc px-4 py-3 pl-9 text-[13px] leading-6">
                    {reviewItems.map((item) => <li key={item}>{item}</li>)}
                  </ul>}
            </section>
          </div>
        </div>
        <AiDraftBlock feature="patient-summary" title="病情摘要"
          patientId={patient.id} stayId={stay.id} demo={demo}
          buttonLabel="生成摘要" rows={6} />
        <AntibioticPanel
          interventions={detail.interventions}
          exams={workspace.exams}
          ctx={ctx}
          suspectedInfectionHour={snapshot.suspectedInfectionHour}
          demo={demo}
        />
        <AiDraftBlock feature="change-attribution" title="病情变化归因"
          patientId={patient.id} stayId={stay.id} demo={demo}
          buttonLabel="生成归因草稿" rows={6} />
        {clinicalChecksPanel()}
        {detail.backendAssessment && (
          <section className="panel">
            <h2 className="panel-title">
              Java 后端评估
              <span className="ml-auto text-[12px] font-normal text-host-muted">
                {ruleVersionText(detail.backendAssessment.ruleVersion)} · 评估时间{" "}
                {formatDateTime(detail.backendAssessment.assessedAt)}
              </span>
            </h2>
            <div className="px-4 py-3 text-[13px] leading-6">
              脓毒症筛查：<strong>
                {detail.backendAssessment.sepsis === true ? "需复核"
                  : detail.backendAssessment.sepsis === false ? "未触发" : "数据不足/不可用"}
              </strong>
              {assessmentLevelText(detail.backendAssessment.level)
                ? `（${assessmentLevelText(detail.backendAssessment.level)}）` : ""}
              {" · "}qSOFA {detail.backendAssessment.qsofa ?? "缺失"}
              {" · "}SOFA 后端未提供自动评分
              {detail.backendAssessment.bundle
                ? ` · ICU-05 Bundle：${icu05StatusLabel(detail.backendAssessment.bundle.status)}` : ""}
              {detail.backendAssessment.evidence.length > 0 && (
                <ul className="list-disc pl-5 text-host-muted">
                  {detail.backendAssessment.evidence.map((e, i) => <li key={i}>{e}</li>)}
                </ul>
              )}
            </div>
          </section>
        )}
      </div>
    );
  }

  function monitorTab() {
    const m = workspace.monitor;
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">
            多参数监护
            <Link prefetch={false} href={`/monitor?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
              监护页 →
            </Link>
          </h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 py-3 lg:grid-cols-2 xl:grid-cols-3">
            {(["hr", "sbp", "map", "rr", "spo2", "temp"] as MetricCode[]).map((code) => metricChart(code))}
            {m.ibp && (
              <SeriesChart label="IBP 平均压" unit="mmHg" decimals={0} refRange={[65, 105]}
                points={m.ibp.map} formatHour={fmtHour} source={m.source}
                events={interventionEventsForMetric("map", detail.interventions)} />
            )}
            {m.cvp && (
              <SeriesChart label="CVP" unit="mmHg" decimals={1} refRange={[2, 6]}
                points={m.cvp} formatHour={fmtHour} source={m.source}
                events={interventionEventsForMetric("map", detail.interventions)} />
            )}
            {m.etco2 && (
              <SeriesChart label="EtCO₂" unit="mmHg" decimals={0} refRange={[35, 45]}
                points={m.etco2} formatHour={fmtHour} source={m.source}
                events={interventionEventsForMetric("spo2", detail.interventions)} />
            )}
          </div>
          {m.unavailable.length > 0 && (
            <div className="px-4 pb-3">
              <UnavailableNote items={m.unavailable.map((u) => `${u.param}：${u.reason}`)} />
            </div>
          )}
        </section>
      </div>
    );
  }

  function labsTab() {
    return (
      <div className="space-y-3">
      <section className="panel">
        <h2 className="panel-title">
          检验结果{!demo ? "（适配层）" : ""}
          <Link prefetch={false} href={`/labs?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            检验检查页 →
          </Link>
        </h2>
        <div className="flex flex-wrap gap-1.5 px-4 pt-3">
          {LAB_CATEGORIES.filter((c) => c !== "培养" && c !== "影像").map((c) => (
            <button key={c} type="button" aria-pressed={labCategory === c} className={`chip-btn ${labCategory === c ? "active" : ""}`}
              onClick={() => {
                setLabCategory(c);
                const first = workspace.labs.find((l) => l.category === c);
                if (first) setLabCode(first.code);
              }}>{c}</button>
          ))}
        </div>
        <div className="px-4 py-3">
          <LabTable items={labItems} ctx={ctx} selectedCode={selectedLab?.code}
            onSelect={setLabCode} />
        </div>
        {selectedLab && (
          <div className="grid grid-cols-1 gap-4 border-t border-[#e3ecf8] px-4 py-3 xl:grid-cols-2">
            <SeriesChart label={selectedLab.label} unit={selectedLab.unit}
              decimals={selectedLab.decimals} refRange={selectedLab.ref}
              points={selectedLab.points} formatHour={fmtHour} source={selectedLab.source} />
            <div>
              <label className="text-[13px] text-host-muted">
                联合趋势对比
                <select className="ml-2" value={jointCode} onChange={(e) => setJointCode(e.target.value)}>
                  {workspace.labs.map((l) => (
                    <option key={l.code} value={l.code}>{l.label}</option>
                  ))}
                </select>
              </label>
              {jointLab && (
                <MultiSeriesChart
                  series={[selectedLab, jointLab].map((l) => ({
                    label: l.label, unit: l.unit, decimals: l.decimals,
                    refRange: l.ref, points: l.points,
                  }))}
                  formatHour={fmtHour}
                />
              )}
              <div className="flex gap-4 pt-1 text-[13px]">
                <Link prefetch={false} href={`/organ?patient=${encodeURIComponent(patient.id)}`} className="font-semibold text-host-blue hover:underline">器官评估 →</Link>
                <Link prefetch={false} href={`/sepsis?patient=${encodeURIComponent(patient.id)}`} className="font-semibold text-host-blue hover:underline">脓毒症专科 →</Link>
              </div>
            </div>
          </div>
        )}
        {!demo && <div className="px-4 pb-3"><UnavailableNote items={workspace.unavailable} /></div>}
      </section>
      <AiDraftBlock feature="lab-interpretation" title="检验异常解读"
        patientId={patient.id} stayId={stay.id} demo={demo}
        buttonLabel="生成检验解读" rows={6} />
      </div>
    );
  }

  function vasoTab() {
    const vasoMeds = workspace.medications.filter((m) => m.category === "血管活性药");
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">血管活性药</h2>
          <MedTable medications={vasoMeds} ctx={ctx} latestHour={snapshot.hour} />
          {vasoMeds.length === 0 && (
            <p className="px-4 pb-3 text-[13px] text-host-muted">
              {demo ? "当前未使用血管活性药（演示）" : "适配层无记录，用药状态未知"}
            </p>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">血流动力学趋势</h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 py-3 lg:grid-cols-2">
            {metricChart("map")}{metricChart("lactate")}{metricChart("hr")}{metricChart("urine")}
          </div>
        </section>
      </div>
    );
  }

  function ventTab() {
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">呼吸支持：{workspace.vent.mode}</h2>
          <div className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-3 lg:grid-cols-5">
            {workspace.vent.params.map((param) => (
              <div key={param.label} className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
                <div className="text-[12px] text-host-muted">{param.label}</div>
                <div className="text-[17px] font-semibold tabular-nums">{param.value}</div>
              </div>
            ))}
          </div>
          <p className="px-4 pb-3 text-[12.5px] text-host-muted">
            {workspace.vent.note}
          </p>
        </section>
        <section className="panel">
          <h2 className="panel-title">氧合与通气趋势</h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 py-3 lg:grid-cols-2">
            {metricChart("spo2")}{metricChart("pfRatio")}{metricChart("fio2")}{metricChart("rr")}
            {workspace.monitor.etco2 && (
              <SeriesChart label="EtCO₂" unit="mmHg" decimals={0} refRange={[35, 45]}
                points={workspace.monitor.etco2} formatHour={fmtHour}
                source={workspace.monitor.source}
                events={interventionEventsForMetric("spo2", detail.interventions)} />
            )}
          </div>
        </section>
      </div>
    );
  }

  function organTab() {
    const organLabels: Record<string, string> = {
      respiratory: "呼吸", coagulation: "凝血", liver: "肝",
      cardiovascular: "心血管", cns: "中枢", renal: "肾",
    };
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">
            多器官评估（SOFA {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`} / 24）
            <span className="ml-auto text-[12px] font-normal text-host-muted">
              评估截面 {formatDateTime(snapshot.asOf ?? snapshot.time)} · {snapshot.window}
            </span>
          </h2>
          <div className="px-4 py-3">
            <OrganCards subScores={snapshot.sofa.subScores} />
          </div>
          {!snapshot.sofa.complete && (
            <p className="border-t border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]">
              {[...snapshot.sofa.missingOrgans, ...snapshot.sofa.partialOrgans.map((o) => `${o}不完整`)].join("、")}
              缺失/不完整，总分为下限。
            </p>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">SOFA 历史评分</h2>
          <div className="px-4 py-3">
            <SeriesChart label="SOFA 总分" unit="分" decimals={0} refRange={[0, 2]}
              points={detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.sofa }))}
              formatHour={fmtHour} source={demo ? "规则计算（演示）" : "本地规则参考"} />
          </div>
          <details className="explain px-4 pb-3">
            <summary className="cursor-pointer text-[13px] font-semibold text-host-blue">
              历史评分明细表
            </summary>
          <div className="overflow-x-auto pt-2" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
            <table className="data-table">
              <thead>
                <tr>
                  <th>时刻</th><th>总分</th>
                  {Object.values(organLabels).map((label) => <th key={label}>{label}</th>)}
                  <th>完整性</th>
                </tr>
              </thead>
              <tbody>
                {detail.scoreHistory.filter((_, i) => i % 4 === 0 || i === detail.scoreHistory.length - 1).map((h) => (
                  <tr key={h.hour}>
                    <td className="tabular-nums">{fmtHour(h.hour)}</td>
                    <td className="font-semibold tabular-nums">{h.sofaComplete ? h.sofa : `≥${h.sofa}`}</td>
                    {Object.keys(organLabels).map((organ) => (
                      <td key={organ} className="tabular-nums">
                        {h.organs[organ] === null || h.organs[organ] === undefined ? "缺失" : h.organs[organ]}
                      </td>
                    ))}
                    <td>{h.sofaComplete ? "完整" : <span className="text-risk-warn">不完整</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </details>
        </section>
      </div>
    );
  }

  function sepsisTab() {
    const clearance = lactateClearance(detail.series.lactate ?? []);
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">
            脓毒症评估（规则筛查，非诊断）
            <Link prefetch={false} href={`/sepsis?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
              脓毒症专科 →
            </Link>
          </h2>
          <div className="space-y-1.5 px-4 py-3 text-[13px] leading-6">
            <div>状态 <SepsisStatusBadge status={sepsisStatus.status} />
              <span className="ml-2 text-host-muted">{sepsisStatus.reason}</span></div>
            <ul className="list-disc pl-5">
              {snapshot.sepsis.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
            <div className="tabular-nums text-host-muted">
              基线 SOFA {snapshot.baselineSofa ?? "缺失"}
              {snapshot.baselineSofa !== null && !snapshot.baselineComplete ? "（不完整）" : ""}
              {" · "}当前 SOFA {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}
              {" · "}峰值 {snapshot.peakSofa ?? "缺失"}
              {" · "}乳酸清除率（窗内首末）{clearance === null ? "缺失" : `${clearance}%`}
              {" · "}缺失项 {snapshot.sepsis.missing.length ? snapshot.sepsis.missing.join("、") : "无"}
            </div>
            <p className="text-host-muted">
              {detail.backendAssessment
                ? "本地规则仅作参考。"
                : "本地规则筛查，需床旁复核。"}
            </p>
          </div>
        </section>
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <section className="panel">
            <h2 className="panel-title">感染事件时间轴</h2>
            <InterventionTimeline
              interventions={detail.interventions} ctx={ctx}
              types={["culture", "antibiotic", "fluid", "norepinephrine", "epinephrine", "dopamine", "dobutamine"]}
            />
            {episodes.length > 0 && (
              <div className="border-t border-[#e3ecf8] px-4 py-2 text-[12.5px] text-host-muted">
                {episodes.map((e, i) => (
                  <div key={i}>
                    事件 {fmtHour(e.episodeHour)}：{e.paired
                      ? `培养 ${e.cultureHour !== null ? fmtHour(e.cultureHour) : "未知"} + 抗生素 ${e.antibioticHour !== null ? fmtHour(e.antibioticHour) : "未知"} 已配对`
                      : "未配对弱信号，不作为触发依据"}
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="panel">
            <h2 className="panel-title">乳酸与血流动力学</h2>
            <div className="space-y-4 px-4 py-3">
              {metricChart("lactate")}{metricChart("map")}
            </div>
          </section>
        </div>
        <section className="panel">
          <h2 className="panel-title">器官功能障碍（子分 ≥2）与待复核项</h2>
          <div className="px-4 py-3 text-[13px] leading-6">
            {snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).length === 0
              ? <div className="text-host-muted">暂无子分 ≥2 的器官（缺失不算正常）</div>
              : (
                <details className="explain">
                  <summary className="cursor-pointer font-semibold text-host-blue">
                    器官子分 ≥2 明细（{snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).length} 项）
                  </summary>
                  <div className="pt-1.5">
                    {snapshot.sofa.subScores.filter((s) => (s.score ?? 0) >= 2).map((s) => (
                      <div key={s.organ}><strong>{s.label}</strong> {s.score} 分 · {s.basis}</div>
                    ))}
                  </div>
                </details>
              )}
            {reviewItems.length > 0 && (
              <ul className="list-disc pt-2 pl-5">
                {reviewItems.map((item) => <li key={item}>{item}</li>)}
              </ul>
            )}
          </div>
        </section>
      </div>
    );
  }

  function riskTab() {
    const model = detail.modelStatus;
    return (
      <div className="space-y-3">
        <section className="panel">
          <h2 className="panel-title">
            风险预测
            <Link prefetch={false} href={`/risk?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
              风险预测页 →
            </Link>
          </h2>
          <div className="px-4 py-3 text-[13px] leading-6">
            <div>
              机器学习模型：
              <strong>{model?.available ? `已启用（${model.label}）` : "未启用"}</strong>
              {model?.detail ? <span className="ml-2 text-host-muted">{model.detail}</span> : null}
            </div>
          </div>
        </section>
        <section className="panel">
          <h2 className="panel-title">
            趋势规则信号
          </h2>
          {snapshot.earlyWarning.signals.length === 0
            ? <p className="px-4 py-3 text-[13px] text-host-muted">暂无趋势预警信号</p>
            : (
              <ul className="divide-y divide-[#e3ecf8]">
                {snapshot.earlyWarning.signals.map((signal) => (
                  <li key={signal.code} className="flex flex-wrap items-baseline gap-3 px-4 py-2 text-[13px]">
                    <RiskBadge level={signal.level} />
                    <span className="font-semibold">{signal.label}</span>
                    <span className="tabular-nums text-host-muted">{signal.evidence}</span>
                  </li>
                ))}
              </ul>
            )}
          <div className="border-t border-[#e3ecf8] px-4 py-3">
            <SeriesChart label="SOFA 总分动态" unit="分" decimals={0} refRange={[0, 2]}
              points={detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.sofa }))}
              formatHour={fmtHour} source="规则计算" />
          </div>
        </section>
      </div>
    );
  }

  function alertsTab() {
    return (
      <section className="panel">
        <h2 className="panel-title">
          预警事件
          <Link prefetch={false} href={`/alerts?patientId=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            预警中心处置 →
          </Link>
        </h2>
        {detail.alerts.length === 0
          ? <p className="px-4 py-4 text-[13px] text-host-muted">未触发预警</p>
          : (
            <div className="divide-y divide-[#e3ecf8]">
              {detail.alerts.map((alert) => {
                const timeout = pendingTimeout(alert, new Date(snapshot.asOf ?? snapshot.time));
                return (
                <div key={alert.id} className="px-4 py-3 text-[13px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <RiskBadge level={alert.level} />
                    <span className="font-semibold">{alert.title}</span>
                    {alert.status === "pending" && (
                      <span className={timeout.level === "critical" ? "font-semibold text-risk-high" : timeout.level === "warn" ? "text-risk-warn" : "text-host-muted"}>
                        {timeout.level === "unknown" ? "未处理时长不可统计" : `未处理 ${formatDurationMinutes(timeout.waitedMinutes)}${timeout.level === "critical" ? " · 超时未处理" : timeout.level === "warn" ? " · 待升级" : ""}`}
                      </span>
                    )}
                    <span className="ml-auto tabular-nums text-host-muted">
                      {alert.time ? `${formatDateTime(alert.time)} 触发` : "触发时间未知"}
                      {" · "}{ALERT_STATUS_LABEL[alert.status]}
                      {alert.handledBy ? ` · ${alert.handledBy}` : ""}
                    </span>
                  </div>
                  <p className="pt-1 leading-6">{alert.evidence.reason}</p>
                  <AlertExplainInline patientId={patient.id} stayId={stay.id} alertId={alert.id} />
                  <details className="explain pt-1">
                    <summary>证据明细</summary>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 pt-2 tabular-nums md:grid-cols-3">
                      <div>基线 SOFA：{alert.evidence.baselineSofa ?? "缺失"}</div>
                      <div>当前 SOFA：{alert.evidence.currentSofa ?? "缺失"}</div>
                      <div>SOFA 变化：{alert.evidence.sofaDelta === null ? "缺失" : `Δ${alert.evidence.sofaDelta >= 0 ? "+" : ""}${alert.evidence.sofaDelta}`}</div>
                      <div>乳酸：{alert.evidence.lactate?.toFixed(1) ?? "缺失"} mmol/L</div>
                      <div>MAP：{alert.evidence.map === null ? "缺失" : Math.round(alert.evidence.map)} mmHg</div>
                      <div>qSOFA：{alert.evidence.qsofa ?? "缺失"}</div>
                      <div>缺失项：{alert.evidence.missing.length ? alert.evidence.missing.join("、") : "无"}</div>
                    </dl>
                    {(alert.history ?? []).length > 0 && (
                      <ul className="pt-2 text-host-muted">
                        {alert.history!.map((h, i) => (
                          <li key={i}>{formatDateTime(h.time)} · {h.kind === "triggered" ? "触发" : h.kind === "escalated" ? "升级" : "状态变更"} · {h.reason}</li>
                        ))}
                      </ul>
                    )}
                  </details>
                </div>
                );
              })}
            </div>
          )}
      </section>
    );
  }

  function timelineTab() {
    const events = [
      ...detail.interventions.map((i) => ({
        hour: i.startHour, kind: "干预", title: interventionLabel(i),
        detail: `${i.dose !== null ? `${i.dose} ${i.doseUnit ?? ""}；` : ""}${i.note}`,
      })),
      ...detail.alerts.map((a) => ({
        hour: a.hour, kind: "预警", title: a.title, detail: a.evidence.reason,
      })),
      ...workspace.exams.filter((e) => e.hour !== null).map((e) => ({
        hour: e.hour!, kind: e.category, title: e.title,
        detail: `${e.result}（${e.status}）`,
      })),
    ].sort((a, b) => a.hour - b.hour);
    return (
      <section className="panel">
        <h2 className="panel-title">
          临床时间轴
          <Link prefetch={false} href={`/timeline?patient=${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            时间轴回放 →
          </Link>
        </h2>
        {events.length === 0
          ? <p className="px-4 py-4 text-[13px] text-host-muted">窗内无事件记录</p>
          : (
            <ol className="relative ml-4 border-l-2 border-[#c9dbfa] py-1">
              {events.map((event, i) => (
                <li key={i} className="relative px-4 py-1.5 text-[13px]">
                  <span className={`absolute -left-[7px] top-2.5 h-3 w-3 rounded-full border-2 border-white ${
                    event.kind === "预警" ? "bg-risk-high" : "bg-host-blue"
                  }`} />
                  <span className="tabular-nums text-host-muted">{fmtHour(event.hour)}</span>
                  <span className="ml-2 border border-[#b9dcf6] bg-[#e5f2fc] px-1 text-[12px] font-semibold text-[#1558b0]">
                    {event.kind}
                  </span>
                  <span className="ml-2 font-semibold">{event.title}</span>
                  <span className="ml-2 text-host-muted">{event.detail}</span>
                </li>
              ))}
            </ol>
          )}
      </section>
    );
  }

}
