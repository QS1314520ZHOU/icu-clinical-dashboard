"use client";

/**
 * 通用时序趋势图（检验/监护/器官/脓毒症共用）：参考范围带、异常点、
 * 缺失断线、事件竖线标记。x 轴用数据自身小时域，兼容演示相对小时
 * 与真实模式内部小时；时间文案由调用方通过 formatHour 注入。
 */
import { useState } from "react";
import type { Point } from "@/lib/workspace-data";
import { isAbnormal } from "@/lib/workspace-data";
import { formatChartTooltip } from "@/lib/chart-tooltip";
import { displaySource } from "@/lib/display-text";
import type { ChartEvent } from "@/lib/chart-events";

export interface SeriesChartProps {
  label: string;
  unit: string;
  decimals: number;
  refRange: [number, number] | null;
  points: Point[];
  height?: number;
  /** 异常事件时刻（小时），画橙色竖线（监护页异常事件用） */
  eventHours?: number[];
  /** 用药/处置时点（数据层干预记录），画蓝灰虚线 + 顶部标记，悬停显名称 */
  events?: ChartEvent[];
  formatHour?: (hour: number) => string;
  source?: string;
}

/** 抽稀到上限内：分桶保留极值与异常点，防分钟级数据数千 SVG 节点 */
export function downsamplePoints(
  points: Point[], cap: number, refRange: [number, number] | null,
): Point[] {
  if (points.length <= cap) return points;
  const bucketSize = Math.ceil(points.length / Math.max(1, Math.floor(cap / 3)));
  const kept = new Map<number, Point>();
  for (let i = 0; i < points.length; i += bucketSize) {
    const bucket = points.slice(i, i + bucketSize);
    let lo = bucket[0], hi = bucket[0];
    for (const pt of bucket) {
      if (pt.value < lo.value) lo = pt;
      if (pt.value > hi.value) hi = pt;
      if (isAbnormal(pt.value, refRange)) kept.set(pt.hour, pt);
    }
    kept.set(lo.hour, lo); kept.set(hi.hour, hi);
  }
  kept.set(points[0].hour, points[0]);
  kept.set(points[points.length - 1].hour, points[points.length - 1]);
  return [...kept.values()].sort((a, b) => a.hour - b.hour).slice(0, cap * 2);
}

export default function SeriesChart({
  label, unit, decimals, refRange, points, height = 120,
  eventHours = [], events = [], formatHour, source,
}: SeriesChartProps) {
  const [active, setActive] = useState<number | null>(null);
  // 非有限点剔除、按小时排序，防 NaN 整图空白与首尾取错
  points = downsamplePoints(
    [...points]
      .filter((p) => Number.isFinite(p.hour) && Number.isFinite(p.value))
      .sort((a, b) => a.hour - b.hour),
    400, refRange);
  const width = 560;
  const padL = 46, padR = 10, padT = 10, padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const fmtHour = formatHour ?? ((h: number) => `${h}h`);

  if (points.length === 0) {
    return (
      <div
        className="flex items-center justify-center border border-dashed border-host-border bg-host-row px-3 text-center text-[13px] text-host-muted"
        style={{ height }}
      >
        {label} 无数据（缺失/未接入）
      </div>
    );
  }

  let min = Infinity, max = -Infinity;
  for (const p of points) {
    if (p.value < min) min = p.value;
    if (p.value > max) max = p.value;
  }
  if (refRange) {
    min = Math.min(min, refRange[0]);
    max = Math.max(max, refRange[1]);
  }
  const span = max - min || 1;
  min -= span * 0.12;
  max += span * 0.12;
  const hourMin = points[0].hour;
  const hourMax = Math.max(points[points.length - 1].hour, hourMin + 1);
  const x = (hour: number) => padL + ((hour - hourMin) / (hourMax - hourMin)) * innerW;
  const y = (value: number) => padT + (1 - (value - min) / (max - min)) * innerH;
  const fmt = (v: number) => v.toFixed(decimals);

  const gaps = points.slice(1).map((p, i) => p.hour - points[i].hour);
  const typicalGap = gaps.length ? Math.min(...gaps) : 1;
  const segments: Point[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i].hour - points[i - 1].hour > typicalGap * 2.5) segments.push([]);
    segments[segments.length - 1].push(points[i]);
  }
  const latest = points[points.length - 1];
  const latestAbnormal = isAbnormal(latest.value, refRange);
  const visibleEvents = events.filter(
    (e) => Number.isFinite(e.hour) && e.hour >= hourMin && e.hour <= hourMax && e.label,
  );
  const visibleEventHours = eventHours.filter((h) => h >= hourMin && h <= hourMax);
  const activePoint = active !== null ? points[active] : null;
  const tooltip = activePoint
    ? formatChartTooltip({
      label, unit, decimals, refRange, point: activePoint, formatHour: fmtHour,
      source: source ? displaySource(source) : source,
    })
    : null;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    setActive((cur) => {
      const base = cur ?? points.length - 1;
      if (e.key === "Home") return 0;
      if (e.key === "End") return points.length - 1;
      return Math.min(points.length - 1, Math.max(0,
        base + (e.key === "ArrowRight" ? 1 : -1)));
    });
  };

  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-2">
        <span className="text-[13px] font-semibold">
          {label}
          {unit && <span className="ml-1 font-normal text-host-muted">{unit}</span>}
        </span>
        <span className={`text-[15px] font-semibold tabular-nums ${latestAbnormal ? "text-risk-warn" : ""}`}>
          {fmt(latest.value)}
          {latestAbnormal && refRange && (
            <span className="ml-1 text-[12px]">{latest.value > refRange[1] ? "↑" : "↓"}</span>
          )}
        </span>
        <span className="ml-auto flex items-center gap-2 text-[12px] text-host-muted">
          {refRange ? (
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-3.5 border border-[#b9cde8] bg-[#e8f1fd]" />
              参考 {refRange[0]}–{refRange[1]}
            </span>
          ) : "无参考范围（待确认）"}
          {visibleEvents.length > 0 && (
            <span className="flex items-center gap-1">
              <span className="inline-block h-3 border-l border-dashed border-[#5b7fa6]" />
              用药/处置
            </span>
          )}
          {visibleEventHours.length > 0 && (
            <span className="flex items-center gap-1">
              <span className="inline-block h-3 border-l border-dashed border-[#d97706]" />
              异常事件
            </span>
          )}
        </span>
      </figcaption>
      <div
        className="chart-wrap" tabIndex={0} role="group"
        aria-label={`${label}趋势图，共 ${points.length} 个数据点${visibleEvents.length ? `，含 ${visibleEvents.length} 个用药/处置标记` : ""}，左右方向键逐点查看`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((cur) => cur ?? points.length - 1)}
        onBlur={() => setActive(null)}
        onMouseLeave={() => setActive(null)}
      >
      {tooltip && activePoint && (
        <div
          className={`chart-tooltip${tooltip.abnormal ? " abnormal" : ""}`}
          style={{
            left: `${Math.min(88, Math.max(12, (x(activePoint.hour) / width) * 100))}%`,
            top: `${(y(activePoint.value) / height) * 100}%`,
          }}
          role="status"
        >
          {tooltip.lines.map((line, i) => (
            <div key={i} className={i === 0 ? "font-semibold" : undefined}>{line}</div>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" aria-hidden="true">
        {refRange && refRange[1] > refRange[0] && (
          <g>
            <rect
              x={padL} y={y(refRange[1])} width={innerW}
              height={Math.max(0, y(refRange[0]) - y(refRange[1]))}
              fill="#e8f1fd"
            />
            <line x1={padL} x2={width - padR} y1={y(refRange[1])} y2={y(refRange[1])} stroke="#b9cde8" strokeWidth="1" />
            <line x1={padL} x2={width - padR} y1={y(refRange[0])} y2={y(refRange[0])} stroke="#b9cde8" strokeWidth="1" />
          </g>
        )}
        {refRange && refRange[1] === refRange[0] && (
          <line x1={padL} x2={width - padR} y1={y(refRange[0])} y2={y(refRange[0])}
            stroke="#7fb2e8" strokeWidth="1" strokeDasharray="4 3" />
        )}
        {[min, (min + max) / 2, max].map((tick, i) => (
          <g key={i}>
            <line x1={padL} x2={width - padR} y1={y(tick)} y2={y(tick)} stroke="#d3e0f0" strokeWidth="1" />
            <text x={padL - 5} y={y(tick) + 4} textAnchor="end" fontSize="12" fill="#64748c">
              {fmt(tick)}
            </text>
          </g>
        ))}
        {[hourMin, Math.round((hourMin + hourMax) / 2), hourMax].map((tick, i) => (
          <text
            key={i} x={x(tick)} y={height - 6}
            textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
            fontSize="12" fill="#64748c"
          >
            {fmtHour(tick)}
          </text>
        ))}
        {visibleEventHours.map((h, i) => (
          <line
            key={`ev-${i}`} x1={x(h)} x2={x(h)} y1={padT} y2={height - padB}
            stroke="#d97706" strokeWidth="1" strokeDasharray="3 3"
          />
        ))}
        {visibleEvents.map((event, i) => (
          <g key={`cev-${i}`}>
            <line
              x1={x(event.hour)} x2={x(event.hour)} y1={padT} y2={height - padB}
              stroke="#5b7fa6" strokeWidth="1" strokeDasharray="4 3"
            />
            <line
              x1={x(event.hour)} x2={x(event.hour)} y1={padT} y2={height - padB}
              stroke="transparent" strokeWidth="9"
            >
              <title>{`${fmtHour(event.hour)} ${event.kind}：${event.label}`}</title>
            </line>
            <rect
              x={x(event.hour) - 3} y={padT} width="6" height="6"
              fill="#5b7fa6" transform={`rotate(45 ${x(event.hour)} ${padT + 3})`}
              pointerEvents="none"
            />
          </g>
        ))}
        {segments.map((segment, i) => (
          <polyline
            key={i} fill="none" stroke="#1e6fd9" strokeWidth="1.8"
            points={segment.map((p) => `${x(p.hour)},${y(p.value)}`).join(" ")}
          />
        ))}
        {points.map((p, i) => {
          const abnormal = isAbnormal(p.value, refRange);
          const isActive = i === active;
          return (
            <g key={i}>
              <circle
                cx={x(p.hour)} cy={y(p.value)} r="7" fill="transparent"
                onMouseEnter={() => setActive(i)}
              >
                <title>{`${fmtHour(p.hour)} ${label} ${fmt(p.value)}${unit}${refRange ? `（参考 ${refRange[0]}–${refRange[1]}）` : ""}`}</title>
              </circle>
              {(abnormal || isActive || i === points.length - 1) && (
                <circle
                  cx={x(p.hour)} cy={y(p.value)}
                  r={isActive ? 4.2 : abnormal ? 2.6 : 3.2}
                  fill={abnormal ? "#d97706" : "#1e6fd9"}
                  stroke="#fff" strokeWidth="1.2" pointerEvents="none"
                />
              )}
            </g>
          );
        })}
      </svg>
      </div>
    </figure>
  );
}

/**
 * 联合趋势：两指标按各自参考上限归一化（%）同图对比方向，
 * 图例保留原始最新值，避免误读绝对数值。
 */
export function MultiSeriesChart({ series, formatHour, height = 150 }: {
  series: {
    label: string; unit: string; decimals: number;
    refRange: [number, number] | null; points: Point[];
  }[];
  formatHour?: (hour: number) => string;
  height?: number;
}) {
  const [active, setActive] = useState<{ s: number; p: number } | null>(null);
  const usable = series
    .map((s) => ({
      ...s,
      points: downsamplePoints(
        [...s.points]
          .filter((pt) => Number.isFinite(pt.hour) && Number.isFinite(pt.value))
          .sort((a, b) => a.hour - b.hour),
        400, s.refRange),
    }))
    .filter((s) => s.points.length > 0);
  if (usable.length === 0) {
    return (
      <div className="flex items-center justify-center border border-dashed border-host-border bg-host-row text-[13px] text-host-muted" style={{ height }}>
        无可对比数据（缺失/未接入）
      </div>
    );
  }
  const colors = ["#1e6fd9", "#1558b0", "#7fb2e8"];
  const normalized = usable.map((s) => {
    const scale = s.refRange && s.refRange[1] > 0
      ? s.refRange[1]
      : Math.max(...s.points.map((p) => p.value)) || 1;
    return {
      ...s,
      normPoints: s.points.map((p) => ({ hour: p.hour, value: (p.value / scale) * 100, orig: p })),
    };
  });
  const allHours = normalized.flatMap((s) => s.normPoints.map((p) => p.hour));
  const hourMin = Math.min(...allHours);
  const hourMax = Math.max(...allHours, hourMin + 1);
  const allValues = normalized.flatMap((s) => s.normPoints.map((p) => p.value));
  const max = Math.max(120, ...allValues) * 1.1;
  const width = 560, padL = 40, padR = 10, padT = 10, padB = 22;
  const innerW = width - padL - padR, innerH = height - padT - padB;
  const x = (h: number) => padL + ((h - hourMin) / (hourMax - hourMin)) * innerW;
  const y = (v: number) => padT + (1 - v / max) * innerH;
  const fmtHour = formatHour ?? ((h: number) => `${h}h`);
  const activeSeries = active ? normalized[active.s] : null;
  const activeNorm = activeSeries && active ? activeSeries.normPoints[active.p] : null;
  const tooltip = activeSeries && activeNorm
    ? formatChartTooltip({
      label: activeSeries.label, unit: activeSeries.unit,
      decimals: activeSeries.decimals, refRange: activeSeries.refRange,
      point: activeNorm.orig, formatHour: fmtHour,
    })
    : null;
  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex flex-wrap gap-x-4 text-[12.5px]">
        {normalized.map((s, i) => {
          const last = s.points[s.points.length - 1];
          return (
            <span key={s.label}>
              <span className="mr-1 inline-block h-[3px] w-4 align-middle" style={{ background: colors[i % colors.length] }} />
              {s.label} {last.value.toFixed(s.decimals)} {s.unit}
            </span>
          );
        })}
        <span className="text-host-muted">纵轴：参考上限 %</span>
      </figcaption>
      <div
        className="chart-wrap" tabIndex={0} role="group"
        aria-label={`联合趋势图：${normalized.map((s) => s.label).join("、")}，左右方向键逐点查看，上下切换指标`}
        onMouseLeave={() => setActive(null)}
        onFocus={() => setActive((cur) => cur ?? {
          s: 0, p: normalized[0].normPoints.length - 1,
        })}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          setActive((cur) => {
            const base = cur ?? { s: 0, p: normalized[0].normPoints.length - 1 };
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              const s = (base.s + (e.key === "ArrowDown" ? 1 : -1)
                + normalized.length) % normalized.length;
              return { s, p: Math.min(base.p, normalized[s].normPoints.length - 1) };
            }
            return {
              s: base.s,
              p: Math.min(normalized[base.s].normPoints.length - 1,
                Math.max(0, base.p + (e.key === "ArrowRight" ? 1 : -1))),
            };
          });
        }}
      >
      {tooltip && activeNorm && (
        <div
          className={`chart-tooltip${tooltip.abnormal ? " abnormal" : ""}`}
          style={{
            left: `${Math.min(88, Math.max(12, (x(activeNorm.hour) / width) * 100))}%`,
            top: `${(y(activeNorm.value) / height) * 100}%`,
          }}
          role="status"
        >
          {tooltip.lines.map((line, i) => (
            <div key={i} className={i === 0 ? "font-semibold" : undefined}>{line}</div>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" aria-hidden="true">
        <line x1={padL} x2={width - padR} y1={y(100)} y2={y(100)} stroke="#d97706" strokeDasharray="4 3" />
        <text x={padL - 5} y={y(100) + 4} textAnchor="end" fontSize="12" fill="#64748c">100%</text>
        {[hourMin, hourMax].map((tick, i) => (
          <text key={i} x={x(tick)} y={height - 6} textAnchor={i === 0 ? "start" : "end"} fontSize="12" fill="#64748c">
            {fmtHour(tick)}
          </text>
        ))}
        {normalized.map((s, i) => (
          <g key={s.label}>
            <polyline
              fill="none" stroke={colors[i % colors.length]} strokeWidth="1.8"
              points={s.normPoints.map((p) => `${x(p.hour)},${y(p.value)}`).join(" ")}
            />
            {s.normPoints.map((p, j) => (
              <g key={j}>
                <circle
                  cx={x(p.hour)} cy={y(p.value)} r="7" fill="transparent"
                  onMouseEnter={() => setActive({ s: i, p: j })}
                >
                  <title>{`${fmtHour(p.hour)} ${s.label} ${p.orig.value.toFixed(s.decimals)}${s.unit}`}</title>
                </circle>
                {(active?.s === i && active?.p === j) && (
                  <circle
                    cx={x(p.hour)} cy={y(p.value)} r="4.2"
                    fill={colors[i % colors.length]} stroke="#fff"
                    strokeWidth="1.2" pointerEvents="none"
                  />
                )}
              </g>
            ))}
          </g>
        ))}
      </svg>
      </div>
    </figure>
  );
}
