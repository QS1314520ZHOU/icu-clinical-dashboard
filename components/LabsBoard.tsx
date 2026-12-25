"use client";

/** 检验检查：分类、最新/趋势/参考/异常/时间/来源、联合趋势、SOFA/脓毒症入口。 */
import Link from "next/link";
import { useState } from "react";
import SeriesChart, { MultiSeriesChart } from "./SeriesChart";
import {
  ExamList, LabTable, PatientPicker, UnavailableNote, formatDateTime,
  hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  LAB_CATEGORIES, isAbnormal, labLatest, lactateClearance,
  type LabCategory,
} from "@/lib/workspace-data";

export default function LabsBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  const [category, setCategory] = useState<LabCategory>("血常规");
  const [code, setCode] = useState<string>("platelets");
  const [jointCode, setJointCode] = useState<string>("lactate");
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  if (!detail || !workspace) {
    return <div className="panel px-4 py-10 text-center text-host-muted">{bundle.patientNotFound ? `患者不存在或已出科（${bundle.patientNotFound}），请从总览重新选择` : "暂无在院患者数据"}</div>;
  }
  const { patient, snapshot } = detail;
  const demo = mode === "demo";
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);

  const categoryItems = workspace.labs.filter((l) => l.category === category);
  const visibleItems = onlyAbnormal
    ? categoryItems.filter((l) => {
      const latest = labLatest(l);
      return latest ? isAbnormal(latest.value, l.ref) : false;
    })
    : categoryItems;
  const selected = workspace.labs.find((l) => l.code === code) ?? categoryItems[0];
  const joint = workspace.labs.find((l) => l.code === jointCode);
  const abnormalCount = workspace.labs.filter((l) => {
    const latest = labLatest(l);
    return latest ? isAbnormal(latest.value, l.ref) : false;
  }).length;
  const clearance = lactateClearance(detail.series.lactate ?? []);

  const pickCategory = (next: LabCategory) => {
    setCategory(next);
    const first = workspace.labs.find((l) => l.category === next);
    if (first) setCode(first.code);
  };

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">检验检查{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 异常指标 {abnormalCount} 项
            {" · "}截面 {formatDateTime(snapshot.asOf ?? snapshot.time)}
            {clearance !== null ? ` · 乳酸清除率（窗内首末）${clearance}%` : ""}
          </span>
          <span className="ml-auto flex gap-4 text-[13px] font-semibold">
            <Link href={`/organ?patient=${encodeURIComponent(patient.id)}`} className="text-host-blue hover:underline">SOFA 器官评估 →</Link>
            <Link href={`/sepsis?patient=${encodeURIComponent(patient.id)}`} className="text-host-blue hover:underline">脓毒症专科 →</Link>
            <Link href={`/patients/${encodeURIComponent(patient.id)}?tab=labs`} className="text-host-blue hover:underline">患者工作台 →</Link>
          </span>
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/labs"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
      </div>

      {!demo && <UnavailableNote items={workspace.unavailable} />}

      <section className="panel">
        <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3">
          {LAB_CATEGORIES.map((c) => {
            const count = c === "培养" || c === "影像"
              ? workspace.exams.filter((e) => e.category === c).length
              : workspace.labs.filter((l) => l.category === c).length;
            return (
              <button key={c} type="button" className={`chip-btn ${category === c ? "active" : ""}`}
                onClick={() => pickCategory(c)}>
                {c}{count ? ` ${count}` : " 无数据"}
              </button>
            );
          })}
          <label className="ml-auto flex items-center gap-1.5 text-[13px] text-host-muted">
            <input type="checkbox" checked={onlyAbnormal}
              disabled={category === "培养" || category === "影像"}
              onChange={(e) => setOnlyAbnormal(e.target.checked)} />
            只看异常{(category === "培养" || category === "影像") ? "（培养/影像不适用）" : ""}
          </label>
        </div>

        {category === "培养" || category === "影像" ? (
          <ExamList exams={workspace.exams.filter((e) => e.category === category)} ctx={ctx} />
        ) : (
          <>
            <div className="px-4 py-3">
              <LabTable items={visibleItems} ctx={ctx}
                selectedCode={selected?.code} onSelect={setCode} />
              {onlyAbnormal && visibleItems.length === 0 && (
                <p className="pt-2 text-[13px] text-host-muted">该分类最新值无异常（缺失项不算正常，取消筛选查看）</p>
              )}
            </div>
            {selected && (
              <div className="grid grid-cols-1 gap-4 border-t border-[#e3ecf8] px-4 py-3 xl:grid-cols-2">
                <SeriesChart label={selected.label} unit={selected.unit}
                  decimals={selected.decimals} refRange={selected.ref}
                  points={selected.points} formatHour={fmtHour} source={selected.source} />
                <div>
                  <label className="text-[13px] text-host-muted">
                    联合趋势对比
                    <select className="ml-2" value={jointCode} onChange={(e) => setJointCode(e.target.value)}>
                      {workspace.labs.map((l) => (
                        <option key={l.code} value={l.code}>{l.category} · {l.label}</option>
                      ))}
                    </select>
                  </label>
                  {joint && (
                    <MultiSeriesChart
                      series={[selected, joint].map((l) => ({
                        label: l.label, unit: l.unit, decimals: l.decimals,
                        refRange: l.ref, points: l.points,
                      }))}
                      formatHour={fmtHour}
                    />
                  )}
                  {selected.link && (
                    <p className="pt-1 text-[12.5px] text-host-muted">
                      关联：{selected.link}，见
                      <Link href={`/organ?patient=${encodeURIComponent(patient.id)}`} className="mx-1 font-semibold text-host-blue hover:underline">器官评估</Link>
                      与
                      <Link href={`/sepsis?patient=${encodeURIComponent(patient.id)}`} className="mx-1 font-semibold text-host-blue hover:underline">脓毒症专科</Link>
                    </p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">全部异常指标（最新值）</h2>
        <div className="px-4 py-3">
          <LabTable
            items={workspace.labs.filter((l) => {
              const latest = labLatest(l);
              return latest ? isAbnormal(latest.value, l.ref) : false;
            })}
            ctx={ctx} selectedCode={selected?.code}
            onSelect={(next) => {
              setCode(next);
              const item = workspace.labs.find((l) => l.code === next);
              if (item) setCategory(item.category);
            }}
          />
        </div>
      </section>
    </div>
  );
}
