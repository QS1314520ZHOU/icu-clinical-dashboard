/**
 * 临床核查提示（规则引擎，非 AI、非机器学习模型）：
 * 恶化趋势核查清单 / Bundle 时效倒计时 / 关键指标异常核查 / 评分变化解读。
 * 阈值只用本仓既有口径（MAP<65、SpO₂<90、乳酸≥2/≥4、尿量<30、
 * 检验参考范围、趋势信号既有阈值）与 SSC 1 小时 Bundle 时效
 * （乳酸/血培养/抗生素 1 小时、补液启动 3 小时窗、乳酸>2 时
 * 2–4 小时复测）；不新造临床阈值。全部只提示核查，不给诊断与医嘱；
 * 资料不足显式标注，缺失不算正常。调研依据见
 * docs/AI_CLINICAL_RESEARCH.md。
 */
import type { EarlyWarningSignal } from "./early-warning";
import type { Intervention, MetricCode, RiskLevel } from "./types";

export interface CheckItem {
  code: string;
  title: string;
  level: RiskLevel;
  /** 触发依据（数值/趋势原文） */
  basis: string;
  /** 建议核查动作（核查/确认类，不下医嘱） */
  action: string;
}

const SIGNAL_ACTIONS: Record<EarlyWarningSignal["code"], string> = {
  "sofa-rise-6h": "核查各器官子分变化来源，确认呼吸/循环支持与检验是否已复测",
  "sofa-rise-24h": "核查 24 小时内器官功能变化与感染控制情况，确认是否需上级医师复核",
  "lactate-rise": "核查灌注状态与乳酸复测时点，确认血培养/抗生素/补液时效（见 Bundle 倒计时）",
  "shock-index": "核查心率与收缩压测量可靠性、容量与出血/感染因素，确认循环评估已更新",
  "urine-fall": "核查尿管通畅与记录完整性、容量与肾灌注，确认出入量记录无遗漏",
  "map-fall": "核查血压测量与血管活性药泵入状态，确认 MAP 目标与循环评估已复核",
};

/** 恶化趋势预警解释与核查清单：信号原文 + 对应核查动作。 */
export function deteriorationChecks(
  signals: EarlyWarningSignal[],
): CheckItem[] {
  return signals.map((signal) => ({
    code: signal.code,
    title: signal.label,
    level: signal.level,
    basis: signal.evidence,
    action: SIGNAL_ACTIONS[signal.code],
  }));
}

export interface LabLatest {
  code: string;
  label: string;
  unit: string;
  ref: [number, number] | null;
  value: number | null;
  decimals: number;
}

/**
 * 关键指标异常处置核查提示：只提示复核/复测/确认记录，
 * 不给处置医嘱。血糖无检验数据源，不在此列（资料不足，见调研文档）。
 */
export function keyIndicatorChecks(input: {
  latest: Partial<Record<MetricCode, number | null>>;
  labs: LabLatest[];
}): CheckItem[] {
  const items: CheckItem[] = [];
  const { latest } = input;
  const push = (
    code: string, title: string, level: RiskLevel, basis: string, action: string,
  ) => items.push({ code, title, level, basis, action });

  if (latest.map !== null && latest.map !== undefined && latest.map < 65) {
    push("map-low", "MAP 低于 65 mmHg", "high",
      `MAP ${Math.round(latest.map)} mmHg`,
      "核查血压测量、血管活性药泵入与容量状态，确认循环评估与 MAP 目标已复核");
  }
  if (latest.lactate !== null && latest.lactate !== undefined && latest.lactate >= 2) {
    push("lactate-high", latest.lactate >= 4 ? "乳酸显著升高" : "乳酸升高",
      latest.lactate >= 4 ? "high" : "warn",
      `乳酸 ${latest.lactate.toFixed(1)} mmol/L`,
      "核查灌注状态，确认乳酸已按 2–4 小时窗安排复测、Bundle 时效无遗漏");
  }
  if (latest.spo2 !== null && latest.spo2 !== undefined && latest.spo2 < 90) {
    push("spo2-low", "血氧饱和度低于 90%", "high",
      `SpO₂ ${Math.round(latest.spo2)}%`,
      "核查探头信号、气道与呼吸支持参数，确认氧合评估已更新");
  }
  if (latest.urine !== null && latest.urine !== undefined && latest.urine < 30) {
    push("urine-low", "尿量低于 30 mL/h", "warn",
      `尿量 ${Math.round(latest.urine)} mL/h`,
      "核查尿管通畅、记录完整性与肾灌注，确认出入量无漏记");
  }
  if (latest.gcs !== null && latest.gcs !== undefined && latest.gcs <= 8) {
    push("gcs-low", "GCS 不高于 8 分", "warn",
      `GCS ${Math.round(latest.gcs)} 分`,
      "核查意识评估时点与镇静状态，确认气道保护评估已记录");
  }
  // 电解质/酸碱：按检验参考范围判定，只核查复测与记录
  for (const lab of input.labs) {
    if (!["k", "na", "ca", "mg", "ph"].includes(lab.code)) continue;
    if (lab.value === null || !lab.ref) continue;
    if (lab.value >= lab.ref[0] && lab.value <= lab.ref[1]) continue;
    push(`lab-${lab.code}`, `${lab.label}超出参考范围`, "warn",
      `${lab.label} ${lab.value.toFixed(lab.decimals)} ${lab.unit}（参考 ${lab.ref[0]}–${lab.ref[1]}）`,
      `核查${lab.label}标本与复测安排，确认相关评估已更新`);
  }
  return items;
}

export type BundleItemStatus = "done" | "done-late" | "overdue" | "due" | "unknown";

export interface BundleCountdownItem {
  code: string;
  label: string;
  /** 时效窗（小时，相对 T0） */
  windowHours: number;
  doneHour: number | null;
  status: BundleItemStatus;
  /** 距时效窗截止剩余分钟；已完成/未知为 null，负数表示已超时分钟 */
  remainingMinutes: number | null;
  note: string;
}

export interface BundleCountdown {
  /** 疑似感染时点（T0 参考）；null=资料不足，不做倒计时 */
  t0Hour: number | null;
  items: BundleCountdownItem[];
  missing: string[];
}

/**
 * Bundle 时效倒计时：以疑似感染事件时点为 T0 参考（非 ICU-05
 * 正式判定，正式口径仍以 quality/Java 规则为准）。
 * 乳酸/血培养/抗生素 1 小时窗，补液启动 3 小时窗；
 * 本卡只核启动时点；补液量达标判定在 Java ICU-05（护理静脉入量逐时累计，sepsis 661c1ad）。
 */
export function bundleCountdown(input: {
  episodeHour: number | null;
  nowHour: number;
  interventions: Intervention[];
  lactateHours: number[];
  mapLatest: number | null;
}): BundleCountdown {
  if (input.episodeHour === null) {
    return {
      t0Hour: null,
      items: [],
      missing: ["疑似感染时点未知，Bundle 时效无法倒计时"],
    };
  }
  const t0 = input.episodeHour;
  const firstAtOrAfter = (hours: number[]): number | null => {
    const candidates = hours.filter((h) => h >= t0 - 2 && h <= input.nowHour);
    return candidates.length ? Math.min(...candidates) : null;
  };
  const interventionHours = (types: Intervention["type"][]) =>
    input.interventions.filter((i) => types.includes(i.type)).map((i) => i.startHour);

  const definitions: {
    code: string; label: string; windowHours: number;
    doneHour: number | null; note: string;
  }[] = [
    {
      code: "lactate", label: "测乳酸", windowHours: 1,
      doneHour: firstAtOrAfter(input.lactateHours),
      note: "乳酸>2 mmol/L 时 2–4 小时复测",
    },
    {
      code: "culture", label: "血培养（抗生素前）", windowHours: 1,
      doneHour: firstAtOrAfter(interventionHours(["culture"])),
      note: "培养不应延误抗生素",
    },
    {
      code: "antibiotic", label: "广谱抗生素", windowHours: 1,
      doneHour: firstAtOrAfter(interventionHours(["antibiotic"])),
      note: "休克/很可能脓毒症 1 小时内",
    },
    {
      code: "fluid", label: "液体复苏启动", windowHours: 3,
      doneHour: firstAtOrAfter(interventionHours(["fluid"])),
      note: "本卡只核启动时点，补液量见 ICU-05 判定",
    },
  ];
  const vasoHour = firstAtOrAfter(interventionHours(
    ["norepinephrine", "epinephrine", "dopamine", "dobutamine"]));
  if (vasoHour !== null || (input.mapLatest !== null && input.mapLatest < 65)) {
    definitions.push({
      code: "vasopressor", label: "血管活性药（MAP<65 时）", windowHours: 1,
      doneHour: vasoHour,
      note: "目标 MAP 约 65 mmHg，由医护判断",
    });
  }

  const items = definitions.map((def): BundleCountdownItem => {
    const deadline = t0 + def.windowHours;
    if (def.doneHour !== null) {
      return {
        ...def,
        status: def.doneHour > deadline ? "done-late" : "done",
        remainingMinutes: null,
      };
    }
    const remaining = Math.round((deadline - input.nowHour) * 60);
    return {
      ...def,
      status: remaining < 0 ? "overdue" : "due",
      remainingMinutes: remaining,
    };
  });
  return { t0Hour: t0, items, missing: [] };
}

export interface ScoreHistoryPoint {
  hour: number;
  sofa: number;
  qsofa: number;
  sofaComplete: boolean;
}

/** 风险评分变化解读：SOFA/qSOFA 变化与器官子分，标注完整性。 */
export function riskChangeLines(input: {
  history: ScoreHistoryPoint[];
  nowHour: number;
  sofaNow: number;
  sofaComplete: boolean;
  missingOrgans: string[];
  partialOrgans: string[];
  subScores: { label: string; score: number | null }[];
  qsofaNow: number;
}): string[] {
  const lines: string[] = [];
  const atOrBefore = (hour: number): ScoreHistoryPoint | null => {
    const candidates = input.history.filter((h) => h.hour <= hour);
    return candidates.length ? candidates[candidates.length - 1] : null;
  };
  const deltaText = (label: string, before: ScoreHistoryPoint | null) => {
    if (!before) {
      lines.push(`${label}：历史评分不足，无法比较（资料不足）`);
      return;
    }
    const delta = input.sofaNow - before.sofa;
    const direction = delta > 0 ? `升高 ${delta} 分` : delta < 0 ? `下降 ${-delta} 分` : "无变化";
    lines.push(
      `SOFA ${label}：${before.sofa} → ${input.sofaNow}（${direction}）`
      + (before.sofaComplete && input.sofaComplete ? "" : "，含不完整评分，仅作下限比较"),
    );
  };
  deltaText("近 6 小时", atOrBefore(input.nowHour - 6));
  deltaText("近 24 小时", atOrBefore(input.nowHour - 24));

  const impaired = input.subScores.filter((s) => (s.score ?? 0) >= 2);
  lines.push(impaired.length
    ? `器官子分≥2：${impaired.map((s) => `${s.label} ${s.score} 分`).join("、")}`
    : "暂无器官子分≥2（缺失不算正常）");
  if (!input.sofaComplete) {
    const missing = [...input.missingOrgans,
      ...input.partialOrgans.map((o) => `${o}不完整`)];
    lines.push(`SOFA 不完整：${missing.join("、")}，总分为下限`);
  }
  lines.push(`qSOFA ${input.qsofaNow} / 3（床旁提示，不单独作筛查结论）`);
  return lines;
}
