"use client";

/**
 * 风险预测：七任务趋势规则信号（非 ML）。
 * 模型未启用时明确显示「模型未启用，暂无有效预测」，不输出概率、
 * 不用固定分数冒充；等级来自 lib/risk-view.ts 可解释规则与证据链。
 */
import Link from "next/link";
import { useState } from "react";
import SeriesChart, { MultiSeriesChart } from "./SeriesChart";
import {
  PatientPicker, formatDateTime, hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  RISK_TASKS, RISK_TASK_LEVEL_LABEL, buildRiskTasks, riskInputFromSnapshot,
  type RiskTaskCode, type RiskTaskLevel,
} from "@/lib/risk-view";
import { METRICS, type MetricCode } from "@/lib/types";

const LEVEL_STYLE: Record<RiskTaskLevel, string> = {
  high: "bg-[#fdecec] text-risk-high border-[#f3c2c2]",
  warn: "bg-[#fdf3e3] text-risk-warn border-[#f0dcbb]",
  watch: "bg-[#fbf6e0] text-risk-watch border-[#ece0b0]",
  stable: "bg-[#e9f5ee] text-risk-stable border-[#c4e2d0]",
  insufficient: "bg-[#f0efed] text-host-muted border-[#d7d5d2]",
};

export function TaskLevelBadge({ level }: { level: RiskTaskLevel }) {
  return (
    <span className={`inline-block whitespace-nowrap border px-1.5 py-px text-[12px] font-semibold leading-5 ${LEVEL_STYLE[level]}`}>
      {RISK_TASK_LEVEL_LABEL[level]}
    </span>
  );
}

const TASK_SERIES: Record<RiskTaskCode, MetricCode[]> = {
  sepsis: ["lactate", "temp"],
  shock: ["map", "lactate"],
  respiratory: ["pfRatio", "spo2"],
  aki: ["creatinine", "urine"],
  circulatory: ["map", "hr"],
  organ: ["creatinine", "platelets"],
  overall: ["map", "spo2"],
};

export default function RiskBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, mode } = bundle;
  const [taskFilter, setTaskFilter] = useState<RiskTaskCode | "all">("all");
  const [selectedTask, setSelectedTask] = useState<RiskTaskCode>("sepsis");
  if (!detail) {
    return <div className="panel px-4 py-10 text-center text-host-muted">{bundle.patientNotFound ? `患者不存在或已出科（${bundle.patientNotFound}），请从总览重新选择` : "暂无在院患者数据"}</div>;
  }
  const demo = mode === "demo";
  const { patient, snapshot } = detail;
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);
  const modelStatus = overview.modelStatus ?? detail.modelStatus;
  const modelAvailable = modelStatus?.available === true;

  const rows = overview.items.map((item) => ({
    item,
    tasks: buildRiskTasks(riskInputFromSnapshot({
      snapshot: item.snapshot,
      interventions: null,
      snapshotHour: item.snapshot.hour,
      tags: item.tags,
      tagsDefinitive: demo,
    })),
  }));
  const selectedTasks = buildRiskTasks(riskInputFromSnapshot({
    snapshot,
    interventions: detail.interventions,
    snapshotHour: snapshot.hour,
  }));
  const current = selectedTasks.find((t) => t.code === selectedTask) ?? selectedTasks[0];
  const visibleRows = taskFilter === "all" ? rows : rows.filter((r) => {
    const level = r.tasks.find((t) => t.code === taskFilter)?.level;
    return level === "high" || level === "warn" || level === "watch";
  });

  const sofaPoints = detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.sofa }));
  const qsofaPoints = detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.qsofa }));

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">风险预测{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            七任务趋势规则信号（非机器学习模型，不输出预测概率）· 截面 {formatDateTime(overview.asOf ?? overview.time)}
          </span>
          <Link href={`/patients/${encodeURIComponent(patient.id)}`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            患者工作台 →
          </Link>
        </div>
        <div className={`mt-3 border px-3 py-2 text-[13px] leading-6 ${
          modelAvailable
            ? "border-[#c4e2d0] bg-[#e9f5ee] text-[#1e6b3c]"
            : "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]"
        }`}>
          {modelAvailable ? (
            <>
              后端模型状态：{modelStatus?.label}
              {modelStatus?.version ? `（版本 ${modelStatus.version}）` : ""}
              {modelStatus?.detail ? `；${modelStatus.detail}` : ""}
              。单患者模型预测结果接口尚未接入本页，下方仍为趋势规则信号，不冒充模型输出。
            </>
          ) : (
            <>
              <strong>模型未启用，暂无有效预测。</strong>
              {demo
                ? "演示模式无 ML 模型；"
                : `后端 models/status：${modelStatus ? `${modelStatus.label}${modelStatus.detail ? `（${modelStatus.detail}）` : ""}` : "未返回模型状态"}；`}
              下方为确定性趋势规则信号（等级 + 证据链），非 ML 预测，不含概率与固定分数。
            </>
          )}
          <span className="block">
            模型名/版本：{modelStatus?.version ?? "未知（未启用）"} · 预测时间：{modelAvailable ? "单患者预测接口未接入" : "无（模型未启用）"}
            · 规则评估时间：{formatDateTime(snapshot.time)}
          </span>
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/risk"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
      </div>

      <section className="panel">
        <h2 className="panel-title">全科七任务规则信号</h2>
        <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3">
          <button type="button" className={`chip-btn ${taskFilter === "all" ? "active" : ""}`}
            onClick={() => setTaskFilter("all")}>
            全部患者 {rows.length}
          </button>
          {RISK_TASKS.map((task) => {
            const count = rows.filter((r) => {
              const level = r.tasks.find((t) => t.code === task.code)?.level;
              return level === "high" || level === "warn" || level === "watch";
            }).length;
            return (
              <button key={task.code} type="button"
                className={`chip-btn ${taskFilter === task.code ? "active" : ""}`}
                onClick={() => { setTaskFilter(task.code); setSelectedTask(task.code); }}>
                {task.label} 关注以上 {count}
              </button>
            );
          })}
          {taskFilter !== "all" && (
            <span className="text-[12.5px] text-host-muted">筛选：该任务关注以上患者</span>
          )}
        </div>
        <div className="overflow-x-auto px-0 py-3">
          <table className="data-table">
            <thead>
              <tr>
                <th>床位 / 患者</th>
                {RISK_TASKS.map((t) => <th key={t.code}>{t.label}</th>)}
                <th>完整性（选中任务）</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ item, tasks }) => (
                <tr key={item.patient.id} className={item.patient.id === patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td className="whitespace-nowrap">
                    <Link href={`/risk?patient=${encodeURIComponent(item.patient.id)}`}
                      className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                    <span className="ml-2 text-host-muted">{item.patient.medicalGroup ?? "医疗组未知"}</span>
                  </td>
                  {tasks.map((task) => (
                    <td key={task.code}>
                      <Link href={`/risk?patient=${encodeURIComponent(item.patient.id)}`}
                        title={`${item.stay.bed ?? "床位未知"} ${item.patient.name ?? "姓名未知"} · ${task.label}：${task.applicability}；${task.applicabilityReason}`}
                        onClick={() => setSelectedTask(task.code)}>
                        <TaskLevelBadge level={task.level} />
                      </Link>
                    </td>
                  ))}
                  <td className="tabular-nums text-host-muted">
                    {(() => {
                      const t = tasks.find((x) => x.code === selectedTask)!;
                      return `${t.completeness.present}/${t.completeness.total}`
                        + (t.completeness.missing.length ? `（缺 ${t.completeness.missing.join("、")}）` : "");
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visibleRows.length === 0 && (
            <p className="px-4 py-4 text-[13px] text-host-muted">该任务下暂无关注以上患者</p>
          )}
        </div>
      </section>

      <section className="panel">
        <h2 className="panel-title">{detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 单患者任务详情</h2>
        <div className="flex flex-wrap gap-1.5 px-4 pt-3">
          {selectedTasks.map((task) => (
            <button key={task.code} type="button"
              className={`chip-btn ${selectedTask === task.code ? "active" : ""}`}
              onClick={() => setSelectedTask(task.code)}>
              {task.label} · {RISK_TASK_LEVEL_LABEL[task.level]}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 px-4 py-3 xl:grid-cols-2">
          <div className="text-[13px] leading-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold">{current.label}</span>
              <TaskLevelBadge level={current.level} />
              <span className="text-host-muted">
                模型目标窗口 {current.modelWindow}{modelAvailable ? "" : "（模型未启用）"}· 趋势规则窗 {current.trendWindow}
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-2">
              <div className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
                <dt className="text-[12px] text-host-muted">适用状态</dt>
                <dd className="font-semibold">{current.applicability}</dd>
                <dd className="text-[12.5px] text-host-muted">{current.applicabilityReason}</dd>
              </div>
              <div className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
                <dt className="text-[12px] text-host-muted">数据完整性</dt>
                <dd className="font-semibold tabular-nums">
                  {current.completeness.present}/{current.completeness.total}
                </dd>
                <dd className="text-[12.5px] text-host-muted">
                  {current.completeness.missing.length
                    ? `缺失：${current.completeness.missing.join("、")}` : "所需输入齐全"}
                </dd>
              </div>
            </dl>
            <h3 className="pt-3 font-semibold">影响因素（规则证据）</h3>
            <ul className="list-disc pl-5">
              {current.factors.map((factor, idx) => (
                <li key={idx}>
                  <span className={
                    factor.direction === "adverse" ? "font-semibold text-risk-warn"
                      : factor.direction === "missing" ? "font-semibold text-host-muted"
                        : factor.direction === "protective" ? "text-risk-stable" : ""
                  }>
                    {factor.label}
                  </span>
                  ：{factor.evidence}
                </li>
              ))}
            </ul>
            <h3 className="pt-3 font-semibold">相关数据</h3>
            <p>{current.relatedData.join("；")}。</p>
            <p className="pt-2 text-[12.5px] text-host-muted">
              趋势规则评估，非机器学习模型；等级为当前趋势信号分层，不是未来事件概率。
              {demo ? "演示数据为模拟生成。" : "真实模式正式临床判定认 Java 后端，本页规则仅作趋势参考。"}
            </p>
          </div>
          <div className="space-y-4">
            <div>
              <h3 className="pb-1 text-[13px] font-semibold">趋势信号历史：SOFA / qSOFA 变化曲线</h3>
              <MultiSeriesChart
                formatHour={fmtHour}
                series={[
                  { label: "SOFA", unit: "分", decimals: 0, refRange: [0, 2], points: sofaPoints },
                  { label: "qSOFA", unit: "分", decimals: 0, refRange: [0, 1], points: qsofaPoints },
                ]}
              />
            </div>
            {TASK_SERIES[current.code].map((code) => (
              <SeriesChart
                key={code}
                label={METRICS[code].label}
                unit={METRICS[code].unit}
                decimals={METRICS[code].decimals}
                refRange={METRICS[code].ref}
                points={detail.series[code] ?? []}
                formatHour={fmtHour}
                source={demo ? "种子观测（DEMO）" : "适配层观测"}
                height={110}
              />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
