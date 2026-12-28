/**
 * 趋势图事件标记：只取数据层已有的干预记录（detail.interventions，
 * 演示种子 / 真实适配层同构），按指标相关性筛选启动时点。
 * 无记录不标记、不推测用药/处置时点；标签用记录原名，不另造文案。
 */
import type { Intervention, InterventionType, MetricCode } from "./types";

export interface ChartEvent {
  hour: number;
  label: string;
  kind: "用药" | "处置";
}

const KIND: Record<InterventionType, ChartEvent["kind"]> = {
  norepinephrine: "用药",
  epinephrine: "用药",
  dopamine: "用药",
  dobutamine: "用药",
  antibiotic: "用药",
  fluid: "处置",
  culture: "处置",
  ventilation: "处置",
  rrt: "处置",
};

const VASO: InterventionType[] = [
  "norepinephrine", "epinephrine", "dopamine", "dobutamine",
];

/**
 * 指标 → 相关干预类型。只挂临床上直接相关的，避免每图标记成墙；
 * 无直接相关记录类型（如 GCS 无镇静记录）返回空，不硬凑。
 */
const RELEVANT: Partial<Record<MetricCode, InterventionType[]>> = {
  hr: [...VASO, "fluid"],
  sbp: [...VASO, "fluid"],
  dbp: [...VASO, "fluid"],
  map: [...VASO, "fluid"],
  lactate: [...VASO, "fluid", "antibiotic"],
  urine: [...VASO, "fluid", "rrt"],
  creatinine: [...VASO, "fluid", "rrt"],
  spo2: ["ventilation"],
  rr: ["ventilation"],
  fio2: ["ventilation"],
  pfRatio: ["ventilation"],
  temp: ["antibiotic", "culture"],
};

export function interventionEventsForMetric(
  code: MetricCode,
  interventions: Intervention[],
): ChartEvent[] {
  const types = RELEVANT[code];
  if (!types?.length || !interventions?.length) return [];
  const seen = new Set<string>();
  const events: ChartEvent[] = [];
  for (const item of interventions) {
    if (!types.includes(item.type)) continue;
    if (!Number.isFinite(item.startHour) || !item.label?.trim()) continue;
    const key = `${item.startHour}|${item.type}|${item.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({
      hour: item.startHour,
      label: item.label.trim(),
      kind: KIND[item.type],
    });
  }
  return events.sort((a, b) => a.hour - b.hour);
}
