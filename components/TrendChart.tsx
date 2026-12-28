"use client";

import { useState } from "react";
import { METRICS, type MetricCode } from "@/lib/types";
import { formatChartTooltip, type ChartPointLike } from "@/lib/chart-tooltip";
import type { ChartEvent } from "@/lib/chart-events";

interface Props {
  code: MetricCode;
  points: ChartPointLike[];
  maxHour: number;
  height?: number;
  formatHour?: (hour: number) => string;
  source?: string;
  /** 用药/处置时点（数据层干预记录），画蓝灰虚线 + 顶部标记 */
  events?: ChartEvent[];
}

/** 轻量 SVG 趋势图：坐标轴、单位、参考范围带、异常点标记、缺失断线。 */
export default function TrendChart({
  code, points: rawPoints, maxHour, height = 120, formatHour, source, events = [],
}: Props) {
  const [active, setActive] = useState<number | null>(null);
  // 非有限点剔除、排序；缺失断线不绘 0
  const points = [...rawPoints]
    .filter((pt) => Number.isFinite(pt.hour) && Number.isFinite(pt.value))
    .sort((a, b) => a.hour - b.hour);
  const meta = METRICS[code];
  const width = 560;
  const padL = 44, padR = 10, padT = 10, padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  if (points.length === 0) {
    return (
      <div className="flex items-center justify-center border border-dashed border-host-border bg-host-row text-[13px] text-host-muted" style={{ height }}>
        {meta.label} 无数据（缺失）
      </div>
    );
  }

  const values = points.map((p) => p.value);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (meta.ref) {
    min = Math.min(min, meta.ref[0]);
    max = Math.max(max, meta.ref[1]);
  }
  const span = max - min || 1;
  min -= span * 0.12;
  max += span * 0.12;

  const x = (hour: number) => padL + (hour / Math.max(1, maxHour)) * innerW;
  const y = (value: number) => padT + (1 - (value - min) / (max - min)) * innerH;
  const fmt = (v: number) => v.toFixed(meta.decimals);

  // 按小时连续性分段，间隔 > 采样间隔 2 倍视为缺失断开
  const gaps = points.slice(1).map((p, i) => p.hour - points[i].hour);
  const typicalGap = gaps.length ? Math.min(...gaps) : 1;
  const segments: ChartPointLike[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i].hour - points[i - 1].hour > typicalGap * 2) segments.push([]);
    segments[segments.length - 1].push(points[i]);
  }

  const yTicks = [min, (min + max) / 2, max];
  const xTicks = [0, Math.round(maxHour / 2), maxHour];
  const isAbnormal = (v: number) => meta.ref !== null && (v < meta.ref[0] || v > meta.ref[1]);
  const latest = points[points.length - 1];
  const visibleEvents = events.filter(
    (e) => Number.isFinite(e.hour) && e.hour >= 0 && e.hour <= maxHour && e.label,
  );
  const fmtHour = formatHour ?? ((h: number) => `${h}h`);
  const activePoint = active !== null ? points[active] : null;
  const tooltip = activePoint
    ? formatChartTooltip({
      label: meta.label, unit: meta.unit, decimals: meta.decimals,
      refRange: meta.ref, point: activePoint, formatHour, source,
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
      <figcaption className="mb-1 flex items-baseline justify-between">
        <span className="text-[13px] font-semibold text-host-text">
          {meta.label}
          <span className="ml-1 font-normal text-host-muted">{meta.unit}</span>
        </span>
        <span className="ml-auto flex items-center gap-2 text-[12px] font-normal text-host-muted">
          {meta.ref ? (
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-3.5 border border-[#b9cde8] bg-[#e8f1fd]" />
              参考 {meta.ref[0]}–{meta.ref[1]}
            </span>
          ) : "无参考范围（待确认）"}
          {visibleEvents.length > 0 && (
            <span className="flex items-center gap-1">
              <span className="inline-block h-3 border-l border-dashed border-[#5b7fa6]" />
              用药/处置
            </span>
          )}
        </span>
        <span className={`text-[15px] font-semibold tabular-nums ${isAbnormal(latest.value) ? "text-risk-warn" : "text-host-text"}`}>
          {fmt(latest.value)}
          {isAbnormal(latest.value) && <span className="ml-1 text-[12px]">{latest.value > (meta.ref?.[1] ?? 0) ? "↑" : "↓"}</span>}
        </span>
      </figcaption>
      <div
        className="chart-wrap" tabIndex={0} role="img"
        aria-label={`${meta.label}趋势图，共 ${points.length} 个数据点${visibleEvents.length ? `，含 ${visibleEvents.length} 个用药/处置标记` : ""}，左右方向键逐点查看`}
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
        {meta.ref && meta.ref[1] > meta.ref[0] && (
          <g>
            <rect
              x={padL} y={y(meta.ref[1])} width={innerW}
              height={Math.max(0, y(meta.ref[0]) - y(meta.ref[1]))}
              fill="#e8f1fd"
            />
            <line x1={padL} x2={width - padR} y1={y(meta.ref[1])} y2={y(meta.ref[1])} stroke="#b9cde8" strokeWidth="1" />
            <line x1={padL} x2={width - padR} y1={y(meta.ref[0])} y2={y(meta.ref[0])} stroke="#b9cde8" strokeWidth="1" />
          </g>
        )}
        {meta.ref && meta.ref[1] === meta.ref[0] && (
          <line x1={padL} x2={width - padR} y1={y(meta.ref[0])} y2={y(meta.ref[0])}
            stroke="#7fb2e8" strokeWidth="1" strokeDasharray="4 3" />
        )}
        {visibleEvents.map((event, i) => (
          <g key={`cev-${i}`}>
            <line x1={x(event.hour)} x2={x(event.hour)} y1={padT} y2={height - padB}
              stroke="#5b7fa6" strokeWidth="1" strokeDasharray="4 3" />
            <line x1={x(event.hour)} x2={x(event.hour)} y1={padT} y2={height - padB}
              stroke="transparent" strokeWidth="9">
              <title>{`${fmtHour(event.hour)} ${event.kind}：${event.label}`}</title>
            </line>
            <rect x={x(event.hour) - 3} y={padT} width="6" height="6" fill="#5b7fa6"
              transform={`rotate(45 ${x(event.hour)} ${padT + 3})`} pointerEvents="none" />
          </g>
        ))}
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={padL} x2={width - padR} y1={y(tick)} y2={y(tick)} stroke="#d3e0f0" strokeWidth="1" />
            <text x={padL - 5} y={y(tick) + 4} textAnchor="end" fontSize="10" fill="#64748c" className="tabular-nums">
              {fmt(tick)}
            </text>
          </g>
        ))}
        {xTicks.map((tick) => (
          <text key={tick} x={x(tick)} y={height - 6} textAnchor="middle" fontSize="10" fill="#64748c" className="tabular-nums">
            {tick}h
          </text>
        ))}
        {segments.map((segment, i) => (
          <polyline
            key={i}
            fill="none" stroke="#1e6fd9" strokeWidth="1.8"
            points={segment.map((p) => `${x(p.hour)},${y(p.value)}`).join(" ")}
          />
        ))}
        {points.map((p, i) => {
          const abnormal = isAbnormal(p.value);
          const isActive = i === active;
          return (
            <g key={i}>
              <circle
                cx={x(p.hour)} cy={y(p.value)} r="7" fill="transparent"
                onMouseEnter={() => setActive(i)}
              >
                <title>{formatChartTooltip({
                  label: meta.label, unit: meta.unit, decimals: meta.decimals,
                  refRange: meta.ref, point: p, formatHour, source,
                }).text}</title>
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
