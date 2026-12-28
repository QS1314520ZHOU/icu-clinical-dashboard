/**
 * 脓毒症早期预警与动态评估：趋势规则（非机器学习模型）。
 * 在 SOFA/qSOFA/脓毒症触发之外，看变化方向，输出可解释信号与证据。
 * 所有信号标注为规则评估，不得包装成模型预测概率。
 */
import type { RiskLevel } from "./types";

export interface EarlyWarningSignal {
  code: "sofa-rise-6h" | "sofa-rise-24h" | "lactate-rise" | "shock-index" | "urine-fall" | "map-fall";
  label: string;
  level: RiskLevel;
  evidence: string;
}

export interface EarlyWarning {
  /** 规则评估，非机器学习模型 */
  method: "rule-based";
  level: RiskLevel;
  signals: EarlyWarningSignal[];
  disclaimer: string;
}

export interface EarlyWarningInputs {
  sofaNow: number;
  sofa6hAgo: number | null;
  sofa24hAgo: number | null;
  lactateNow: number | null;
  lactate6hAgo: number | null;
  hr: number | null;
  sbp: number | null;
  /** 近 6 小时平均尿量 mL/h */
  urineAvg6h: number | null;
  /** 此前 6 小时平均尿量 mL/h */
  urineAvgPrev6h: number | null;
  mapNow: number | null;
  map6hAgo: number | null;
}

const RANK: Record<RiskLevel, number> = { stable: 0, watch: 1, warn: 2, high: 3 };

export function evaluateEarlyWarning(inputs: EarlyWarningInputs): EarlyWarning {
  const signals: EarlyWarningSignal[] = [];

  if (inputs.sofa6hAgo !== null) {
    const delta = inputs.sofaNow - inputs.sofa6hAgo;
    if (delta >= 2) {
      signals.push({
        code: "sofa-rise-6h", label: "SOFA 6 小时快速升高", level: "warn",
        evidence: `SOFA ${inputs.sofa6hAgo} → ${inputs.sofaNow}（6 小时 Δ+${delta}）`,
      });
    } else if (delta === 1) {
      signals.push({
        code: "sofa-rise-6h", label: "SOFA 6 小时升高", level: "watch",
        evidence: `SOFA ${inputs.sofa6hAgo} → ${inputs.sofaNow}（6 小时 Δ+1）`,
      });
    }
  }
  if (inputs.sofa24hAgo !== null) {
    const delta = inputs.sofaNow - inputs.sofa24hAgo;
    if (delta >= 3) {
      signals.push({
        code: "sofa-rise-24h", label: "SOFA 24 小时显著升高", level: "warn",
        evidence: `SOFA ${inputs.sofa24hAgo} → ${inputs.sofaNow}（24 小时 Δ+${delta}）`,
      });
    } else if (delta === 2) {
      signals.push({
        code: "sofa-rise-24h", label: "SOFA 24 小时升高", level: "watch",
        evidence: `SOFA ${inputs.sofa24hAgo} → ${inputs.sofaNow}（24 小时 Δ+2）`,
      });
    }
  }
  if (inputs.lactateNow !== null && inputs.lactate6hAgo !== null) {
    const delta = inputs.lactateNow - inputs.lactate6hAgo;
    if (inputs.lactateNow >= 2 && delta >= 1) {
      signals.push({
        code: "lactate-rise", label: "乳酸升高", level: inputs.lactateNow >= 4 ? "high" : "warn",
        evidence: `乳酸 ${inputs.lactate6hAgo.toFixed(1)} → ${inputs.lactateNow.toFixed(1)} mmol/L（6 小时 Δ+${delta.toFixed(1)}）`,
      });
    } else if (delta >= 0.5 && inputs.lactateNow >= 2) {
      signals.push({
        code: "lactate-rise", label: "乳酸上升趋势", level: "watch",
        evidence: `乳酸 ${inputs.lactate6hAgo.toFixed(1)} → ${inputs.lactateNow.toFixed(1)} mmol/L`,
      });
    }
  }
  if (inputs.hr !== null && inputs.sbp !== null && inputs.sbp > 0) {
    const si = inputs.hr / inputs.sbp;
    if (si >= 1.0) {
      signals.push({
        code: "shock-index", label: "休克指数升高", level: si >= 1.2 ? "warn" : "watch",
        evidence: `休克指数 ${si.toFixed(2)}（心率 ${Math.round(inputs.hr)} / 收缩压 ${Math.round(inputs.sbp)}）`,
      });
    }
  }
  if (inputs.urineAvg6h !== null && inputs.urineAvgPrev6h !== null && inputs.urineAvgPrev6h > 0) {
    const ratio = inputs.urineAvg6h / inputs.urineAvgPrev6h;
    if (inputs.urineAvg6h < 30 && ratio <= 0.6) {
      signals.push({
        code: "urine-fall", label: "尿量进行性减少", level: "warn",
        evidence: `尿量均值 ${Math.round(inputs.urineAvgPrev6h)} → ${Math.round(inputs.urineAvg6h)} mL/h（近 6 小时比前 6 小时）`,
      });
    } else if (ratio <= 0.6) {
      signals.push({
        code: "urine-fall", label: "尿量下降趋势", level: "watch",
        evidence: `尿量均值 ${Math.round(inputs.urineAvgPrev6h)} → ${Math.round(inputs.urineAvg6h)} mL/h`,
      });
    }
  }
  if (inputs.mapNow !== null && inputs.map6hAgo !== null) {
    const delta = inputs.mapNow - inputs.map6hAgo;
    if (inputs.mapNow < 70 && delta <= -10) {
      signals.push({
        code: "map-fall", label: "MAP 进行性下降", level: "watch",
        evidence: `MAP ${Math.round(inputs.map6hAgo)} → ${Math.round(inputs.mapNow)} mmHg（6 小时 Δ${Math.round(delta)}）`,
      });
    }
  }

  const level = signals.reduce<RiskLevel>(
    (max, s) => (RANK[s.level] > RANK[max] ? s.level : max), "stable",
  );
  return {
    method: "rule-based",
    level,
    signals,
    disclaimer: "趋势规则评估，非机器学习模型，不输出预测概率",
  };
}
