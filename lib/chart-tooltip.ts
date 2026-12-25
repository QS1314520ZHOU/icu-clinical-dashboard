/**
 * 图表数据点 Tooltip 纯格式化（SeriesChart/TrendChart 共用，可单测）。
 * 缺失点不进入图表（断线），此处只格式化真实存在的数据点；
 * 参考范围未知时状态为「参考未知」，禁止默认正常。
 */
export interface ChartPointLike {
  hour: number;
  value: number;
  /** 采集绝对时间 ISO；缺省时用 formatHour(hour) */
  time?: string | null;
  /** 点级来源（seed/real/fixture/mimic 或原文）；缺省用图表级 source */
  source?: string | null;
  quality?: string | null;
}

export type ChartPointStatus = "正常" | "异常" | "参考未知";

export function chartPointStatus(
  value: number, refRange: [number, number] | null,
): ChartPointStatus {
  if (!refRange) return "参考未知";
  return value < refRange[0] || value > refRange[1] ? "异常" : "正常";
}

const SOURCE_LABEL: Record<string, string> = {
  seed: "种子观测（DEMO）",
  real: "真实接口观测",
  fixture: "测试夹具",
  mimic: "MIMIC 数据",
};

export function chartSourceLabel(
  pointSource: string | null | undefined, chartSource?: string,
): string {
  if (pointSource) return SOURCE_LABEL[pointSource] ?? pointSource;
  return chartSource ?? "来源未知";
}

export interface ChartTooltip {
  status: ChartPointStatus;
  abnormal: boolean;
  title: string;
  lines: string[];
  /** 单行文本（aria-label / title 用） */
  text: string;
}

export function formatChartTooltip(args: {
  label: string;
  unit: string;
  decimals: number;
  refRange: [number, number] | null;
  point: ChartPointLike;
  formatHour?: (hour: number) => string;
  source?: string;
}): ChartTooltip {
  const { label, unit, decimals, refRange, point } = args;
  const status = chartPointStatus(point.value, refRange);
  const abnormal = status === "异常";
  const valueText = `${point.value.toFixed(decimals)}${unit ? ` ${unit}` : ""}`;
  const parsed = point.time ? new Date(point.time) : null;
  const timeText = parsed && !Number.isNaN(parsed.getTime())
    ? parsed.toLocaleString("zh-CN", { hour12: false })
    : args.formatHour
      ? args.formatHour(point.hour)
      : `第${Math.round(point.hour)}h`;
  const lines = [
    `${label} ${valueText}${abnormal && refRange
      ? (point.value > refRange[1] ? " ↑" : " ↓") : ""}`,
    `采集时间 ${timeText}`,
    `状态 ${status}${refRange ? `（参考 ${refRange[0]}–${refRange[1]}${unit ? ` ${unit}` : ""}）` : ""}`,
    `来源 ${chartSourceLabel(point.source, args.source)}`,
  ];
  if (point.quality && point.quality !== "ok") {
    lines.push(`质量 ${point.quality === "suspect" ? "待确认" : point.quality}`);
  }
  return {
    status, abnormal, title: lines[0], lines, text: lines.join(" · "),
  };
}
