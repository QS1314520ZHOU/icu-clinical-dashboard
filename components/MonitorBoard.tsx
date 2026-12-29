"use client";

/** 多参数监护：选患者、参数同屏趋势、异常标识/事件、时间范围、缺失与来源。 */
import Link from "next/link";
import EmptyState, { PatientEmptyState } from "./EmptyState";
import { useMemo } from "react";
import { useFilterParams } from "./useFilterParams";
import SeriesChart from "./SeriesChart";
import {
  PatientPicker, UnavailableNote, formatDateTime, hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  abnormalEvents, isAbnormal, type Point,
} from "@/lib/workspace-data";
import { METRICS, type MetricCode } from "@/lib/types";

interface Param {
  code: string; label: string; unit: string; decimals: number;
  ref: [number, number] | null; points: Point[]; source: string;
}

const RANGES = [6, 12, 24, 48];

export default function MonitorBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  const rangeFilter = useFilterParams({
    range: { defaultValue: "24", allowed: RANGES.map(String) },
  });
  const range = Number(rangeFilter.values.range);
  const setRange = (r: number) => rangeFilter.set("range", String(r));
  const events = useMemo(() => {
    if (!detail || !workspace) return [];
    const from = detail.snapshot.hour - range + 1;
    const defs: { label: string; unit: string; decimals: number; ref: [number, number] | null; points: Point[] }[] = [
      ...(["hr", "sbp", "dbp", "map", "rr", "spo2", "temp"] as MetricCode[]).map((code) => ({
        label: METRICS[code].label, unit: METRICS[code].unit,
        decimals: METRICS[code].decimals, ref: METRICS[code].ref,
        points: (detail.series[code] ?? []).filter((pt) => pt.hour >= from),
      })),
    ];
    if (workspace.monitor.ibp) defs.push({ label: "IBP 有创平均压", unit: "mmHg", decimals: 0, ref: [65, 105], points: workspace.monitor.ibp.map.filter((pt) => pt.hour >= from) });
    if (workspace.monitor.cvp) defs.push({ label: "CVP 中心静脉压", unit: "mmHg", decimals: 1, ref: [2, 6], points: workspace.monitor.cvp.filter((pt) => pt.hour >= from) });
    if (workspace.monitor.etco2) defs.push({ label: "EtCO₂ 呼气末二氧化碳", unit: "mmHg", decimals: 0, ref: [35, 45], points: workspace.monitor.etco2.filter((pt) => pt.hour >= from) });
    return abnormalEvents(defs);
  }, [detail, workspace, range]);
  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const { patient, snapshot } = detail;
  const demo = mode === "demo";
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);
  const fromHour = snapshot.hour - range + 1;
  const inRange = (points: Point[]) => points.filter((p) => p.hour >= fromHour);

  const metricParam = (code: MetricCode, label?: string): Param => ({
    code, label: label ?? METRICS[code].label, unit: METRICS[code].unit,
    decimals: METRICS[code].decimals, ref: METRICS[code].ref,
    points: detail.series[code] ?? [],
    source: demo ? "种子观测（演示）" : "适配层观测",
  });
  const params: Param[] = [
    metricParam("hr", "HR 心率"),
    metricParam("sbp", "NIBP 收缩压"),
    metricParam("dbp", "NIBP 舒张压"),
    metricParam("map", "MAP 平均动脉压"),
    metricParam("rr", "RR 呼吸"),
    metricParam("spo2", "SpO₂ 血氧"),
    metricParam("temp", "体温"),
  ];
  if (workspace.monitor.ibp) {
    params.push({
      code: "ibp", label: "IBP 有创平均压", unit: "mmHg", decimals: 0,
      ref: [65, 105], points: workspace.monitor.ibp.map, source: workspace.monitor.source,
    });
  }
  if (workspace.monitor.cvp) {
    params.push({
      code: "cvp", label: "CVP 中心静脉压", unit: "mmHg", decimals: 1,
      ref: [2, 6], points: workspace.monitor.cvp, source: workspace.monitor.source,
    });
  }
  if (workspace.monitor.etco2) {
    params.push({
      code: "etco2", label: "EtCO₂ 呼气末二氧化碳", unit: "mmHg", decimals: 0,
      ref: [35, 45], points: workspace.monitor.etco2, source: workspace.monitor.source,
    });
  }


  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[16px] font-semibold">多参数监护</h1>
          <span className="text-[13px] text-host-muted">
            {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 更新时间 {formatDateTime(snapshot.asOf ?? snapshot.time)}
            {demo ? "" : " · 设备未接入"}
          </span>
          <Link prefetch={false} href={`/patients/${encodeURIComponent(patient.id)}?tab=monitor`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            患者工作台 →
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-3">
          <PatientPicker
            basePath="/monitor"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
          <span className="ml-auto flex items-center gap-1.5 text-[13px] text-host-muted">
            时间范围
            {RANGES.map((r) => (
              <button key={r} type="button" aria-pressed={range === r} className={`chip-btn ${range === r ? "active" : ""}`}
                onClick={() => setRange(r)}>{r}h</button>
            ))}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-5 xl:grid-cols-10">
        {params.map((param) => {
          const latest = param.points.length ? param.points[param.points.length - 1] : null;
          const abnormal = latest ? isAbnormal(latest.value, param.ref) : false;
          const stale = latest ? snapshot.hour - latest.hour > 2 : false;
          return (
            <div key={param.code} className={`panel px-2.5 py-2 ${abnormal ? "border-[#f0dcbb] bg-[#fdfaf3]" : ""}`}>
              <div className="text-[12px] text-host-muted">{param.label}</div>
              <div className={`text-[20px] font-semibold tabular-nums ${abnormal ? "text-risk-warn" : ""}`}>
                {latest ? latest.value.toFixed(param.decimals) : "缺失"}
                <span className="ml-1 text-[12px] font-normal text-host-muted">{param.unit}</span>
              </div>
              <div className="text-[12px] leading-4 text-host-muted">
                {!latest ? "无观测"
                  : abnormal ? <span className="font-semibold text-risk-warn">异常 · </span> : ""}
                {latest ? `${fmtHour(latest.hour)} 更新${stale ? "（已过期）" : ""}` : ""}
              </div>
            </div>
          );
        })}
      </div>

      {workspace.monitor.unavailable.length > 0 && (
        <UnavailableNote items={workspace.monitor.unavailable.map((u) => `${u.param}：${u.reason}`)} />
      )}
      {snapshot.staleMetrics.length > 0 && (
        <UnavailableNote items={[`观测过期按缺失处理：${snapshot.staleMetrics.map((c) => METRICS[c].label).join("、")}`]} />
      )}

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <section className="panel xl:col-span-2">
          <h2 className="panel-title">趋势（近 {range}h）</h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-3 px-4 py-3 md:grid-cols-2">
            {params.map((param) => (
              <SeriesChart height={104}
                key={param.code} label={param.label} unit={param.unit}
                decimals={param.decimals} refRange={param.ref}
                points={inRange(param.points)} formatHour={fmtHour}
                source={param.source}
                eventHours={events.filter((e) => param.label.includes(e.label) || e.label === param.label).map((e) => e.hour)}
              />
            ))}
          </div>
        </section>
        <section className="panel">
          <h2 className="panel-title">
            异常事件（近 {range}h）
            {events.length > 0 && (
              <span className="ml-auto text-[13px] font-normal text-host-muted">
                共 {events.length} 条
              </span>
            )}
          </h2>
          {events.length === 0
            ? <EmptyState inline kind="empty" title="该时段未发现异常事件"
                detail="观测缺失的参数不计入，缺失不算正常" />
            : (
              <ul className="scroll-box max-h-[660px] divide-y divide-[#e3ecf8]"
                tabIndex={0} aria-label={`异常事件，共 ${events.length} 条，可滚动`}>
                {events.length > 30 && (
                  <p className="text-[12.5px] text-host-muted">异常事件共 {events.length} 条，显示最近 30 条</p>
                )}
                {events.slice(0, 30).map((event, i) => (
                  <li key={i} className="flex items-baseline gap-3 px-4 py-2 text-[13px]">
                    <span className="tabular-nums text-host-muted">{fmtHour(event.hour)}</span>
                    <span className="font-semibold">{event.label}</span>
                    <span className="ml-auto tabular-nums font-semibold text-risk-warn">
                      {event.value.toFixed(event.decimals)} {event.unit}
                      {event.direction === "high" ? " ↑" : " ↓"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </div>
  );
}
