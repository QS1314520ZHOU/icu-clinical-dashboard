import { METRICS, type MetricCode } from "@/lib/types";

interface Props {
  code: MetricCode;
  points: { hour: number; value: number }[];
  maxHour: number;
  height?: number;
}

/** 轻量 SVG 趋势图：坐标轴、单位、参考范围带、异常点标记、缺失断线。 */
export default function TrendChart({ code, points, maxHour, height = 120 }: Props) {
  const meta = METRICS[code];
  const width = 560;
  const padL = 44, padR = 10, padT = 10, padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  if (points.length === 0) {
    return (
      <div className="flex items-center justify-center border border-dashed border-host-border bg-host-row text-[13px] text-host-muted" style={{ height }}>
        {meta.label} 无数据（缺失，未补值）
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
  const segments: { hour: number; value: number }[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i].hour - points[i - 1].hour > typicalGap * 2) segments.push([]);
    segments[segments.length - 1].push(points[i]);
  }

  const yTicks = [min, (min + max) / 2, max];
  const xTicks = [0, Math.round(maxHour / 2), maxHour];
  const isAbnormal = (v: number) => meta.ref !== null && (v < meta.ref[0] || v > meta.ref[1]);
  const latest = points[points.length - 1];

  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex items-baseline justify-between">
        <span className="text-[13px] font-semibold text-host-text">
          {meta.label}
          <span className="ml-1 font-normal text-host-muted">{meta.unit}</span>
        </span>
        <span className={`text-[15px] font-semibold tabular-nums ${isAbnormal(latest.value) ? "text-risk-warn" : "text-host-text"}`}>
          {fmt(latest.value)}
          {isAbnormal(latest.value) && <span className="ml-1 text-[12px]">{latest.value > (meta.ref?.[1] ?? 0) ? "↑ 异常" : "↓ 异常"}</span>}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label={`${meta.label}趋势图`}>
        {meta.ref && (
          <rect
            x={padL} y={y(meta.ref[1])} width={innerW}
            height={Math.max(0, y(meta.ref[0]) - y(meta.ref[1]))}
            fill="#e8f1fd"
          />
        )}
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
        {points.filter((p) => isAbnormal(p.value)).map((p, i) => (
          <circle key={i} cx={x(p.hour)} cy={y(p.value)} r="2.6" fill="#d97706" />
        ))}
        <circle cx={x(latest.hour)} cy={y(latest.value)} r="3.2" fill="#1e6fd9" stroke="#fff" strokeWidth="1.2" />
      </svg>
    </figure>
  );
}
