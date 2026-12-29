"use client";

/** 检验检查：分类、最新/趋势/参考/异常/时间/来源、联合趋势、SOFA/脓毒症入口。 */
import Link from "next/link";
import EmptyState, { PatientEmptyState } from "./EmptyState";
import { useState } from "react";
import SeriesChart, { MultiSeriesChart } from "./SeriesChart";
import { AiDraftBlock } from "./AiFeaturesPanel";
import {
  ExamList, LabTable, PatientPicker, UnavailableNote, formatDateTime,
  hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  LAB_CATEGORIES, isAbnormal, labLatest, lactateClearance,
  type ExamResult, type LabCategory, type LabItem,
} from "@/lib/workspace-data";
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import type { FilterSpec } from "@/lib/filter-params";

/**
 * 多条件筛选（类别页签 + 异常 + 时间窗，URL 同步）：
 * - 类别与页签同一状态，不另设一套；默认血常规（原页签默认）。
 * - 异常按现有参考范围口径（isAbnormal）；检验无危急分级口径，
 *   不自创危急阈值。缺失（无最新值）或参考未知单列「缺失/未判定」，
 *   不算正常。
 * - 时间窗按最新检测点的 hour 相对截面 hour（演示/真实同轴，
 *   Point.hour 为必填字段）；无最新值即无检测时间，设窗时不纳入。
 */
export const LAB_FILTER_SPEC: FilterSpec = {
  labCat: { defaultValue: "血常规", allowed: LAB_CATEGORIES },
  labAbn: { defaultValue: "all", allowed: ["all", "abnormal", "normal", "missing"] },
  labWin: { defaultValue: "all", allowed: ["all", "6", "24", "72"] },
  labCode: { defaultValue: "platelets" },
  labJoint: { defaultValue: "lactate" },
};

export type LabAbnormalState = "abnormal" | "normal" | "missing";

export function labAbnormalState(item: LabItem): LabAbnormalState {
  const latest = labLatest(item);
  if (!latest || !item.ref) return "missing";
  return isAbnormal(latest.value, item.ref) ? "abnormal" : "normal";
}

/** hour 是否落在截面前 windowHours 内；无时间（null）设窗时不纳入 */
export function withinLabWindow(
  hour: number | null, windowHours: number | null, snapshotHour: number,
): boolean {
  if (windowHours === null) return true;
  return hour !== null && hour >= snapshotHour - windowHours;
}

export function filterLabItems(
  items: LabItem[],
  args: {
    category: LabCategory;
    abnormal: string;
    windowHours: number | null;
    snapshotHour: number;
  },
): LabItem[] {
  return items.filter((item) => {
    if (item.category !== args.category) return false;
    if (args.abnormal !== "all" && labAbnormalState(item) !== args.abnormal) {
      return false;
    }
    const latest = labLatest(item);
    return withinLabWindow(latest?.hour ?? null, args.windowHours, args.snapshotHour);
  });
}

/** 培养/影像无异常判定口径，只按类别与时间窗（hour 可为 null）筛选 */
export function filterExamItems(
  exams: ExamResult[],
  args: { category: LabCategory; windowHours: number | null; snapshotHour: number },
): ExamResult[] {
  return exams.filter((exam) =>
    exam.category === args.category
    && withinLabWindow(exam.hour, args.windowHours, args.snapshotHour));
}

export default function LabsBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  const filters = useFilterParams(LAB_FILTER_SPEC);
  const category = filters.values.labCat as LabCategory;
  const code = filters.values.labCode;
  const jointCode = filters.values.labJoint;
  const setCode = (v: string) => filters.set("labCode", v);
  const setJointCode = (v: string) => filters.set("labJoint", v);
  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const { patient, snapshot } = detail;
  const demo = mode === "demo";
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);

  const isExamCategory = category === "培养" || category === "影像";
  const windowHours = filters.values.labWin === "all"
    ? null : Number(filters.values.labWin);
  const categoryItems = workspace.labs.filter((l) => l.category === category);
  const visibleItems = filterLabItems(workspace.labs, {
    category, abnormal: filters.values.labAbn,
    windowHours, snapshotHour: snapshot.hour,
  });
  const categoryExams = workspace.exams.filter((e) => e.category === category);
  const visibleExams = filterExamItems(workspace.exams, {
    category, windowHours, snapshotHour: snapshot.hour,
  });
  const selected = categoryItems.find((l) => l.code === code) ?? categoryItems[0];
  const joint = workspace.labs.find((l) => l.code === jointCode);
  const abnormalCount = workspace.labs.filter((l) => {
    const latest = labLatest(l);
    return latest ? isAbnormal(latest.value, l.ref) : false;
  }).length;
  const clearance = lactateClearance(detail.series.lactate ?? []);

  const pickCategory = (next: LabCategory) => {
    filters.set("labCat", next);
    const first = workspace.labs.find((l) => l.category === next);
    if (first) setCode(first.code);
  };

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[16px] font-semibold">检验检查{demo ? "（演示）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 异常指标 {abnormalCount} 项
            {" · "}截面 {formatDateTime(snapshot.asOf ?? snapshot.time)}
            {clearance !== null ? ` · 乳酸清除率（窗内首末）${clearance}%` : ""}
          </span>
          <span className="ml-auto flex gap-4 text-[13px] font-semibold">
            <Link prefetch={false} href={`/organ?patient=${encodeURIComponent(patient.id)}`} className="text-host-blue hover:underline">SOFA 器官评估 →</Link>
            <Link prefetch={false} href={`/sepsis?patient=${encodeURIComponent(patient.id)}`} className="text-host-blue hover:underline">脓毒症专科 →</Link>
            <Link prefetch={false} href={`/patients/${encodeURIComponent(patient.id)}?tab=labs`} className="text-host-blue hover:underline">患者工作台 →</Link>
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
              <button key={c} type="button" aria-pressed={category === c} className={`chip-btn ${category === c ? "active" : ""}`}
                onClick={() => pickCategory(c)}>
                {c}{count ? ` ${count}` : " 无数据"}
              </button>
            );
          })}
        </div>
        <div className="px-4 pt-3">
          <FilterBar
            shown={isExamCategory ? visibleExams.length : visibleItems.length}
            total={isExamCategory ? categoryExams.length : categoryItems.length}
            unit="项" activeCount={filters.activeCount} onReset={filters.reset}
          >
            {!isExamCategory && (
              <FilterSelect label="异常" value={filters.values.labAbn}
                onChange={(v) => filters.set("labAbn", v)}
                options={[
                  { value: "all", label: "全部" },
                  { value: "abnormal", label: "仅异常" },
                  { value: "normal", label: "仅正常" },
                  { value: "missing", label: "缺失/未判定" },
                ]} />
            )}
            <FilterSelect label="时间窗" value={filters.values.labWin}
              onChange={(v) => filters.set("labWin", v)}
              options={[
                { value: "all", label: "全部时间" },
                { value: "6", label: "近 6 小时" },
                { value: "24", label: "近 24 小时" },
                { value: "72", label: "近 72 小时" },
              ]} />
            {isExamCategory && (
              <span className="text-[13px] text-host-muted">
                培养/影像无异常判定，仅按时间窗筛选；无检测时间的不纳入时间窗
              </span>
            )}
          </FilterBar>
        </div>

        {isExamCategory ? (
          visibleExams.length === 0 && categoryExams.length > 0 ? (
            <EmptyState inline kind="empty" title="该时间窗内无记录"
              detail="无检测时间的记录不纳入时间窗，不按已回报处理" />
          ) : (
            <ExamList exams={visibleExams} ctx={ctx} />
          )
        ) : (
          <>
            <div className="px-4 pb-3">
              <LabTable items={visibleItems} ctx={ctx}
                selectedCode={selected?.code} onSelect={setCode} />
              {visibleItems.length === 0 && categoryItems.length > 0 && (
                <EmptyState inline kind="empty" title="当前筛选下无指标"
                  detail="缺失或未回报的指标不算正常；无检测时间的指标不纳入时间窗" />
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
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <AiDraftBlock feature="lab-interpretation" title="检验异常解读"
        patientId={patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成检验解读" rows={6} />

      <section className="panel">
        <h2 className="panel-title">
          全部异常指标
          <span className="ml-auto text-[13px] font-normal text-host-muted">
            共 {abnormalCount} 项 · 框内滚动看全
          </span>
        </h2>
        <div className="px-4 py-3">
          <LabTable scrollClassName="max-h-[440px]"
            items={workspace.labs.filter((l) => {
              const latest = labLatest(l);
              return latest ? isAbnormal(latest.value, l.ref) : false;
            })}
            ctx={ctx} selectedCode={selected?.code}
            onSelect={(next) => {
              setCode(next);
              const item = workspace.labs.find((l) => l.code === next);
              if (item) filters.set("labCat", item.category);
            }}
          />
        </div>
      </section>
    </div>
  );
}
