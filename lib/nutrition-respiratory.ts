/**
 * 营养支持 / 呼吸治疗规则层（自 icu-alert-system 两模块迁移重做）。
 *
 * 迁移取舍（见 docs/NUTRITION_RESPIRATORY_MIGRATION.md）：
 * - 保留：分期动态热量/蛋白目标、48h 启动时效、不耐受信号+中断、
 *   再喂养电解质核查、SBT 初筛门槛、VAP 预防清单形态、缺失即未知。
 * - 不迁移：自创营养分/安全分/SBT 分、配方密度文本估算、假闭环任务、
 *   人机不同步/膈肌/恶化预测（数据源未接通）。
 * - 数据：dashboard 现有数据层无营养结构化字段、呼吸机参数真实接口
 *   未接入；DEMO 确定性派生并标识，真实模式缺失明示不编造。
 */

export type CheckLevel = "ok" | "warn" | "danger" | "unknown";
export interface RuleCheck { label: string; level: CheckLevel; detail: string }

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
};

/** 分期目标（kcal/kg/d、蛋白 g/kg/d）：早期低热卡渐进，源扫描器口径。 */
export function nutritionTargets(icuDays: number | null) {
  if (icuDays === null) return null;
  if (icuDays <= 3) return { kcal: [10, 20] as const, protein: [0.8, 1.2] as const, phase: "早期（入科≤3天，低热卡渐进）" };
  if (icuDays <= 7) return { kcal: [17.5, 20] as const, protein: [1.0, 1.3] as const, phase: "过渡期（入科4–7天）" };
  return { kcal: [25, 30] as const, protein: [1.3, 2.0] as const, phase: "恢复期（入科>7天）" };
}

export interface NutritionInput {
  icuHours: number | null;
  route: "肠内" | "肠外" | "混合" | "未开始" | null;
  startHour: number | null;
  weightKg: number | null;
  deliveredKcal24: number | null;
  deliveredProtein24: number | null;
  intolerance: string[] | null;
  feedingInterrupted: boolean | null;
  phosphate: number | null;
  potassium: number | null;
  magnesium: number | null;
  glucose: number | null;
}

export function nutritionChecks(n: NutritionInput): RuleCheck[] {
  const checks: RuleCheck[] = [];
  const days = n.icuHours === null ? null : Math.max(1, Math.ceil(n.icuHours / 24));
  // 启动时效：入科≥48h 未开始 = 延迟；未满 48h 提示窗口
  if (n.route === null) {
    checks.push({ label: "营养启动", level: "unknown", detail: "喂养途径未接入，无法判定启动时效" });
  } else if (n.route === "未开始") {
    checks.push(n.icuHours !== null && n.icuHours >= 48
      ? { label: "营养启动", level: "danger", detail: `入科已 ${Math.round(n.icuHours)} 小时仍未开始营养支持（目标 24–48 小时内启动肠内营养）` }
      : { label: "营养启动", level: "warn", detail: "尚未开始，目标入科 24–48 小时内启动肠内营养" });
  } else {
    checks.push({ label: "营养启动", level: "ok", detail: `${n.route}营养已启动${n.startHour !== null ? `（入科后约 ${Math.round(n.startHour)} 小时）` : ""}` });
  }
  // 达标：目标区间中值作分母；体重/给予量缺失 = 未知不估算
  const t = nutritionTargets(days);
  const attain = (label: string, delivered: number | null, perKg: readonly [number, number] | undefined, unit: string) => {
    if (!t || !perKg || n.weightKg === null || delivered === null) {
      checks.push({ label, level: "unknown", detail: "体重或实际给予量缺失，达标率未知（不估算）" });
      return;
    }
    const target = ((perKg[0] + perKg[1]) / 2) * n.weightKg;
    const rate = Math.round((delivered / target) * 100);
    checks.push({
      label, level: rate >= 80 ? "ok" : rate >= 60 ? "warn" : "danger",
      detail: `近24h给予 ${Math.round(delivered)} ${unit}，${t.phase}目标约 ${Math.round(target)} ${unit}，达标 ${rate}%`,
    });
  };
  attain("热量达标", n.deliveredKcal24, t?.kcal, "kcal");
  attain("蛋白达标", n.deliveredProtein24, t?.protein, "g");
  // 不耐受：信号 + 中断关联才升级（源扫描器口径）
  if (n.intolerance === null) {
    checks.push({ label: "喂养耐受", level: "unknown", detail: "胃肠耐受记录未接入" });
  } else if (n.intolerance.length === 0) {
    checks.push({ label: "喂养耐受", level: "ok", detail: "近72h无不耐受信号记录" });
  } else {
    checks.push({
      label: "喂养耐受", level: n.feedingInterrupted ? "danger" : "warn",
      detail: `不耐受信号：${n.intolerance.join("、")}${n.feedingInterrupted ? "，且喂养已中断，需复核途径与速率" : "，喂养未中断，继续观察"}`,
    });
  }
  // 再喂养：电解质缺失 = 未知，不判平稳
  const lows: string[] = [];
  if (n.phosphate !== null && n.phosphate < 0.8) lows.push(`磷 ${n.phosphate} mmol/L`);
  if (n.potassium !== null && n.potassium < 3.5) lows.push(`钾 ${n.potassium} mmol/L`);
  if (n.magnesium !== null && n.magnesium < 0.7) lows.push(`镁 ${n.magnesium} mmol/L`);
  const missingLy = [n.phosphate, n.potassium, n.magnesium].filter((v) => v === null).length;
  checks.push(lows.length
    ? { label: "再喂养风险", level: "danger", detail: `电解质偏低：${lows.join("、")}，核查补充与喂养递增速率` }
    : missingLy > 0
      ? { label: "再喂养风险", level: "unknown", detail: "磷/钾/镁不全，无法判定再喂养风险（不默认平稳）" }
      : { label: "再喂养风险", level: "ok", detail: "磷/钾/镁均在低限以上" });
  if (n.glucose !== null) {
    checks.push(n.glucose > 10
      ? { label: "血糖", level: "warn", detail: `血糖 ${n.glucose} mmol/L 偏高，复核营养配方与血糖管理` }
      : { label: "血糖", level: "ok", detail: `血糖 ${n.glucose} mmol/L` });
  }
  return checks;
}

/** DEMO 确定性派生（登记 mock-registry，界面标演示）。 */
export function demoNutrition(patientId: string, icuHours: number | null): NutritionInput {
  const r = hash(patientId);
  const weightKg = Math.round(52 + r * 36);
  const started = hash(patientId + "s") > 0.18;
  const days = icuHours === null ? 3 : Math.max(1, Math.ceil(icuHours / 24));
  const t = nutritionTargets(days)!;
  const frac = 0.45 + hash(patientId + "k") * 0.6;
  const intolerance = hash(patientId + "i") > 0.72 ? ["胃残余偏多", "腹胀"] : [];
  return {
    icuHours,
    route: !started ? "未开始" : r > 0.85 ? "混合" : "肠内",
    startHour: started ? Math.round(12 + r * 40) : null,
    weightKg,
    deliveredKcal24: started ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * weightKg * frac) : 0,
    deliveredProtein24: started ? Math.round(((t.protein[0] + t.protein[1]) / 2) * weightKg * (frac - 0.08)) : 0,
    intolerance,
    feedingInterrupted: intolerance.length > 0 && hash(patientId + "f") > 0.5,
    phosphate: hash(patientId + "p") > 0.8 ? 0.62 : 0.95,
    potassium: 3.9, magnesium: 0.82,
    glucose: Math.round((6.5 + hash(patientId + "g") * 6) * 10) / 10,
  };
}

export const REAL_NUTRITION_MISSING: NutritionInput = {
  icuHours: null, route: null, startHour: null, weightKg: null,
  deliveredKcal24: null, deliveredProtein24: null, intolerance: null,
  feedingInterrupted: null, phosphate: null, potassium: null,
  magnesium: null, glucose: null,
};

export interface RespiratoryInput {
  ventilated: boolean | null;
  ventHours: number | null;
  fio2: number | null; // %
  peep: number | null;
  pfRatio: number | null;
  rr: number | null;
  spo2: number | null;
  map: number | null;
  rass: number | null;
  onVasopressor: boolean | null;
}

export type SbtStatus = "可进入初筛" | "暂不适合" | "待核实" | "未通气" | "未知";

export function sbtScreen(r: RespiratoryInput): { status: SbtStatus; checks: RuleCheck[] } {
  if (r.ventilated === null) return { status: "未知", checks: [{ label: "通气状态", level: "unknown", detail: "通气记录未接入" }] };
  if (!r.ventilated) return { status: "未通气", checks: [{ label: "通气状态", level: "ok", detail: "未记录有创机械通气" }] };
  const checks: RuleCheck[] = [];
  let fail = false, unverified = false;
  const gate = (label: string, value: number | null, ok: boolean, detail: string, missingFails: boolean) => {
    if (value === null) {
      if (missingFails) fail = true; else unverified = true;
      checks.push({ label, level: "unknown", detail: `${label}缺失，${missingFails ? "不进入初筛" : "待核实"}` });
    } else {
      if (!ok) fail = true;
      checks.push({ label, level: ok ? "ok" : "warn", detail });
    }
  };
  gate("FiO₂", r.fio2, (r.fio2 ?? 999) <= 50, `FiO₂ ${r.fio2}%（初筛门槛 ≤50%）`, true);
  gate("PEEP", r.peep, (r.peep ?? 999) <= 8, `PEEP ${r.peep} cmH₂O（门槛 ≤8）`, true);
  gate("氧合指数", r.pfRatio, (r.pfRatio ?? 0) >= 150, `氧合指数 ${r.pfRatio} mmHg（门槛 ≥150）`, false);
  gate("RASS", r.rass, r.rass !== null && r.rass >= -2 && r.rass <= 1, `RASS ${r.rass}（门槛 −2~+1）`, false);
  if (r.onVasopressor === null) {
    unverified = true;
    checks.push({ label: "循环", level: "unknown", detail: "血管活性药使用未核实" });
  } else {
    if (r.onVasopressor) fail = true;
    checks.push({ label: "循环", level: r.onVasopressor ? "warn" : "ok", detail: r.onVasopressor ? "血管活性药使用中" : "未使用血管活性药" });
  }
  return { status: fail ? "暂不适合" : unverified ? "待核实" : "可进入初筛", checks };
}

export const VAP_ITEMS = ["床头抬高30–45°", "口腔护理", "气囊压监测", "每日镇静中断评估", "声门下吸引"] as const;

/** VAP 核查：无结构化记录一律待核实，不以关键词冒充完成。 */
export function vapChecks(ventilated: boolean | null, recorded: Partial<Record<string, boolean>> | null): RuleCheck[] {
  if (!ventilated) return [{ label: "VAP预防", level: "unknown", detail: ventilated === null ? "通气状态未知" : "未通气，不适用" }];
  return VAP_ITEMS.map((item) => {
    const v = recorded?.[item];
    return v === true
      ? { label: item, level: "ok" as const, detail: "近24h已记录" }
      : v === false
        ? { label: item, level: "warn" as const, detail: "近24h未记录，需补做或补记" }
        : { label: item, level: "unknown" as const, detail: "结构化记录未接入，待床旁核实" };
  });
}

export function demoVapRecorded(patientId: string): Partial<Record<string, boolean>> {
  const out: Partial<Record<string, boolean>> = {};
  VAP_ITEMS.forEach((item, i) => { out[item] = hash(patientId + "vap" + i) > 0.35; });
  return out;
}

/* ---------- 深入临床扩充（2026-12-28） ----------
 * 营养：NRS2002 要素、达标趋势、途径/速率/中断、耐受记录、再喂养监测。
 * 呼吸：通气参数趋势、SBT 全项、拔管后风险、气道管理。
 * DEMO 确定性派生并标识；真实模式无结构化接口一律未知，不编造。 */

export interface NrsInput {
  age: number | null;
  bmi: number | null;
  weightLossPct3m: number | null; // 近3月体重下降 %
  intakePctNormal: number | null; // 近1周摄入占正常需求 %
  diseaseSeverity: number | null; // 0–3，临床评定
}
export interface NrsResult {
  score: number | null; // 要素不全为 null，不给假分
  risk: "有营养风险" | "无营养风险" | "待核实";
  elements: RuleCheck[];
}
export function nrs2002(n: NrsInput): NrsResult {
  const elements: RuleCheck[] = [];
  let impairment: number | null = null;
  if (n.bmi === null && n.weightLossPct3m === null && n.intakePctNormal === null) {
    elements.push({ label: "营养受损", level: "unknown", detail: "BMI/体重下降/摄入量均未接入，无法评分" });
  } else {
    impairment = 0;
    const reasons: string[] = [];
    if (n.bmi !== null) {
      if (n.bmi < 18.5) { impairment = Math.max(impairment, 3); reasons.push(`BMI ${n.bmi} <18.5`); }
      else reasons.push(`BMI ${n.bmi}`);
    }
    if (n.weightLossPct3m !== null) {
      const s = n.weightLossPct3m > 15 ? 3 : n.weightLossPct3m > 10 ? 2 : n.weightLossPct3m > 5 ? 1 : 0;
      impairment = Math.max(impairment, s);
      reasons.push(`近3月体重下降 ${n.weightLossPct3m}%`);
    }
    if (n.intakePctNormal !== null) {
      const s = n.intakePctNormal <= 25 ? 3 : n.intakePctNormal <= 50 ? 2 : n.intakePctNormal <= 75 ? 1 : 0;
      impairment = Math.max(impairment, s);
      reasons.push(`近1周摄入约正常需求 ${n.intakePctNormal}%`);
    }
    elements.push({ label: "营养受损", level: impairment >= 2 ? "warn" : "ok", detail: `${reasons.join("；")}，受损评分 ${impairment} 分` });
  }
  if (n.diseaseSeverity === null) {
    elements.push({ label: "疾病严重程度", level: "unknown", detail: "疾病严重程度评分未接入（ICU 重症通常 2–3 分，须临床评定）" });
  } else {
    elements.push({ label: "疾病严重程度", level: n.diseaseSeverity >= 2 ? "warn" : "ok", detail: `严重程度 ${n.diseaseSeverity} 分` });
  }
  const agePoint = n.age === null ? null : n.age >= 70 ? 1 : 0;
  elements.push(n.age === null
    ? { label: "年龄", level: "unknown", detail: "年龄缺失" }
    : { label: "年龄", level: "ok", detail: `${n.age} 岁${agePoint ? "（≥70 岁 +1 分）" : ""}` });
  if (impairment === null || n.diseaseSeverity === null || agePoint === null) {
    return { score: null, risk: "待核实", elements };
  }
  const score = impairment + n.diseaseSeverity + agePoint;
  return { score, risk: score >= 3 ? "有营养风险" : "无营养风险", elements };
}

export interface NutritionDay {
  day: number; kcalTarget: number | null; kcalDelivered: number | null;
  proteinTarget: number | null; proteinDelivered: number | null;
}
export interface ToleranceRecord {
  hourAgo: number; gastricResidualMl: number | null;
  bloating: boolean | null; diarrheaStools: number | null; vomiting: boolean | null;
}
export interface NutritionDetail {
  base: NutritionInput;
  nrs: NrsInput;
  heightCm: number | null;
  enteralRateMlH: number | null;
  formula: string | null;
  parenteralPct: number | null; // 热量中肠外占比 %
  interruptions: { reason: string; hours: number }[] | null;
  tolerance: ToleranceRecord[] | null;
  days: NutritionDay[];
}

export function demoNutritionDetail(patientId: string, icuHours: number | null, age: number | null): NutritionDetail {
  const base = demoNutrition(patientId, icuHours);
  const r = hash(patientId + "nrs");
  const heightCm = Math.round(158 + hash(patientId + "h") * 24);
  const bmi = base.weightKg ? Math.round((base.weightKg / ((heightCm / 100) ** 2)) * 10) / 10 : null;
  const started = base.route !== "未开始" && base.route !== null;
  const days: NutritionDay[] = [];
  const totalDays = Math.min(7, Math.max(1, Math.ceil((icuHours ?? 72) / 24)));
  for (let d = 1; d <= totalDays; d++) {
    const t = nutritionTargets(d)!;
    const ramp = started ? Math.min(1, 0.35 + d * 0.13 + hash(patientId + "d" + d) * 0.15) : 0;
    days.push({
      day: d,
      kcalTarget: base.weightKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * base.weightKg) : null,
      kcalDelivered: base.weightKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * base.weightKg * ramp) : null,
      proteinTarget: base.weightKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * base.weightKg) : null,
      proteinDelivered: base.weightKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * base.weightKg * Math.max(0, ramp - 0.07)) : null,
    });
  }
  const intolerant = (base.intolerance?.length ?? 0) > 0;
  return {
    base,
    nrs: {
      age, bmi,
      weightLossPct3m: Math.round(r * 14),
      intakePctNormal: Math.round(20 + hash(patientId + "in") * 55),
      diseaseSeverity: hash(patientId + "sev") > 0.45 ? 3 : 2,
    },
    heightCm,
    enteralRateMlH: started ? Math.round(25 + hash(patientId + "rate") * 45) : 0,
    formula: !started ? null : hash(patientId + "fm") > 0.5 ? "整蛋白型肠内营养混悬液" : "短肽型肠内营养混悬液",
    parenteralPct: base.route === "混合" ? Math.round(25 + r * 30) : base.route === "肠外" ? 100 : 0,
    interruptions: !started ? [] : intolerant
      ? [{ reason: "胃残余偏多暂停", hours: 4 }, { reason: "外出检查暂停", hours: 2 }]
      : [{ reason: "外出检查暂停", hours: 2 }],
    tolerance: [4, 12, 24, 48].map((hourAgo, i) => ({
      hourAgo,
      gastricResidualMl: Math.round((intolerant ? 260 : 90) + hash(patientId + "gr" + i) * 160),
      bloating: intolerant && i < 2,
      diarrheaStools: intolerant ? Math.round(hash(patientId + "di" + i) * 4) : Math.round(hash(patientId + "di" + i) * 2),
      vomiting: false,
    })),
    days,
  };
}

export const REAL_NUTRITION_DETAIL: NutritionDetail = {
  base: REAL_NUTRITION_MISSING,
  nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
  heightCm: null, enteralRateMlH: null, formula: null, parenteralPct: null,
  interruptions: null, tolerance: null, days: [],
};

/** 再喂养监测：磷较基线下降 >30% 或低于低限提示（规则核查）。 */
export function refeedingCheck(phosphateSeries: { hour: number; value: number }[]): RuleCheck {
  if (phosphateSeries.length < 2) {
    return { label: "磷趋势", level: "unknown", detail: "血磷序列不足，无法判定下降幅度（不默认平稳）" };
  }
  const peak = Math.max(...phosphateSeries.map((p) => p.value));
  const last = phosphateSeries[phosphateSeries.length - 1].value;
  const drop = peak > 0 ? Math.round(((peak - last) / peak) * 100) : 0;
  // ASPEN 共识分级：下降 10–20% 轻、20–30% 中、>30% 重；ESPEN：磷 <0.65
  const grade = drop > 30 ? "重度下降" : drop >= 20 ? "中度下降" : drop >= 10 ? "轻度下降" : null;
  if (last < 0.65 || drop > 30) {
    return { label: "磷趋势", level: "danger", detail: `血磷 ${last} mmol/L，较峰值下降 ${drop}%（${grade ?? "低于 ESPEN 0.65 界值"}），核查再喂养综合征与补充` };
  }
  if (grade) {
    return { label: "磷趋势", level: "warn", detail: `血磷 ${last} mmol/L，较峰值下降 ${drop}%（${grade}），复查电解质与递增速率` };
  }
  return { label: "磷趋势", level: "ok", detail: `血磷 ${last} mmol/L，较峰值下降 ${drop}%` };
}

export interface VentPoint {
  hour: number; fio2: number | null; peep: number | null;
  vtMl: number | null; pplat: number | null; driving: number | null;
  pfRatio: number | null;
}
/** DEMO 通气参数序列：由氧合序列确定性派生；真实模式不调用（参数未接入）。 */
export function demoVentSeries(
  patientId: string,
  series: { hour: number; fio2: number | null; pfRatio: number | null }[],
): VentPoint[] {
  return series.map((p, i) => {
    const pf = p.pfRatio ?? 260;
    const resp = Math.max(0, Math.min(1, (350 - pf) / 260));
    const peep = Math.round(5 + resp * 8);
    const driving = Math.round(10 + resp * 7 + hash(patientId + "dp" + i) * 2);
    return {
      hour: p.hour, fio2: p.fio2, peep,
      vtMl: Math.round(430 - resp * 70),
      pplat: peep + driving, driving, pfRatio: p.pfRatio,
    };
  });
}

export interface SbtFullInput extends RespiratoryInput {
  gcs: number | null; temp: number | null; hgb: number | null;
  cough: "强" | "弱" | null; secretions: "少" | "多" | null;
}
/** SBT 全项核查：初筛门槛 + 意识/体温/血红蛋白/咳嗽/分泌物，缺失待核实不放行。 */
export function sbtFullChecks(r: SbtFullInput): RuleCheck[] {
  const checks = [...sbtScreen(r).checks];
  const add = (label: string, value: number | string | null, ok: boolean, detail: string) => {
    checks.push(value === null
      ? { label, level: "unknown", detail: `${label}未接入，待床旁核实` }
      : { label, level: ok ? "ok" : "warn", detail });
  };
  add("意识", r.gcs, (r.gcs ?? 0) >= 13, `GCS ${r.gcs}（参考 ≥13，须能配合）`);
  add("体温", r.temp, (r.temp ?? 99) < 38.5, `体温 ${r.temp}℃（参考 <38.5℃）`);
  add("血红蛋白", r.hgb, (r.hgb ?? 0) >= 70, `血红蛋白 ${r.hgb} g/L（参考 ≥70）`);
  add("咳嗽反射", r.cough, r.cough === "强", `咳嗽反射${r.cough}`);
  add("气道分泌物", r.secretions, r.secretions === "少", `分泌物${r.secretions}`);
  add("平均动脉压", r.map, (r.map ?? 0) >= 65, `MAP ${r.map} mmHg（参考 ≥65）`);
  return checks;
}

export interface ExtubationInput {
  age: number | null; ventHours: number | null;
  cough: "强" | "弱" | null; secretions: "少" | "多" | null;
  fluidBalance24: number | null; pfRatio: number | null;
}
/** 拔管后失败风险因素核查（因素清单，非预测模型）。 */
export function extubationRiskChecks(r: ExtubationInput): RuleCheck[] {
  const item = (label: string, present: boolean | null, detail: string): RuleCheck => ({
    label, level: present === null ? "unknown" : present ? "warn" : "ok",
    detail: present === null ? `${label}未接入，待核实` : detail,
  });
  return [
    item("高龄", r.age === null ? null : r.age > 65, `年龄 ${r.age} 岁${(r.age ?? 0) > 65 ? "（>65，拔管失败风险因素）" : ""}`),
    item("通气时长", r.ventHours === null ? null : r.ventHours > 168,
      `已通气 ${r.ventHours === null ? "未知" : Math.round(r.ventHours) + " 小时"}${(r.ventHours ?? 0) > 168 ? "（>7 天，风险因素）" : ""}`),
    item("咳嗽力量", r.cough === null ? null : r.cough === "弱", `咳嗽反射${r.cough ?? "未知"}`),
    item("分泌物量", r.secretions === null ? null : r.secretions === "多", `分泌物${r.secretions ?? "未知"}`),
    item("液体正平衡", r.fluidBalance24 === null ? null : r.fluidBalance24 > 1000,
      `近24h液体平衡 ${r.fluidBalance24 === null ? "未知" : Math.round(r.fluidBalance24) + " mL"}${(r.fluidBalance24 ?? 0) > 1000 ? "（正平衡明显，核查容量）" : ""}`),
    item("氧合储备", r.pfRatio === null ? null : r.pfRatio < 200,
      `氧合指数 ${r.pfRatio === null ? "未知" : Math.round(r.pfRatio)}${(r.pfRatio ?? 999) < 200 ? "（<200，储备不足）" : ""}`),
  ];
}

export interface AirwayInput {
  tube: string | null; depthCm: number | null;
  cuffPressure: number | null; humidification: string | null;
  suctionPerDay: number | null; sputum: string | null;
}
export function demoAirway(patientId: string, ventilated: boolean): AirwayInput {
  if (!ventilated) {
    return { tube: null, depthCm: null, cuffPressure: null, humidification: null, suctionPerDay: null, sputum: null };
  }
  const r = hash(patientId + "air");
  return {
    tube: r > 0.82 ? "气管切开套管" : "经口气管插管",
    depthCm: r > 0.82 ? null : Math.round((21 + r * 3) * 10) / 10,
    cuffPressure: Math.round(22 + hash(patientId + "cuff") * 12),
    humidification: hash(patientId + "hum") > 0.5 ? "加热湿化器" : "热湿交换器",
    suctionPerDay: Math.round(4 + hash(patientId + "suc") * 8),
    sputum: hash(patientId + "sp") > 0.6 ? "黄黏痰，量中" : "白黏痰，量少",
  };
}
export const REAL_AIRWAY_MISSING: AirwayInput = {
  tube: null, depthCm: null, cuffPressure: null,
  humidification: null, suctionPerDay: null, sputum: null,
};
export function airwayChecks(a: AirwayInput): RuleCheck[] {
  const item = (label: string, value: string | number | null, level: CheckLevel, detail: string): RuleCheck => ({
    label, level: value === null ? "unknown" : level,
    detail: value === null ? `${label}记录未接入，待床旁核实` : detail,
  });
  return [
    item("人工气道", a.tube, "ok", `${a.tube}${a.depthCm !== null ? `，深度 ${a.depthCm} cm` : ""}`),
    item("气囊压", a.cuffPressure,
      a.cuffPressure !== null && (a.cuffPressure < 20 || a.cuffPressure > 30) ? "warn" : "ok",
      `气囊压 ${a.cuffPressure} cmH₂O（参考 20–30）`),
    item("湿化方式", a.humidification, "ok", `${a.humidification}`),
    item("吸痰频次", a.suctionPerDay, (a.suctionPerDay ?? 0) >= 10 ? "warn" : "ok",
      `近24h吸痰约 ${a.suctionPerDay} 次${(a.suctionPerDay ?? 0) >= 10 ? "，分泌物偏多复核" : ""}`),
    item("痰液性状", a.sputum, /黄|绿|脓/.test(a.sputum ?? "") ? "warn" : "ok", `${a.sputum}`),
  ];
}

/** 机械功估算（J/min，简化公式）：观察性风险标记，无验证阈值，不作调参目标。 */
export function mechanicalPower(rr: number | null, vtMl: number | null,
  pplat: number | null, driving: number | null): number | null {
  if (rr === null || vtMl === null || pplat === null || driving === null) return null;
  return Math.round(0.098 * rr * (vtMl / 1000) * (pplat - 0.5 * driving) * 10) / 10;
}
/** 俯卧位评估核查（PROSEVA 口径）：只提示核查，不下医嘱。 */
export function proneCheck(pfRatio: number | null, fio2: number | null, peep: number | null): RuleCheck {
  if (pfRatio === null || fio2 === null) {
    return { label: "俯卧位评估", level: "unknown", detail: "氧合指数/FiO₂ 缺失，无法核查" };
  }
  if (pfRatio < 150 && fio2 >= 60 && (peep === null || peep >= 5)) {
    return { label: "俯卧位评估", level: "warn",
      detail: `氧合指数 ${Math.round(pfRatio)}、FiO₂ ${Math.round(fio2)}%，达重度 ARDS 俯卧位评估条件（PROSEVA），请医生评估禁忌与时机` };
  }
  return { label: "俯卧位评估", level: "ok", detail: "未达俯卧位评估条件（氧合指数 <150 且 FiO₂ ≥60%）" };
}
