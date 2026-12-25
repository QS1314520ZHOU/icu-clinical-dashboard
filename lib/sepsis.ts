/**
 * 脓毒症预警规则（Sepsis-3 思路，演示规则，非临床诊断）：
 * 疑似感染（抗生素/血培养事件）合并 SOFA 急性升高 ≥2 分触发；
 * 再结合乳酸 / MAP / 尿量分层：乳酸 ≥4 或 MAP <65 且需升压药 → 高风险，
 * 乳酸 ≥2 或尿量 <30 mL/h → 警告，其余为关注。
 */
import type { RiskLevel } from "./types";

export interface SepsisInputs {
  /** 疑似感染事件距当前小时数，null 表示无事件或超出窗口 */
  hoursSinceSuspectedInfection: number | null;
  baselineSofa: number | null;
  currentSofa: number | null;
  lactate: number | null;
  map: number | null;
  urineMlPerHour: number | null;
  onVasopressor: boolean;
}

export interface SepsisEvaluation {
  triggered: boolean;
  level: RiskLevel;
  sofaDelta: number | null;
  reasons: string[];
  missing: string[];
}

/** 疑似感染窗口：事件后 48h 内（Sepsis-3 常用口径的演示简化） */
export const INFECTION_WINDOW_HOURS = 48;

export function evaluateSepsis(inputs: SepsisInputs): SepsisEvaluation {
  const reasons: string[] = [];
  const missing: string[] = [];
  if (inputs.lactate === null) missing.push("乳酸");
  if (inputs.map === null) missing.push("MAP");
  if (inputs.urineMlPerHour === null) missing.push("尿量");

  const sofaDelta =
    inputs.baselineSofa !== null && inputs.currentSofa !== null
      ? inputs.currentSofa - inputs.baselineSofa
      : null;

  const hasInfection =
    inputs.hoursSinceSuspectedInfection !== null &&
    inputs.hoursSinceSuspectedInfection >= 0 &&
    inputs.hoursSinceSuspectedInfection <= INFECTION_WINDOW_HOURS;

  if (!hasInfection) {
    return { triggered: false, level: "stable", sofaDelta, reasons: ["无疑似感染事件"], missing };
  }
  reasons.push(`疑似感染事件后 ${inputs.hoursSinceSuspectedInfection} 小时`);

  if (sofaDelta === null) {
    return {
      triggered: false, level: "watch", sofaDelta,
      reasons: [...reasons, "SOFA 基线或当前值缺失，无法判定升高幅度"],
      missing: [...missing, "SOFA"],
    };
  }
  reasons.push(`SOFA ${inputs.baselineSofa} → ${inputs.currentSofa}（Δ${sofaDelta >= 0 ? "+" : ""}${sofaDelta}）`);

  if (sofaDelta < 2) {
    return { triggered: false, level: "watch", sofaDelta, reasons, missing };
  }

  // 已触发，按灌注指标分层
  let level: RiskLevel = "watch";
  if (inputs.lactate !== null && inputs.lactate >= 2) {
    level = "warn";
    reasons.push(`乳酸 ${inputs.lactate.toFixed(1)} mmol/L ≥2`);
  }
  if (inputs.urineMlPerHour !== null && inputs.urineMlPerHour < 30) {
    if (level === "watch") level = "warn";
    reasons.push(`尿量 ${Math.round(inputs.urineMlPerHour)} mL/h <30`);
  }
  if (inputs.lactate !== null && inputs.lactate >= 4) {
    level = "high";
    reasons.push(`乳酸 ${inputs.lactate.toFixed(1)} mmol/L ≥4`);
  }
  if (inputs.map !== null && inputs.map < 65 && inputs.onVasopressor) {
    level = "high";
    reasons.push(`MAP ${Math.round(inputs.map)} mmHg <65 且使用升压药`);
  }
  if (level === "watch") reasons.push("灌注指标暂未达警告阈值");

  return { triggered: true, level, sofaDelta, reasons, missing };
}

/** 综合风险等级：取脓毒症分层、SOFA 总分、qSOFA 的最高者 */
export function overallRisk(args: {
  sepsisLevel: RiskLevel;
  sepsisTriggered: boolean;
  sofaTotal: number;
  qsofaTotal: number;
  map: number | null;
  spo2: number | null;
}): RiskLevel {
  if (args.sepsisTriggered && args.sepsisLevel === "high") return "high";
  if (args.sofaTotal >= 10) return "high";
  if (args.map !== null && args.map < 60) return "high";
  if (args.spo2 !== null && args.spo2 < 88) return "high";
  if (args.sepsisTriggered) return args.sepsisLevel === "watch" ? "warn" : args.sepsisLevel;
  if (args.sofaTotal >= 6 || args.qsofaTotal >= 2) return "warn";
  if (args.sofaTotal >= 3 || args.qsofaTotal === 1) return "watch";
  return "stable";
}
