/**
 * 脓毒症预警规则（Sepsis-3 思路，规则评估，非机器学习模型、非临床诊断）。
 *
 * 口径（见 docs/CLINICAL_RULES.md）：
 * - 疑似感染须培养-抗生素配对（lib/infection.ts），未配对弱信号不触发；
 * - 基线 SOFA = 感染事件前 48h 窗内最低 SOFA（repository 层计算，
 *   优先完整评分）；当前/峰值 SOFA 与基线差 ≥2 触发，峰值取
 *   [事件前 48h, 当前] 内的最高 SOFA，覆盖「SOFA 先升、感染事件后确认」；
 * - 评估窗为事件后 48h；触发后按灌注分层，触发本身至少 warn
 *   （已发生器官功能障碍，不能只报 watch）：
 *   乳酸 ≥4 或 MAP <65 且需升压药 → high；乳酸 ≥2 或尿量 <30 → warn。
 */
import type { RiskLevel } from "./types";

export interface SepsisInputs {
  /** 疑似感染事件距当前小时数，null 表示无事件 */
  hoursSinceSuspectedInfection: number | null;
  /** 培养-抗生素是否配对；未配对不触发 */
  infectionPaired: boolean;
  baselineSofa: number | null;
  baselineComplete: boolean;
  currentSofa: number | null;
  /** [事件前48h, 当前] 内 SOFA 峰值 */
  peakSofa: number | null;
  lactate: number | null;
  map: number | null;
  urineMlPerHour: number | null;
  onVasopressor: boolean;
}

export interface SepsisEvaluation {
  triggered: boolean;
  level: RiskLevel;
  sofaDelta: number | null;
  peakDelta: number | null;
  reasons: string[];
  missing: string[];
}

export const INFECTION_WINDOW_HOURS = 48;
export const BASELINE_WINDOW_HOURS = 48;

export function evaluateSepsis(inputs: SepsisInputs): SepsisEvaluation {
  const reasons: string[] = [];
  const missing: string[] = [];
  if (inputs.lactate === null) missing.push("乳酸");
  if (inputs.map === null) missing.push("MAP");
  if (inputs.urineMlPerHour === null) missing.push("尿量");
  if (!inputs.baselineComplete && inputs.baselineSofa !== null) missing.push("基线SOFA不完整");

  const sofaDelta =
    inputs.baselineSofa !== null && inputs.currentSofa !== null
      ? inputs.currentSofa - inputs.baselineSofa
      : null;
  const peakDelta =
    inputs.baselineSofa !== null && inputs.peakSofa !== null
      ? inputs.peakSofa - inputs.baselineSofa
      : null;

  const inWindow =
    inputs.hoursSinceSuspectedInfection !== null &&
    inputs.hoursSinceSuspectedInfection >= 0 &&
    inputs.hoursSinceSuspectedInfection <= INFECTION_WINDOW_HOURS;

  if (!inWindow) {
    return {
      triggered: false, level: "stable", sofaDelta, peakDelta,
      reasons: ["评估窗内无疑似感染事件"], missing,
    };
  }
  if (!inputs.infectionPaired) {
    return {
      triggered: false, level: "watch", sofaDelta, peakDelta,
      reasons: [
        `感染弱信号（抗生素/培养未配对）后 ${inputs.hoursSinceSuspectedInfection} 小时，不作为脓毒症触发依据`,
      ],
      missing,
    };
  }
  reasons.push(`疑似感染（培养-抗生素配对）后 ${inputs.hoursSinceSuspectedInfection} 小时`);

  if (sofaDelta === null && peakDelta === null) {
    return {
      triggered: false, level: "watch", sofaDelta, peakDelta,
      reasons: [...reasons, "SOFA 基线或当前值缺失，无法判定升高幅度"],
      missing: [...missing, "SOFA"],
    };
  }
  reasons.push(
    `SOFA 基线 ${inputs.baselineSofa} → 当前 ${inputs.currentSofa}（Δ${(sofaDelta ?? 0) >= 0 ? "+" : ""}${sofaDelta}），窗内峰值 ${inputs.peakSofa}（Δ${(peakDelta ?? 0) >= 0 ? "+" : ""}${peakDelta}）`,
  );

  const maxDelta = Math.max(sofaDelta ?? -Infinity, peakDelta ?? -Infinity);
  if (maxDelta < 2) {
    return { triggered: false, level: "watch", sofaDelta, peakDelta, reasons, missing };
  }
  if ((peakDelta ?? -Infinity) >= 2 && (sofaDelta ?? -Infinity) < 2) {
    reasons.push("SOFA 升高发生在感染确认前后窗内（峰值判定）");
  }

  // 已触发：至少 warn（器官功能障碍已发生），灌注指标再抬升
  let level: RiskLevel = "warn";
  if (inputs.lactate !== null && inputs.lactate >= 2) {
    reasons.push(`乳酸 ${inputs.lactate.toFixed(1)} mmol/L ≥2`);
  }
  if (inputs.urineMlPerHour !== null && inputs.urineMlPerHour < 30) {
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
  if (level === "warn" && inputs.lactate !== null && inputs.lactate < 2) {
    reasons.push("灌注指标暂未达高风险阈值，触发本身定为警告");
  }

  return { triggered: true, level, sofaDelta, peakDelta, reasons, missing };
}

export interface OverallRisk {
  level: RiskLevel;
  /** 数据不完整，等级可能被低估 */
  uncertain: boolean;
  reasons: string[];
}

/**
 * 综合风险：脓毒症分层、SOFA、qSOFA、持续低灌注/低氧取最高。
 * - 单点 MAP/SpO2 不直接定高风险：须近 3 小时内 ≥2 小时异常，
 *   或极端值（MAP <55 / SpO2 <85）单点即高风险；输入须已时效过滤。
 * - SOFA/qSOFA 不完整时等级为下限并标 uncertain；SOFA 下限已 ≥8
 *   且不完整时至少 warn（真实值可能 ≥10）。
 */
export function overallRisk(args: {
  sepsisLevel: RiskLevel;
  sepsisTriggered: boolean;
  sofaTotal: number;
  sofaComplete: boolean;
  qsofaTotal: number;
  qsofaComplete: boolean;
  map: number | null;
  spo2: number | null;
  /** 近 3 小时 MAP <60 的小时数 */
  mapLowHours: number;
  /** 近 3 小时 SpO2 <88 的小时数 */
  spo2LowHours: number;
}): OverallRisk {
  const reasons: string[] = [];
  let level: RiskLevel = "stable";
  const raise = (next: RiskLevel, reason: string) => {
    const rank: Record<RiskLevel, number> = { stable: 0, watch: 1, warn: 2, high: 3 };
    if (rank[next] > rank[level]) level = next;
    reasons.push(reason);
  };

  if (args.sepsisTriggered) raise(args.sepsisLevel, `脓毒症预警触发（${{ high: "高风险", warn: "警告", watch: "关注", stable: "稳定" }[args.sepsisLevel]}）`);
  if (args.sofaTotal >= 10) raise("high", `SOFA ${args.sofaTotal} ≥10`);
  else if (args.sofaTotal >= 6) raise("warn", `SOFA ${args.sofaTotal} ≥6`);
  else if (args.sofaTotal >= 3) raise("watch", `SOFA ${args.sofaTotal} ≥3`);
  if (!args.sofaComplete && args.sofaTotal >= 8) {
    raise("warn", `SOFA ≥${args.sofaTotal} 且不完整，真实值可能更高`);
  }
  if (args.qsofaTotal >= 2) raise("warn", `qSOFA ${args.qsofaTotal} ≥2`);
  else if (args.qsofaTotal === 1) raise("watch", "qSOFA 1");
  if (args.map !== null && args.map < 55) raise("high", `MAP ${Math.round(args.map)} <55`);
  else if (args.mapLowHours >= 2) raise("high", `MAP <60 持续 ${args.mapLowHours} 小时`);
  else if (args.map !== null && args.map < 60) raise("warn", `MAP ${Math.round(args.map)} <60（单点，未持续）`);
  if (args.spo2 !== null && args.spo2 < 85) raise("high", `SpO₂ ${Math.round(args.spo2)}% <85%`);
  else if (args.spo2LowHours >= 2) raise("high", `SpO₂ <88% 持续 ${args.spo2LowHours} 小时`);
  else if (args.spo2 !== null && args.spo2 < 88) raise("warn", `SpO₂ ${Math.round(args.spo2)}% <88%（单点，未持续）`);

  const uncertain = !args.sofaComplete || !args.qsofaComplete;
  if (uncertain) reasons.push("评分数据不完整，风险等级为下限");
  return { level, uncertain, reasons };
}
