/**
 * 风险预测页派生层：七个风险任务的「趋势规则信号」。
 *
 * 口径（与 docs/KNOWN_ISSUES_BACKLOG.md K-08 一致）：
 * - 真实 ML 模型未启用（后端 models/status 恒未就绪）时，页面必须显示
 *   「模型未启用，暂无有效预测」；本文件只产出确定性趋势规则等级，
 *   不输出概率、不用固定分数冒充模型输出，等级来自可解释阈值与证据链。
 * - 规则信号复用既有快照（SOFA 子分 / 脓毒症规则 / early-warning 趋势信号），
 *   不另建第二套评分；真实模式正式临床判定仍认 Java 后端，本页规则仅作
 *   趋势参考并明示。
 * - 缺失不伪造：关键输入缺失的任务等级为 insufficient（数据不足），
 *   不显示「稳定」；完整性按任务所需输入逐项计数。
 */
import type { MetricCode, ModelStatus, RiskLevel } from "./types";
import { METRICS } from "./types";

export type RiskTaskCode =
  | "sepsis" | "shock" | "respiratory" | "aki"
  | "circulatory" | "organ" | "overall";

export type RiskTaskLevel = RiskLevel | "insufficient";

export const RISK_TASK_LEVEL_LABEL: Record<RiskTaskLevel, string> = {
  high: "高风险",
  warn: "警告",
  watch: "关注",
  stable: "稳定",
  insufficient: "数据不足",
};

export interface RiskTaskDef {
  code: RiskTaskCode;
  label: string;
  /** 模型目标窗口（模型未启用时仅作任务定义展示） */
  modelWindow: string;
  /** 趋势规则实际观察窗 */
  trendWindow: string;
  /** 完整性计数所需的输入标签 */
  requiredInputs: string[];
}

export const RISK_TASKS: RiskTaskDef[] = [
  { code: "sepsis", label: "脓毒症", modelWindow: "未来 12 小时", trendWindow: "感染事件后 48h + 近 6h 趋势", requiredInputs: ["疑似感染事件", "SOFA", "乳酸", "体温"] },
  { code: "shock", label: "休克", modelWindow: "未来 6 小时", trendWindow: "近 6h 趋势", requiredInputs: ["MAP", "乳酸", "血管活性药", "尿量"] },
  { code: "respiratory", label: "呼吸恶化", modelWindow: "未来 12 小时", trendWindow: "近 6–24h 趋势", requiredInputs: ["SpO₂", "呼吸频率", "PaO₂/FiO₂", "FiO₂"] },
  { code: "aki", label: "AKI（急性肾损伤）", modelWindow: "未来 24 小时", trendWindow: "近 24h 趋势", requiredInputs: ["肌酐", "尿量", "尿量覆盖"] },
  { code: "circulatory", label: "循环衰竭", modelWindow: "未来 12 小时", trendWindow: "近 6h 趋势", requiredInputs: ["MAP", "心率", "乳酸", "血管活性药"] },
  { code: "organ", label: "器官恶化", modelWindow: "未来 24 小时", trendWindow: "近 6–24h SOFA 变化", requiredInputs: ["SOFA 总分", "器官子分", "SOFA 完整性"] },
  { code: "overall", label: "整体恶化", modelWindow: "未来 12 小时", trendWindow: "近 6–24h 综合趋势", requiredInputs: ["综合风险", "qSOFA", "趋势信号", "SOFA"] },
];

export interface RiskFactor {
  label: string;
  evidence: string;
  direction: "adverse" | "protective" | "missing" | "neutral";
}

export interface RiskTaskResult {
  code: RiskTaskCode;
  label: string;
  level: RiskTaskLevel;
  modelWindow: string;
  trendWindow: string;
  factors: RiskFactor[];
  /** 相关数据（原始值 + 单位，缺失明说） */
  relatedData: string[];
  completeness: { present: number; total: number; missing: string[] };
  /** 适用状态：规则对该患者当前数据是否适用 */
  applicability: "适用" | "部分适用" | "不适用（数据不足）";
  applicabilityReason: string;
}

/** 风险派生所需的最小快照输入（由总览截面/患者详情装配，避免耦合引擎内部） */
export interface RiskInput {
  latest: Partial<Record<MetricCode, number | null>>;
  sofaTotal: number;
  sofaComplete: boolean;
  sofaMissingOrgans: string[];
  /** organ -> 子分（null=缺失） */
  organScores: Record<string, number | null>;
  qsofaTotal: number;
  qsofaComplete: boolean;
  sepsisTriggered: boolean;
  sepsisLevel: RiskLevel;
  sepsisReasons: string[];
  sepsisMissing: string[];
  infectionPaired: boolean;
  hasInfectionEpisode: boolean;
  earlyWarningLevel: RiskLevel;
  earlyWarningSignals: { label: string; level: RiskLevel; evidence: string }[];
  overallRisk: RiskLevel;
  overallRiskReasons: string[];
  riskUncertain: boolean;
  urine24h: number | null;
  urineCoverageHours: number;
  /** null = 用药记录未知（真实模式未映射时不得当未用） */
  onVasopressor: boolean | null;
  ventilated: boolean | null;
}

const RANK: Record<RiskLevel, number> = { stable: 0, watch: 1, warn: 2, high: 3 };
const maxLevel = (a: RiskLevel, b: RiskLevel): RiskLevel =>
  RANK[a] >= RANK[b] ? a : b;

function fmt(input: RiskInput, code: MetricCode): string {
  const meta = METRICS[code];
  const value = input.latest[code];
  return value === null || value === undefined
    ? `${meta.label} 缺失`
    : `${meta.label} ${value.toFixed(meta.decimals)} ${meta.unit}`.trim();
}

function completeness(
  required: string[], presentFlags: boolean[],
): RiskTaskResult["completeness"] {
  const missing = required.filter((_, i) => !presentFlags[i]);
  return { present: required.length - missing.length, total: required.length, missing };
}

function applicabilityOf(
  c: RiskTaskResult["completeness"], level: RiskTaskLevel,
): Pick<RiskTaskResult, "applicability" | "applicabilityReason"> {
  if (level === "insufficient" || c.present === 0) {
    return {
      applicability: "不适用（数据不足）",
      applicabilityReason: `关键输入缺失（${c.missing.join("、") || "无可用数据"}），规则不判定，不显示稳定`,
    };
  }
  if (c.missing.length) {
    return {
      applicability: "部分适用",
      applicabilityReason: `缺失 ${c.missing.join("、")}，等级为已知数据下的下限，可能被低估`,
    };
  }
  return { applicability: "适用", applicabilityReason: "所需输入齐全" };
}

function signalFactors(
  input: RiskInput, codes: string[],
): RiskFactor[] {
  return input.earlyWarningSignals
    .filter((s) => codes.some((c) => s.label.includes(c)))
    .map((s) => ({ label: s.label, evidence: s.evidence, direction: "adverse" as const }));
}

export function buildRiskTasks(input: RiskInput): RiskTaskResult[] {
  const v = (code: MetricCode) => input.latest[code] ?? null;
  const map = v("map"); const lactate = v("lactate"); const urine = v("urine");
  const spo2 = v("spo2"); const rr = v("rr"); const pf = v("pfRatio");
  const creatinine = v("creatinine"); const hr = v("hr"); const temp = v("temp");
  const results: RiskTaskResult[] = [];

  // ---- 脓毒症 ----
  {
    const def = RISK_TASKS[0];
    const c = completeness(def.requiredInputs, [
      true, // 感染事件有无本身是已知事实（无事件≠缺失）
      input.sofaComplete || input.sofaTotal > 0,
      lactate !== null, temp !== null,
    ]);
    const factors: RiskFactor[] = input.sepsisReasons.map((r) => ({
      label: "脓毒症规则证据", evidence: r,
      direction: input.sepsisTriggered ? "adverse" : "neutral",
    }));
    if (temp !== null && temp >= 38.3) {
      factors.push({ label: "发热", evidence: `体温 ${temp.toFixed(1)} ℃ ≥38.3`, direction: "adverse" });
    }
    if (lactate === null) {
      factors.push({ label: "乳酸", evidence: "乳酸缺失，灌注分层不完整", direction: "missing" });
    }
    let level: RiskTaskLevel;
    if (input.sepsisTriggered) level = input.sepsisLevel;
    else if (input.infectionPaired
      && (input.earlyWarningLevel === "high" || input.earlyWarningLevel === "warn")) level = "warn";
    else if (input.infectionPaired || input.hasInfectionEpisode) level = "watch";
    else if (!input.sofaComplete) level = "insufficient";
    else level = "stable";
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [fmt(input, "temp"), fmt(input, "lactate"),
        `SOFA ${input.sofaComplete ? input.sofaTotal : `≥${input.sofaTotal}（不完整）`}`,
        input.infectionPaired ? "疑似感染已配对（培养+抗生素）"
          : input.hasInfectionEpisode ? "感染弱信号（未配对）" : "评估窗内无疑似感染事件"],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- 休克 ----
  {
    const def = RISK_TASKS[1];
    const c = completeness(def.requiredInputs, [
      map !== null, lactate !== null, input.onVasopressor !== null, urine !== null,
    ]);
    const factors: RiskFactor[] = [
      ...signalFactors(input, ["乳酸", "MAP", "休克指数", "尿量"]),
    ];
    let level: RiskTaskLevel = "stable";
    if (map === null && lactate === null) level = "insufficient";
    else {
      if (map !== null && map < 65 && input.onVasopressor) {
        level = "high";
        factors.push({ label: "低灌注合并升压药", evidence: `MAP ${Math.round(map)} mmHg <65 且使用血管活性药`, direction: "adverse" });
      } else if (map !== null && map < 65) {
        level = maxLevel(level, "warn");
        factors.push({ label: "MAP 偏低", evidence: `MAP ${Math.round(map)} mmHg <65`, direction: "adverse" });
      } else if (map !== null && map < 70) {
        level = maxLevel(level, "watch");
        factors.push({ label: "MAP 临界", evidence: `MAP ${Math.round(map)} mmHg <70`, direction: "adverse" });
      }
      if (lactate !== null && lactate >= 4) {
        level = "high";
        factors.push({ label: "乳酸显著升高", evidence: `乳酸 ${lactate.toFixed(1)} mmol/L ≥4`, direction: "adverse" });
      } else if (lactate !== null && lactate >= 2) {
        level = maxLevel(level, "warn");
        factors.push({ label: "乳酸升高", evidence: `乳酸 ${lactate.toFixed(1)} mmol/L ≥2`, direction: "adverse" });
      }
      if (input.onVasopressor) {
        level = maxLevel(level, "watch");
        factors.push({ label: "血管活性药", evidence: "血管活性药使用中（循环依赖支持）", direction: "adverse" });
      }
      if (input.onVasopressor === null) {
        factors.push({ label: "血管活性药", evidence: "用药记录未知，不按未用处理", direction: "missing" });
      }
      if (urine !== null && urine < 30) {
        level = maxLevel(level, "watch");
        factors.push({ label: "少尿", evidence: `尿量 ${Math.round(urine)} mL/h <30`, direction: "adverse" });
      }
      if (!factors.length) {
        factors.push({ label: "灌注指标", evidence: "MAP/乳酸/尿量未达规则阈值", direction: "protective" });
      }
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [fmt(input, "map"), fmt(input, "lactate"), fmt(input, "urine"),
        input.onVasopressor === null ? "血管活性药 未知"
          : input.onVasopressor ? "血管活性药 使用中" : "血管活性药 未使用"],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- 呼吸恶化 ----
  {
    const def = RISK_TASKS[2];
    const c = completeness(def.requiredInputs, [
      spo2 !== null, rr !== null, pf !== null, v("fio2") !== null,
    ]);
    const factors: RiskFactor[] = [];
    const respScore = input.organScores.respiratory ?? null;
    let level: RiskTaskLevel = "stable";
    if (spo2 === null && pf === null && rr === null) level = "insufficient";
    else {
      if (pf !== null && pf < 100) {
        level = "high";
        factors.push({ label: "氧合指数重度下降", evidence: `PaO₂/FiO₂ ${Math.round(pf)} mmHg <100`, direction: "adverse" });
      } else if (pf !== null && pf < 200) {
        level = maxLevel(level, "warn");
        factors.push({ label: "氧合指数下降", evidence: `PaO₂/FiO₂ ${Math.round(pf)} mmHg <200`, direction: "adverse" });
      } else if (pf !== null && pf < 300) {
        level = maxLevel(level, "watch");
        factors.push({ label: "氧合指数偏低", evidence: `PaO₂/FiO₂ ${Math.round(pf)} mmHg <300`, direction: "adverse" });
      }
      if (spo2 !== null && spo2 < 88) {
        level = "high";
        factors.push({ label: "低氧血症", evidence: `SpO₂ ${Math.round(spo2)}% <88%`, direction: "adverse" });
      } else if (spo2 !== null && spo2 < 92) {
        level = maxLevel(level, "warn");
        factors.push({ label: "血氧偏低", evidence: `SpO₂ ${Math.round(spo2)}% <92%`, direction: "adverse" });
      } else if (spo2 !== null && spo2 < 94) {
        level = maxLevel(level, "watch");
        factors.push({ label: "血氧临界", evidence: `SpO₂ ${Math.round(spo2)}% <94%`, direction: "adverse" });
      }
      if (rr !== null && rr >= 30) {
        level = maxLevel(level, "warn");
        factors.push({ label: "呼吸急促", evidence: `呼吸 ${Math.round(rr)} /min ≥30`, direction: "adverse" });
      } else if (rr !== null && rr >= 24) {
        level = maxLevel(level, "watch");
        factors.push({ label: "呼吸增快", evidence: `呼吸 ${Math.round(rr)} /min ≥24`, direction: "adverse" });
      }
      if (respScore !== null && respScore >= 3) {
        level = maxLevel(level, "warn");
        factors.push({ label: "SOFA 呼吸项", evidence: `SOFA 呼吸子分 ${respScore}/4`, direction: "adverse" });
      }
      if (input.ventilated) {
        factors.push({ label: "呼吸支持", evidence: "有创机械通气中", direction: "neutral" });
      }
      if (!factors.length) {
        factors.push({ label: "氧合与通气", evidence: "SpO₂/呼吸/氧合指数未达规则阈值", direction: "protective" });
      }
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [fmt(input, "spo2"), fmt(input, "rr"), fmt(input, "pfRatio"), fmt(input, "fio2"),
        input.ventilated === null ? "呼吸支持 未知" : input.ventilated ? "有创机械通气中" : "未记录有创通气"],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- AKI ----
  {
    const def = RISK_TASKS[3];
    const c = completeness(def.requiredInputs, [
      creatinine !== null, urine !== null, input.urineCoverageHours >= 12,
    ]);
    const factors: RiskFactor[] = [...signalFactors(input, ["尿量"])];
    const renalScore = input.organScores.renal ?? null;
    let level: RiskTaskLevel = "stable";
    if (creatinine === null && urine === null) level = "insufficient";
    else {
      if (creatinine !== null && creatinine >= 3.5) {
        level = "high";
        factors.push({ label: "肌酐显著升高", evidence: `肌酐 ${creatinine.toFixed(2)} mg/dL ≥3.5`, direction: "adverse" });
      } else if (creatinine !== null && creatinine >= 2) {
        level = maxLevel(level, "warn");
        factors.push({ label: "肌酐升高", evidence: `肌酐 ${creatinine.toFixed(2)} mg/dL ≥2.0`, direction: "adverse" });
      } else if (creatinine !== null && creatinine >= 1.2) {
        level = maxLevel(level, "watch");
        factors.push({ label: "肌酐偏高", evidence: `肌酐 ${creatinine.toFixed(2)} mg/dL ≥1.2`, direction: "adverse" });
      }
      if (urine !== null && urine < 20) {
        level = maxLevel(level, "warn");
        factors.push({ label: "明显少尿", evidence: `尿量 ${Math.round(urine)} mL/h <20`, direction: "adverse" });
      } else if (urine !== null && urine < 30) {
        level = maxLevel(level, "watch");
        factors.push({ label: "少尿", evidence: `尿量 ${Math.round(urine)} mL/h <30`, direction: "adverse" });
      }
      if (renalScore !== null && renalScore >= 3) {
        level = maxLevel(level, "warn");
        factors.push({ label: "SOFA 肾项", evidence: `SOFA 肾子分 ${renalScore}/4`, direction: "adverse" });
      }
      if (input.urineCoverageHours < 24) {
        factors.push({
          label: "尿量覆盖", direction: "missing",
          evidence: `24h 尿量覆盖 ${input.urineCoverageHours}/24 小时，合计不外推，AKI 分期不完整`,
        });
      }
      if (!factors.some((f) => f.direction === "adverse")) {
        factors.push({ label: "肾功能指标", evidence: "肌酐/尿量未达规则阈值（无基线肌酐，不作 KDIGO 分期）", direction: "protective" });
      }
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [fmt(input, "creatinine"), fmt(input, "urine"),
        input.urine24h === null ? "24h 尿量 缺失"
          : `24h 尿量 ${Math.round(input.urine24h)} mL（覆盖 ${input.urineCoverageHours}/24h）`],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- 循环衰竭 ----
  {
    const def = RISK_TASKS[4];
    const c = completeness(def.requiredInputs, [
      map !== null, hr !== null, lactate !== null, input.onVasopressor !== null,
    ]);
    const factors: RiskFactor[] = [...signalFactors(input, ["休克指数", "MAP", "乳酸"])];
    const cardioScore = input.organScores.cardiovascular ?? null;
    let level: RiskTaskLevel = "stable";
    if (map === null && hr === null) level = "insufficient";
    else {
      if (cardioScore !== null && cardioScore >= 4) {
        level = "high";
        factors.push({ label: "SOFA 心血管项", evidence: "SOFA 心血管子分 4/4（大剂量血管活性药）", direction: "adverse" });
      } else if (cardioScore !== null && cardioScore >= 3) {
        level = maxLevel(level, "warn");
        factors.push({ label: "SOFA 心血管项", evidence: `SOFA 心血管子分 ${cardioScore}/4`, direction: "adverse" });
      } else if (cardioScore !== null && cardioScore >= 1) {
        level = maxLevel(level, "watch");
        factors.push({ label: "SOFA 心血管项", evidence: `SOFA 心血管子分 ${cardioScore}/4`, direction: "adverse" });
      }
      if (hr !== null && hr >= 130) {
        level = maxLevel(level, "warn");
        factors.push({ label: "心动过速", evidence: `心率 ${Math.round(hr)} bpm ≥130`, direction: "adverse" });
      } else if (hr !== null && hr >= 110) {
        level = maxLevel(level, "watch");
        factors.push({ label: "心率增快", evidence: `心率 ${Math.round(hr)} bpm ≥110`, direction: "adverse" });
      }
      if (map !== null && map < 65) {
        level = maxLevel(level, "warn");
        factors.push({ label: "MAP 偏低", evidence: `MAP ${Math.round(map)} mmHg <65`, direction: "adverse" });
      }
      if (!factors.some((f) => f.direction === "adverse")) {
        factors.push({ label: "循环指标", evidence: "MAP/心率/乳酸未达规则阈值", direction: "protective" });
      }
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [fmt(input, "map"), fmt(input, "hr"), fmt(input, "sbp"), fmt(input, "lactate")],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- 器官恶化 ----
  {
    const def = RISK_TASKS[5];
    const knownOrgans = Object.values(input.organScores).filter((s) => s !== null).length;
    const c = completeness(def.requiredInputs, [
      true, knownOrgans >= 4, input.sofaComplete,
    ]);
    const factors: RiskFactor[] = [...signalFactors(input, ["SOFA"])];
    const abnormalOrgans = Object.entries(input.organScores)
      .filter(([, s]) => s !== null && s >= 2)
      .map(([organ, s]) => `${organ} ${s}/4`);
    let level: RiskTaskLevel;
    if (knownOrgans === 0) level = "insufficient";
    else if (input.sofaTotal >= 10) level = "high";
    else if (input.sofaTotal >= 6) level = "warn";
    else if (input.sofaTotal >= 3 || abnormalOrgans.length >= 2) level = "watch";
    else if (!input.sofaComplete) level = "insufficient";
    else level = "stable";
    if (abnormalOrgans.length) {
      factors.push({
        label: "器官子分 ≥2", direction: "adverse",
        evidence: `异常器官：${abnormalOrgans.join("、")}`,
      });
    }
    if (!input.sofaComplete) {
      factors.push({
        label: "SOFA 完整性", direction: "missing",
        evidence: `SOFA 不完整（${input.sofaMissingOrgans.join("、") || "部分器官缺失"}），总分为下限`,
      });
    }
    if (!factors.length) {
      factors.push({ label: "器官功能", evidence: "各器官子分未达规则阈值且评分完整", direction: "protective" });
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [
        `SOFA ${input.sofaComplete ? input.sofaTotal : `≥${input.sofaTotal}（不完整）`}`,
        `已知器官子分 ${knownOrgans}/6`,
        ...Object.entries(input.organScores).map(
          ([organ, s]) => `${organ} ${s === null ? "缺失" : `${s}/4`}`,
        ),
      ],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  // ---- 整体恶化 ----
  {
    const def = RISK_TASKS[6];
    const c = completeness(def.requiredInputs, [
      true, input.qsofaComplete, true, input.sofaComplete,
    ]);
    const factors: RiskFactor[] = [
      ...input.overallRiskReasons.map((r) => ({
        label: "综合风险依据", evidence: r, direction: "adverse" as const,
      })),
      ...input.earlyWarningSignals.map((s) => ({
        label: s.label, evidence: s.evidence, direction: "adverse" as const,
      })),
    ];
    let level: RiskTaskLevel = maxLevel(input.overallRisk, input.earlyWarningLevel);
    if (input.riskUncertain && level === "stable") level = "insufficient";
    if (!factors.length) {
      factors.push({ label: "综合趋势", evidence: "综合风险与趋势信号均未达规则阈值", direction: "protective" });
    }
    results.push({
      code: def.code, label: def.label, level,
      modelWindow: def.modelWindow, trendWindow: def.trendWindow,
      factors,
      relatedData: [
        `综合风险 ${RISK_TASK_LEVEL_LABEL[input.overallRisk]}${input.riskUncertain ? "（数据不完整，为下限）" : ""}`,
        `qSOFA ${input.qsofaTotal}${input.qsofaComplete ? "" : "（不完整）"}`,
        `趋势信号 ${input.earlyWarningSignals.length} 条`,
      ],
      completeness: c, ...applicabilityOf(c, level),
    });
  }

  return results;
}

/** 从总览/详情快照装配 RiskInput（tags 含「升压/通气」时视为使用中） */
export function riskInputFromSnapshot(args: {
  snapshot: {
    latest: Partial<Record<MetricCode, number | null>>;
    sofa: { total: number; complete: boolean; missingOrgans: string[];
      subScores: { organ: string; score: number | null }[] };
    qsofa: { total: number; complete: boolean };
    sepsis: { triggered: boolean; level: RiskLevel; reasons: string[]; missing: string[] };
    infectionPaired: boolean;
    suspectedInfectionHour: number | null;
    earlyWarning: { level: RiskLevel;
      signals: { label: string; level: RiskLevel; evidence: string }[] };
    risk: RiskLevel;
    riskDetail: { reasons: string[]; uncertain: boolean };
    urine24h: number | null;
    urineCoverageHours: number;
  };
  /** 干预记录（详情页）；null = 未知，不按未用处理 */
  interventions: { type: string; startHour: number; endHour: number | null }[] | null;
  snapshotHour: number;
  /** 总览标签（无干预明细时的升压/通气线索）；缺省不用 */
  tags?: { label: string }[];
  /** 标签缺失是否可断定未用（演示 true；真实模式用药可能未映射，须 false） */
  tagsDefinitive?: boolean;
}): RiskInput {
  const s = args.snapshot;
  const active = (types: string[]): boolean | null => {
    if (args.interventions) {
      return args.interventions.some((i) => types.includes(i.type)
        && i.startHour <= args.snapshotHour
        && (i.endHour === null || args.snapshotHour <= i.endHour));
    }
    if (args.tags) {
      const labels = args.tags.map((t) => t.label);
      const hit = types.includes("ventilation")
        ? labels.includes("通气") : labels.includes("升压");
      return hit ? true : args.tagsDefinitive ? false : null;
    }
    return null;
  };
  return {
    latest: s.latest,
    sofaTotal: s.sofa.total,
    sofaComplete: s.sofa.complete,
    sofaMissingOrgans: s.sofa.missingOrgans,
    organScores: Object.fromEntries(s.sofa.subScores.map((x) => [x.organ, x.score])),
    qsofaTotal: s.qsofa.total,
    qsofaComplete: s.qsofa.complete,
    sepsisTriggered: s.sepsis.triggered,
    sepsisLevel: s.sepsis.level,
    sepsisReasons: s.sepsis.reasons,
    sepsisMissing: s.sepsis.missing,
    infectionPaired: s.infectionPaired,
    hasInfectionEpisode: s.suspectedInfectionHour !== null,
    earlyWarningLevel: s.earlyWarning.level,
    earlyWarningSignals: s.earlyWarning.signals,
    overallRisk: s.risk,
    overallRiskReasons: s.riskDetail.reasons,
    riskUncertain: s.riskDetail.uncertain,
    urine24h: s.urine24h,
    urineCoverageHours: s.urineCoverageHours,
    onVasopressor: active(["norepinephrine", "epinephrine", "dopamine", "dobutamine"]),
    ventilated: active(["ventilation"]),
  };
}

/**
 * 风险模型 Provider 统一状态：规则与 ML 分开，未运行不标已启用。
 * - disabled：ML 模型未启用/后端未返回状态，暂无有效预测；
 * - not_evaluable：模型或规则已就绪但当前患者数据不足，不可评估（≠稳定）；
 * - ready：可用（规则恒为趋势规则信号，非 ML 预测）；
 * - failed：模型状态查询/调用失败，明确暴露，不伪装未启用。
 */
export type ModelProviderState =
  | "disabled" | "not_evaluable" | "ready" | "failed";

export interface ModelProviderStatus {
  kind: "rule" | "ml";
  state: ModelProviderState;
  /** 仅 state=ready 为 true；未运行/不可评估/失败恒 false */
  available: boolean;
  label: string;
  detail: string | null;
  version: string | null;
}

/** 趋势规则 Provider 状态：数据不足时 not_evaluable，不显示稳定 */
export function ruleProviderStatus(evaluable = true): ModelProviderStatus {
  return evaluable
    ? {
      kind: "rule", state: "ready", available: true,
      label: "趋势规则评估可用（非机器学习模型）", detail: null, version: null,
    }
    : {
      kind: "rule", state: "not_evaluable", available: false,
      label: "数据不足，规则不可评估", detail: "关键输入缺失，不显示稳定",
      version: null,
    };
}

/** 七任务是否至少一项可评估（非 insufficient） */
export function riskTasksEvaluable(tasks: RiskTaskResult[]): boolean {
  return tasks.some((t) => t.level !== "insufficient");
}

/**
 * ML 模型 Provider 状态映射（对齐后端 models/status 的 ModelStatus）：
 * 查询失败 → failed；未返回/available=false → disabled；
 * available=true 但当前患者不可评估 → not_evaluable；其余 ready。
 */
export function mlModelProviderStatus(input: {
  modelStatus?: ModelStatus | null;
  error?: unknown;
  evaluable?: boolean;
}): ModelProviderStatus {
  if (input.error !== undefined && input.error !== null) {
    return {
      kind: "ml", state: "failed", available: false,
      label: "模型状态查询失败",
      detail: input.error instanceof Error ? input.error.message : "未知错误",
      version: input.modelStatus?.version ?? null,
    };
  }
  const status = input.modelStatus;
  if (!status || !status.available) {
    return {
      kind: "ml", state: "disabled", available: false,
      label: "模型未启用，暂无有效预测",
      detail: status?.detail ?? (status ? status.label : "后端未返回模型状态"),
      version: status?.version ?? null,
    };
  }
  if (input.evaluable === false) {
    return {
      kind: "ml", state: "not_evaluable", available: false,
      label: "模型已启用但当前患者数据不足，不可评估",
      detail: status.detail, version: status.version,
    };
  }
  return {
    kind: "ml", state: "ready", available: true,
    label: status.label || "模型可用",
    detail: status.detail, version: status.version,
  };
}
