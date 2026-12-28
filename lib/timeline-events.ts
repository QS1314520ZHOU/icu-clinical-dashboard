/**
 * 统一时间轴事件层（/timeline 时间轴回放增强）。
 *
 * 口径：
 * - 事件保留原始时间与来源：演示为相对小时 + 种子/DEMO 派生标注，
 *   真实为绝对时间（asOf 截面）+ 适配层来源；不改写原始时刻。
 * - 复用既有数据：干预记录、用药/检查（workspace 派生层）、预警
 *   history、评分历史、异常事件（workspace-data abnormalEvents），
 *   不另建事件存储。
 * - 回放控制与截面联动在组件层：游标时刻的评分/生命体征取
 *   scoreHistory 与 series 中不晚于游标的最近点，不用未来数据。
 */
import {
  METRICS, interventionLabel,
  type Alert, type Intervention, type MetricCode,
} from "./types";
import {
  abnormalEvents, type ExamResult, type Medication,
} from "./workspace-data";

export type TimelineCategory =
  | "admission" | "vitals" | "monitor" | "labs" | "medication"
  | "ventilation" | "procedure" | "infection" | "alert" | "score" | "major";

export const TIMELINE_CATEGORY_LABEL: Record<TimelineCategory, string> = {
  admission: "入科",
  vitals: "生命体征异常",
  monitor: "监护",
  labs: "检验",
  medication: "用药",
  ventilation: "呼吸支持",
  procedure: "操作",
  infection: "感染",
  alert: "预警触发/处置",
  score: "评分变化",
  major: "重要事件",
};

export interface TimelineEvent {
  id: string;
  category: TimelineCategory;
  /** 内部小时（演示相对小时；真实为 stay 内部小时，与 series 同口径） */
  hour: number;
  /** 原始绝对时间（ISO）；演示由锚点换算，真实为事件原时间；未知 null */
  time: string | null;
  title: string;
  detail: string;
  source: string;
  severity: "high" | "warn" | "info";
}

export interface TimelineInput {
  mode: "demo" | "real";
  admitTime: string | null;
  bed: string | null;
  diagnosis: string | null;
  snapshotHour: number;
  snapshotTime: string;
  /** hour -> ISO 换算（演示锚点/真实入科时刻）；无法换算返回 null */
  hourToTime: (hour: number) => string | null;
  series: Partial<Record<MetricCode, { hour: number; value: number }[]>>;
  interventions: Intervention[];
  medications: Medication[];
  exams: ExamResult[];
  alerts: Alert[];
  scoreHistory: { hour: number; sofa: number; qsofa: number;
    risk: string; sofaComplete: boolean }[];
}

const VASO_TYPES = ["norepinephrine", "epinephrine", "dopamine", "dobutamine"];

export function buildTimelineEvents(input: TimelineInput): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const demo = input.mode === "demo";
  const push = (e: Omit<TimelineEvent, "time"> & { time?: string | null }) => {
    events.push({ ...e, time: e.time !== undefined ? e.time : input.hourToTime(e.hour) });
  };

  // 入科
  push({
    id: "admission",
    category: "admission",
    hour: demo ? -0 : 0,
    time: input.admitTime,
    title: `入科 ${input.bed}`,
    detail: input.diagnosis || "诊断未知",
    source: demo ? "种子入科记录（DEMO）" : "适配层入科记录",
    severity: "info",
  });

  // 干预：呼吸支持 / 用药（抗生素、血管活性药）/ 感染（培养）/ 操作（液体、CRRT）
  for (const iv of input.interventions) {
    const category: TimelineCategory =
      iv.type === "ventilation" ? "ventilation"
        : iv.type === "culture" ? "infection"
          : iv.type === "antibiotic" || VASO_TYPES.includes(iv.type) ? "medication"
            : "procedure";
    push({
      id: `iv-${iv.id}`,
      category,
      hour: iv.startHour,
      title: interventionLabel(iv),
      detail: [
        iv.dose !== null ? `${iv.dose} ${iv.doseUnit ?? ""}`.trim() : null,
        iv.note || null,
        iv.endHour !== null && iv.endHour !== iv.startHour
          ? `持续至第 ${Math.round(iv.endHour)} 小时` : null,
      ].filter(Boolean).join("；") || "无备注",
      source: demo ? "种子干预记录（DEMO）" : "适配层干预记录",
      severity: VASO_TYPES.includes(iv.type) || iv.type === "ventilation" ? "warn" : "info",
    });
    if (iv.endHour !== null && iv.endHour !== iv.startHour
      && iv.endHour <= input.snapshotHour) {
      push({
        id: `iv-end-${iv.id}`,
        category,
        hour: iv.endHour,
        title: `${interventionLabel(iv)} 停用/结束`,
        detail: iv.note || "干预结束记录",
        source: demo ? "种子干预记录（DEMO）" : "适配层干预记录",
        severity: "info",
      });
    }
  }

  // 扩展用药（workspace 派生/映射，跳过与干预重复的抗感染/血管活性药）
  for (const med of input.medications) {
    if (med.category === "抗感染" || med.category === "血管活性药") continue;
    push({
      id: `med-${med.id}`,
      category: "medication",
      hour: med.startHour,
      title: `${med.name} ${med.dose}`,
      detail: `${med.category}；${med.route} · ${med.frequency}；${med.purpose}`,
      source: med.source,
      severity: "info",
    });
  }

  // 检查/培养结果（检验类事件）
  for (const exam of input.exams) {
    if (exam.hour === null) continue;
    push({
      id: `exam-${exam.id}`,
      category: exam.category === "培养" ? "infection" : "labs",
      hour: exam.hour,
      title: `${exam.title}（${exam.status}）`,
      detail: `${exam.result}；结论：${exam.conclusion}`,
      source: exam.source,
      severity: exam.status === "待回报" ? "warn" : "info",
    });
  }

  // 生命体征异常（由正常转异常的时刻，避免逐小时刷屏）
  const vitalCodes: MetricCode[] = ["hr", "map", "rr", "spo2", "temp"];
  const abnormal = abnormalEvents(vitalCodes.map((code) => ({
    label: METRICS[code].label,
    unit: METRICS[code].unit,
    decimals: METRICS[code].decimals,
    ref: METRICS[code].ref,
    points: input.series[code] ?? [],
  })));
  for (const ev of abnormal) {
    push({
      id: `vital-${ev.label}-${ev.hour}`,
      category: "vitals",
      hour: ev.hour,
      title: `${ev.label} ${ev.direction === "high" ? "偏高" : "偏低"}`,
      detail: `${ev.label} ${ev.value.toFixed(ev.decimals)} ${ev.unit}，超出参考范围`,
      source: demo ? "种子观测（DEMO）" : "适配层观测",
      severity: "warn",
    });
  }

  // 监护报警：FiO2 升高/尿量减少等监护参数越界首现（观测派生）
  const monitorCodes: MetricCode[] = ["fio2", "urine"];
  const monitorAbnormal = abnormalEvents(monitorCodes.map((code) => ({
    label: METRICS[code].label,
    unit: METRICS[code].unit,
    decimals: METRICS[code].decimals,
    ref: METRICS[code].ref,
    points: input.series[code] ?? [],
  })));
  for (const ev of monitorAbnormal) {
    push({
      id: `monitor-${ev.label}-${ev.hour}`,
      category: "monitor",
      hour: ev.hour,
      title: `监护报警：${ev.label} ${ev.direction === "high" ? "偏高" : "偏低"}`,
      detail: `${ev.label} ${ev.value.toFixed(ev.decimals)} ${ev.unit}，超出参考范围`,
      source: demo ? "种子观测（DEMO）" : "适配层观测",
      severity: "warn",
    });
  }

  // 检验异常首现（乳酸/肌酐/血小板/氧合）
  const labCodes: MetricCode[] = ["lactate", "creatinine", "platelets", "pfRatio"];
  const labAbnormal = abnormalEvents(labCodes.map((code) => ({
    label: METRICS[code].label,
    unit: METRICS[code].unit,
    decimals: METRICS[code].decimals,
    ref: METRICS[code].ref,
    points: input.series[code] ?? [],
  })));
  for (const ev of labAbnormal) {
    push({
      id: `lab-${ev.label}-${ev.hour}`,
      category: "labs",
      hour: ev.hour,
      title: `${ev.label} 异常`,
      detail: `${ev.label} ${ev.value.toFixed(ev.decimals)} ${ev.unit}（${ev.direction === "high" ? "偏高" : "偏低"}）`,
      source: demo ? "种子观测（DEMO）" : "适配层观测",
      severity: "warn",
    });
  }

  // 预警触发/升级/处置（history 审计）
  for (const alert of input.alerts) {
    const history = alert.history?.length
      ? alert.history
      : [{
        hour: alert.hour, time: alert.time, kind: "triggered" as const,
        level: alert.level, reason: alert.evidence.reason,
      }];
    for (const [idx, entry] of history.entries()) {
      push({
        id: `alert-${alert.id}-${idx}`,
        category: "alert",
        hour: entry.hour,
        time: entry.time || null,
        title: entry.kind === "triggered"
          ? `预警触发：${alert.title}`
          : entry.kind === "escalated"
            ? `预警升级：${alert.title}`
            : `预警处置：${alert.title}`,
        detail: [
          entry.reason || "无原因记录",
          entry.actor ? `操作者 ${entry.actor}` : null,
          entry.fromStatus && entry.toStatus
            ? `${entry.fromStatus} → ${entry.toStatus}` : null,
        ].filter(Boolean).join("；"),
        source: alert.evidence.window.includes("Java")
          ? "Java 后端预警（权威）" : "本地规则预警 + 处置审计",
        severity: entry.level === "high" ? "high" : "warn",
      });
    }
  }

  // 评分变化（SOFA 变化 ≥2 或 qSOFA 跨阈值才记，避免刷屏）
  const history = [...input.scoreHistory].sort((a, b) => a.hour - b.hour);
  for (let i = 1; i < history.length; i++) {
    const prev = history[i - 1];
    const curr = history[i];
    const sofaDelta = curr.sofa - prev.sofa;
    const qsofaCross = (prev.qsofa < 2 && curr.qsofa >= 2)
      || (prev.qsofa >= 2 && curr.qsofa < 2);
    if (Math.abs(sofaDelta) >= 2 || qsofaCross) {
      push({
        id: `score-${curr.hour}`,
        category: "score",
        hour: curr.hour,
        title: `评分变化 SOFA ${prev.sofa} → ${curr.sofa}`,
        detail: `qSOFA ${prev.qsofa} → ${curr.qsofa}`
          + (curr.sofaComplete ? "" : "；SOFA 不完整，总分为下限"),
        source: demo ? "本地规则评分（DEMO）" : "本地规则评分（参考，正式判定认后端）",
        severity: sofaDelta >= 2 ? "warn" : "info",
      });
    }
  }

  // 重要事件：脓毒症触发、CRRT、插管已在上方分类；此处汇总高等级预警为重要事件锚点
  for (const alert of input.alerts) {
    if (alert.level !== "high") continue;
    push({
      id: `major-${alert.id}`,
      category: "major",
      hour: alert.hour,
      time: alert.time || null,
      title: `重要事件：${alert.title}`,
      detail: alert.evidence.reason || "证据缺失",
      source: alert.evidence.window.includes("Java")
        ? "Java 后端预警（权威）" : "本地规则预警",
      severity: "high",
    });
  }

  return events
    .filter((e) => e.hour <= input.snapshotHour + 0.001 || e.category === "admission")
    .sort((a, b) => a.hour - b.hour || a.id.localeCompare(b.id));
}

export function filterTimelineEvents(
  events: TimelineEvent[],
  args: {
    categories?: TimelineCategory[] | null;
    fromHour?: number | null;
    toHour?: number | null;
    fromTime?: Date | null;
    toTime?: Date | null;
  },
): TimelineEvent[] {
  return events.filter((e) => {
    if (args.categories?.length && !args.categories.includes(e.category)) return false;
    if (args.fromHour !== null && args.fromHour !== undefined && e.hour < args.fromHour) return false;
    if (args.toHour !== null && args.toHour !== undefined && e.hour > args.toHour) return false;
    if (args.fromTime) {
      if (!e.time || new Date(e.time).getTime() < args.fromTime.getTime()) return false;
    }
    if (args.toTime) {
      if (!e.time || new Date(e.time).getTime() > args.toTime.getTime()) return false;
    }
    return true;
  });
}
