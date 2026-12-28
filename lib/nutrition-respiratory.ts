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
  /** 计重体重（肥胖校正后）；缺失回退实际体重，见 dosingWeight */
  dosingKg?: number | null;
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
    const dosingKg = n.dosingKg ?? n.weightKg;
    if (!t || !perKg || dosingKg === null || delivered === null) {
      checks.push({ label, level: "unknown", detail: "体重或实际给予量缺失，达标率未知（不估算）" });
      return;
    }
    const target = ((perKg[0] + perKg[1]) / 2) * dosingKg;
    const rate = Math.round((delivered / target) * 100);
    checks.push({
      label, level: rate > 110 ? "warn" : rate >= 80 ? "ok" : rate >= 60 ? "warn" : "danger",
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
    checks.push(n.glucose < 3.9
      ? { label: "血糖", level: "danger", detail: `血糖 ${n.glucose} mmol/L 偏低，立即复核喂养中断与胰岛素` }
      : n.glucose > 10
        ? { label: "血糖", level: "warn", detail: `血糖 ${n.glucose} mmol/L 偏高（上限约 10），复核营养配方与血糖管理` }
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
  /** 非营养热量原始量：丙泊酚 mL/h、静脉葡萄糖 g/24h、枸橼酸 mmol/24h；未接入为 null */
  propofolMlH: number | null;
  dextroseG24: number | null;
  citrateMmol24: number | null;
  /** mNUTRIC 要素（年龄/SOFA 由页面另行传入）；未接入为 null */
  mnutric: { apache2: number | null; comorbidities: number | null; preIcuDays: number | null };
}

export function demoNutritionDetail(patientId: string, icuHours: number | null, age: number | null): NutritionDetail {
  const base = demoNutrition(patientId, icuHours);
  const r = hash(patientId + "nrs");
  const heightCm = demoHeightCm(patientId);
  const bmi = base.weightKg ? Math.round((base.weightKg / ((heightCm / 100) ** 2)) * 10) / 10 : null;
  const started = base.route !== "未开始" && base.route !== null;
  const dosingKg = dosingWeight(base.weightKg, heightCm).dosingKg ?? base.weightKg;
  const days: NutritionDay[] = [];
  const totalDays = Math.min(7, Math.max(1, Math.ceil((icuHours ?? 72) / 24)));
  for (let d = 1; d <= totalDays; d++) {
    const t = nutritionTargets(d)!;
    const ramp = started ? Math.min(1, 0.35 + d * 0.13 + hash(patientId + "d" + d) * 0.15) : 0;
    days.push({
      day: d,
      kcalTarget: dosingKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * dosingKg) : null,
      kcalDelivered: dosingKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * dosingKg * ramp) : null,
      proteinTarget: dosingKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * dosingKg) : null,
      proteinDelivered: dosingKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * dosingKg * Math.max(0, ramp - 0.07)) : null,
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
    propofolMlH: hash(patientId + "prop") > 0.55 ? Math.round(8 + hash(patientId + "pr2") * 22) : 0,
    dextroseG24: Math.round(hash(patientId + "dex") * 70),
    citrateMmol24: hash(patientId + "cit") > 0.82 ? Math.round(200 + hash(patientId + "cit2") * 340) : 0,
    mnutric: {
      apache2: Math.round(12 + hash(patientId + "ap") * 16),
      comorbidities: Math.round(hash(patientId + "co") * 3),
      preIcuDays: Math.round(hash(patientId + "pre") * 4),
    },
  };
}

export const REAL_NUTRITION_DETAIL: NutritionDetail = {
  base: REAL_NUTRITION_MISSING,
  nrs: { age: null, bmi: null, weightLossPct3m: null, intakePctNormal: null, diseaseSeverity: null },
  heightCm: null, enteralRateMlH: null, formula: null, parenteralPct: null,
  interruptions: null, tolerance: null, days: [],
  propofolMlH: null, dextroseG24: null, citrateMmol24: null,
  mnutric: { apache2: null, comorbidities: null, preIcuDays: null },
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

/* ---------- 重症营养完整管理补齐（2026-12-28 指南调研第二轮） ----------
 * 依据 ESPEN 2023、ASPEN/SCCM、中国急诊危重症肠内营养共识 2022、
 * 中国重症肠外营养共识 2024。规则只提示核查，不开处方、不调速率；
 * 结构化数据未接入项一律未知，不编造。 */

export interface DosingWeight {
  bmi: number | null;
  idealKg: number | null;
  dosingKg: number | null;
  basis: string;
}
/** Devine 理想体重：男 50、女 45.5 kg 起，身高每超过 152.4 cm 加 2.3 kg/2.54 cm。 */
export function idealBodyWeightDevine(sex: "男" | "女" | null, heightCm: number | null): number | null {
  if (sex === null || heightCm === null || heightCm <= 0) return null;
  const base = sex === "男" ? 50 : 45.5;
  return Math.round((base + 2.3 * ((heightCm - 152.4) / 2.54)) * 10) / 10;
}

/**
 * 计重体重 BMI 分档：BMI<30 按实际（干）体重；BMI≥30 按校正体重
 * = 理想体重 + 0.4×（实际−理想），避免按实际体重过度喂养。
 * 性别缺失时理想体重以 BMI 22 法估算并明示。
 */
export function dosingWeight(
  weightKg: number | null, heightCm: number | null, sex: "男" | "女" | null = null,
): DosingWeight {
  if (weightKg === null || heightCm === null || heightCm <= 0) {
    return { bmi: null, idealKg: null, dosingKg: weightKg, basis: "身高/体重不全，计重体重待核实（水肿/液体潴留时用干体重）" };
  }
  const h = heightCm / 100;
  const bmi = Math.round((weightKg / (h * h)) * 10) / 10;
  const devine = idealBodyWeightDevine(sex, heightCm);
  const idealKg = devine ?? Math.round(22 * h * h * 10) / 10;
  const idealNote = devine === null ? "（性别缺失，理想体重按 BMI 22 估算）" : "";
  if (bmi >= 30) {
    const adj = Math.round((idealKg + 0.4 * (weightKg - idealKg)) * 10) / 10;
    return { bmi, idealKg, dosingKg: adj,
      basis: `BMI ${bmi} ≥30 肥胖，计重体重=校正体重 ${adj} kg（理想 ${idealKg} kg${idealNote}），蛋白按理想体重核查` };
  }
  return { bmi, idealKg, dosingKg: weightKg,
    basis: `BMI ${bmi} ${bmi < 18.5 ? "<18.5 消瘦" : "18.5–<30"}，计重体重=实际（干）体重 ${weightKg} kg（理想 ${idealKg} kg${idealNote}）` };
}

export interface CumulativeGap {
  kcalDeficit: number | null; proteinDeficit: number | null;
  kcalPct: number | null; proteinPct: number | null; days: number;
}
/** 累计缺口：逐日目标-给予求和；早期低热卡目标已含分期，不误读。 */
export function cumulativeGap(days: NutritionDay[]): CumulativeGap {
  const valid = days.filter((d) => d.kcalTarget !== null && d.kcalDelivered !== null);
  if (!valid.length) return { kcalDeficit: null, proteinDeficit: null, kcalPct: null, proteinPct: null, days: 0 };
  const sum = (pick: (d: NutritionDay) => number | null) =>
    valid.reduce((a, d) => a + (pick(d) ?? 0), 0);
  const kcalT = sum((d) => d.kcalTarget), kcalD = sum((d) => d.kcalDelivered);
  const proT = sum((d) => d.proteinTarget), proD = sum((d) => d.proteinDelivered);
  return {
    kcalDeficit: Math.round(kcalT - kcalD), proteinDeficit: Math.round(proT - proD),
    kcalPct: kcalT ? Math.round((kcalD / kcalT) * 100) : null,
    proteinPct: proT ? Math.round((proD / proT) * 100) : null,
    days: valid.length,
  };
}

/** 非营养热量换算系数：丙泊酚 1%（10% 脂肪乳载体）1.1 kcal/mL；
 *  静脉葡萄糖（一水合物）3.4 kcal/g；枸橼酸 0.59 kcal/mmol。 */
export const NON_NUTRI_COEF = { propofolKcalMl: 1.1, dextroseKcalG: 3.4, citrateKcalMmol: 0.59 } as const;

/** 非营养热量 kcal/24h；任一来源未知返回 null 不低估。 */
export function nonNutritionalKcal(det: Pick<NutritionDetail,
  "propofolMlH" | "dextroseG24" | "citrateMmol24">): number | null {
  if (det.propofolMlH === null || det.dextroseG24 === null || det.citrateMmol24 === null) return null;
  return Math.round(det.propofolMlH * 24 * NON_NUTRI_COEF.propofolKcalMl
    + det.dextroseG24 * NON_NUTRI_COEF.dextroseKcalG
    + det.citrateMmol24 * NON_NUTRI_COEF.citrateKcalMmol);
}

export interface EnReadinessInput {
  map: number | null; lactate: number | null;
  vasopressorDose: number | null; // 去甲肾上腺素 µg/kg/min，未接入 null
  onVasopressor: boolean | null;
}
/** 肠内启动门控：休克未控制暂缓、低剂量滋养启动；胃肠禁忌无结构化记录待核实。 */
export function enReadinessChecks(r: EnReadinessInput): RuleCheck[] {
  const checks: RuleCheck[] = [];
  if (r.map === null) {
    checks.push({ label: "血流动力学", level: "unknown", detail: "平均动脉压缺失，启动门控待核实" });
  } else if (r.map < 65) {
    checks.push({ label: "血流动力学", level: "danger", detail: `平均动脉压 ${Math.round(r.map)} mmHg <65，休克未控制，未启动者暂缓、已启动者低剂量并警惕肠缺血` });
  } else {
    checks.push({ label: "血流动力学", level: "ok", detail: `平均动脉压 ${Math.round(r.map)} mmHg ≥65` });
  }
  if (r.vasopressorDose !== null) {
    checks.push(r.vasopressorDose > 0.3
      ? { label: "血管活性药", level: "warn", detail: `去甲肾上腺素约 ${r.vasopressorDose} µg/kg/min 剂量较高，肠内宜低剂量并警惕肠缺血` }
      : { label: "血管活性药", level: "ok", detail: `去甲肾上腺素约 ${r.vasopressorDose} µg/kg/min，减量中可滋养型启动` });
  } else if (r.onVasopressor === null) {
    checks.push({ label: "血管活性药", level: "unknown", detail: "血管活性药剂量未接入，待核实" });
  } else {
    checks.push({ label: "血管活性药", level: r.onVasopressor ? "warn" : "ok",
      detail: r.onVasopressor ? "血管活性药使用中（剂量未接入），低剂量启动并观察耐受" : "未使用血管活性药" });
  }
  checks.push(r.lactate === null
    ? { label: "灌注", level: "unknown", detail: "乳酸缺失，灌注待核实" }
    : r.lactate >= 4
      ? { label: "灌注", level: "warn", detail: `乳酸 ${r.lactate} mmol/L 明显升高，警惕肠道低灌注` }
      : { label: "灌注", level: "ok", detail: `乳酸 ${r.lactate} mmol/L` });
  checks.push({ label: "胃肠禁忌", level: "unknown",
    detail: "肠梗阻/肠缺血/活动性消化道出血/腹腔间隔室无结构化记录，启动前床旁核实" });
  return checks;
}

export interface PnDecisionInput {
  icuDays: number | null;
  route: NutritionInput["route"];
  attainmentPct: number | null; // 热量达标 %
  nrsScore: number | null;
  parenteralPct: number | null;
}
/** 肠外/补充性肠外时机（中国重症肠外共识 2024 / ESPEN / ASPEN）：只提示评估。 */
export function pnDecisionCheck(r: PnDecisionInput): RuleCheck {
  const label = "肠外营养时机";
  if (r.route === null || r.icuDays === null) {
    return { label, level: "unknown", detail: "途径或入科天数未接入，无法判定肠外时机" };
  }
  const highRisk = r.nrsScore !== null && r.nrsScore >= 5;
  if (r.route === "未开始") {
    if (highRisk && r.icuDays >= 3) {
      return { label, level: "warn", detail: `高营养风险（筛查 ${r.nrsScore} 分）且入科 ${r.icuDays} 天未启动，若肠内禁忌应在入科 3–7 天内评估肠外` };
    }
    if (r.icuDays >= 7) {
      return { label, level: "warn", detail: `入科 ${r.icuDays} 天仍未启动营养，评估肠外指征（低风险可延迟至 1 周后）` };
    }
    return { label, level: "ok", detail: "优先肠内；肠外时机未到（高风险肠内禁忌 3–7 天、低风险延迟 1 周）" };
  }
  if ((r.parenteralPct ?? 0) > 0 && r.attainmentPct !== null && r.attainmentPct >= 80) {
    return { label, level: "warn", detail: `肠内已达标 ${r.attainmentPct}% 且仍含肠外 ${r.parenteralPct}%，核查逐步减停肠外防过度喂养` };
  }
  if (r.icuDays >= 7 && r.attainmentPct !== null && r.attainmentPct < 60) {
    return { label, level: "warn", detail: `入科 ${r.icuDays} 天肠内达标仅 ${r.attainmentPct}%（<60%），评估补充性肠外` };
  }
  if (r.attainmentPct === null) {
    return { label, level: "unknown", detail: "达标率未知，补充性肠外时机待核实" };
  }
  return { label, level: "ok", detail: `肠内达标 ${r.attainmentPct}%，暂无补充性肠外指征信号` };
}

/** 不耐受处理路径：按信号触发阶梯核查（床头/促动力/幽门后/腹泻处理），不下医嘱。 */
export function intolerancePathwayChecks(
  tolerance: ToleranceRecord[] | null,
  interruptions: { reason: string; hours: number }[] | null,
): RuleCheck[] {
  if (tolerance === null) {
    return [{ label: "不耐受路径", level: "unknown", detail: "耐受记录未接入，处理路径待核实" }];
  }
  const maxGrv = Math.max(0, ...tolerance.map((t) => t.gastricResidualMl ?? 0));
  const vomiting = tolerance.some((t) => t.vomiting);
  const bloating = tolerance.some((t) => t.bloating);
  const diarrhea = Math.max(0, ...tolerance.map((t) => t.diarrheaStools ?? 0));
  const interruptedH = interruptions?.reduce((a, x) => a + x.hours, 0) ?? null;
  const checks: RuleCheck[] = [];
  checks.push(maxGrv > 500 || vomiting
    ? { label: "胃排空", level: "warn", detail: `胃残余最高 ${maxGrv} mL${vomiting ? "伴呕吐" : ""}，核查促胃肠动力药、镇静镇痛与血糖电解质，持续不耐受评估幽门后喂养` }
    : { label: "胃排空", level: "ok", detail: `胃残余最高 ${maxGrv} mL（≤500 不单独停喂）` });
  checks.push(bloating
    ? { label: "腹胀", level: "warn", detail: "腹胀记录，核查腹腔压力、便秘与喂养速率递增节奏" }
    : { label: "腹胀", level: "ok", detail: "无腹胀记录" });
  checks.push(diarrhea >= 3
    ? { label: "腹泻", level: "warn", detail: `腹泻最多 ${diarrhea} 次/日，核查抗生素、渗透压负荷与艰难梭菌，评估可溶性纤维` }
    : { label: "腹泻", level: "ok", detail: `腹泻最多 ${diarrhea} 次/日` });
  checks.push({ label: "误吸预防", level: "unknown", detail: "床头抬高 30–45°、管路位置确认无结构化记录，床旁核实" });
  if (interruptedH !== null) {
    checks.push(interruptedH >= 6
      ? { label: "中断补偿", level: "warn", detail: `近24h中断 ${interruptedH} 小时，核查容量导向补足（不单次大剂量追赶）` }
      : { label: "中断补偿", level: "ok", detail: `近24h中断 ${interruptedH} 小时` });
  }
  return checks;
}

/** 再喂养风险分层（启动前）：要素不全待核实；高危提示低热量启动+硫胺素核查。 */
export function refeedingRiskCheck(n: NrsInput, electrolytesLow: boolean | null): RuleCheck {
  const label = "再喂养风险分层";
  const factors: string[] = [];
  if (n.bmi !== null && n.bmi < 16) factors.push(`BMI ${n.bmi} <16`);
  if (n.weightLossPct3m !== null && n.weightLossPct3m > 15) factors.push(`体重下降 ${n.weightLossPct3m}%`);
  if (n.intakePctNormal !== null && n.intakePctNormal <= 25) factors.push("摄入极少");
  if (electrolytesLow) factors.push("启动前电解质偏低");
  const known = [n.bmi, n.weightLossPct3m, n.intakePctNormal].filter((v) => v !== null).length;
  if (factors.length >= 2) {
    return { label, level: "danger", detail: `高危因素：${factors.join("、")}，低热量启动、缓慢递增，核查硫胺素与磷钾镁每日监测（启动后 5 天）` };
  }
  if (factors.length === 1) {
    return { label, level: "warn", detail: `风险因素：${factors.join("、")}，核查硫胺素与电解质监测频次` };
  }
  if (known < 2 || electrolytesLow === null) {
    return { label, level: "unknown", detail: "体重下降/摄入/启动前电解质不全，再喂养分层待核实" };
  }
  return { label, level: "ok", detail: "未见再喂养高危因素，常规监测电解质" };
}

export interface SpecialPopulationInput {
  age: number | null; bmi: number | null; diagnosis: string | null;
  pfRatio: number | null; onRrt: boolean | null;
  creatinineMgDl: number | null; bilirubinMgDl: number | null;
}
/** 特殊人群要点：只对命中人群给核查提示；诊断缺失不臆测。 */
export function specialPopulationChecks(r: SpecialPopulationInput): RuleCheck[] {
  const checks: RuleCheck[] = [];
  const dx = r.diagnosis ?? "";
  if (/脓毒|感染性休克|sepsis/i.test(dx)) {
    checks.push({ label: "脓毒症", level: "warn", detail: "休克控制后早期肠内、低热卡渐进；不常规用精氨酸免疫营养，蛋白渐进至约 1.3 g/kg/d" });
  }
  if (r.pfRatio !== null && r.pfRatio < 300) {
    checks.push({ label: "ARDS/低氧", level: "warn", detail: `氧合指数 ${Math.round(r.pfRatio)}，避免过度喂养增二氧化碳负荷，液体与能量密度一并核查` });
  }
  if (r.onRrt) {
    checks.push({ label: "CRRT", level: "warn", detail: "CRRT 氨基酸与微量营养素丢失，蛋白目标上调（约 1.5–1.7 g/kg/d）并核查枸橼酸热量与磷镁补充" });
  } else if (r.creatinineMgDl !== null && r.creatinineMgDl >= 2) {
    checks.push({ label: "AKI", level: "warn", detail: `肌酐 ${r.creatinineMgDl} mg/dL，不因 AKI 限制蛋白，渐进约 1.0–1.3 g/kg/d 并监测尿素与电解质` });
  }
  if (/肝衰|肝硬化|肝功能衰竭/.test(dx) || (r.bilirubinMgDl !== null && r.bilirubinMgDl >= 6)) {
    checks.push({ label: "肝功能不全", level: "warn", detail: "不常规限制蛋白（约 1.2–1.5 g/kg/d），肝性脑病核查支链氨基酸与夜间加餐" });
  }
  if (r.bmi !== null && r.bmi >= 30) {
    checks.push({ label: "肥胖", level: "warn", detail: `BMI ${r.bmi}，低热卡高蛋白：能量按校正体重、蛋白按理想体重，避免实际体重全量喂养` });
  }
  if (r.age !== null && r.age >= 80) {
    checks.push({ label: "高龄", level: "warn", detail: `${r.age} 岁，核查吞咽、肌少症与蛋白摄入，出科后营养与康复衔接` });
  }
  if (!checks.length) {
    checks.push(r.diagnosis === null && r.pfRatio === null && r.onRrt === null
      ? { label: "特殊人群", level: "unknown", detail: "诊断/氧合/肾替代信息不全，特殊人群要点待核实" }
      : { label: "特殊人群", level: "ok", detail: "未命中脓毒症/ARDS/AKI-CRRT/肝衰/肥胖/高龄特殊核查" });
  }
  return checks;
}

export interface NutritionQc {
  total: number; startedWithin48Pct: number | null;
  attainment80Pct: number | null; intolerancePct: number | null;
  parenteralPct: number | null;
}
/** 全科营养质控汇总：分母只含可判定者，未知不计入也不冒充达标。 */
export function nutritionQcSummary(inputs: NutritionInput[]): NutritionQc {
  const pct = (num: number, den: number) => den ? Math.round((num / den) * 100) : null;
  const startKnown = inputs.filter((n) => n.route !== null && n.route !== "未开始" && n.startHour !== null);
  const attainKnown = inputs.filter((n) => n.weightKg !== null && n.deliveredKcal24 !== null && n.icuHours !== null);
  const attain80 = attainKnown.filter((n) => {
    const t = nutritionTargets(Math.max(1, Math.ceil((n.icuHours ?? 24) / 24)))!;
    const target = ((t.kcal[0] + t.kcal[1]) / 2) * (n.weightKg ?? 1);
    return (n.deliveredKcal24 ?? 0) / target >= 0.8;
  }).length;
  const tolKnown = inputs.filter((n) => n.intolerance !== null);
  const routeKnown = inputs.filter((n) => n.route !== null);
  return {
    total: inputs.length,
    startedWithin48Pct: pct(startKnown.filter((n) => (n.startHour ?? 999) <= 48).length, startKnown.length),
    attainment80Pct: pct(attain80, attainKnown.length),
    intolerancePct: pct(tolKnown.filter((n) => (n.intolerance?.length ?? 0) > 0).length, tolKnown.length),
    parenteralPct: pct(routeKnown.filter((n) => n.route === "肠外" || n.route === "混合").length, routeKnown.length),
  };
}

/* ---------- 计算口径清单（2026-12-28，Qin 要求公式可核查） ----------
 * 每行：公式 + 本患者代入数值 + 结果 + 指南来源。缺失不代入、明示未知；
 * 演示数据由页面标「演示派生」。公式与上方规则函数同源，不另算一套。 */

export interface CalcRow {
  item: string; formula: string; substitution: string; result: string; source: string;
}
const miss = (what: string) => `${what}缺失，不代入`;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** mNUTRIC 逐项计分（不含 IL-6 版，0–9 分，≥5 高营养风险）。 */
export interface MnutricInput {
  age: number | null; apache2: number | null; sofa: number | null;
  comorbidities: number | null; preIcuDays: number | null;
}
export function mnutricScore(m: MnutricInput): {
  score: number | null; parts: { label: string; band: string; value: number | null; points: number | null }[];
} {
  const part = (label: string, band: string, value: number | null,
    score: (v: number) => number) => ({
    label, band, value, points: value === null ? null : score(value),
  });
  const parts = [
    part("年龄", "<50岁0分，50–74岁1分，≥75岁2分", m.age, (v) => v >= 75 ? 2 : v >= 50 ? 1 : 0),
    part("APACHE II", "<15分0分，15–19分1分，20–27分2分，≥28分3分", m.apache2,
      (v) => v >= 28 ? 3 : v >= 20 ? 2 : v >= 15 ? 1 : 0),
    part("SOFA", "<6分0分，6–9分1分，≥10分2分", m.sofa, (v) => v >= 10 ? 2 : v >= 6 ? 1 : 0),
    part("合并症数", "0–1个0分，≥2个1分", m.comorbidities, (v) => v >= 2 ? 1 : 0),
    part("入ICU前住院天数", "0天0分，≥1天1分", m.preIcuDays, (v) => v >= 1 ? 1 : 0),
  ];
  const score = parts.some((p) => p.points === null)
    ? null : parts.reduce((a, p) => a + (p.points ?? 0), 0);
  return { score, parts };
}

export interface NutritionCalcInput {
  sex: "男" | "女" | null;
  weightKg: number | null; heightCm: number | null;
  icuDays: number | null;
  deliveredKcal24: number | null; deliveredProtein24: number | null;
  days: NutritionDay[];
  propofolMlH: number | null; dextroseG24: number | null; citrateMmol24: number | null;
  nrs: NrsInput;
  mnutric: MnutricInput;
  phosphateSeries: { hour: number; value: number }[];
}

export function nutritionCalcRows(c: NutritionCalcInput): CalcRow[] {
  const rows: CalcRow[] = [];
  const dw = dosingWeight(c.weightKg, c.heightCm, c.sex);
  const t = nutritionTargets(c.icuDays);
  const targetKcal = t && dw.dosingKg !== null
    ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * dw.dosingKg) : null;
  const targetProtein = t && dw.dosingKg !== null
    ? Math.round(((t.protein[0] + t.protein[1]) / 2) * dw.dosingKg) : null;
  const nonNutri = nonNutritionalKcal(c);
  const totalKcal = c.deliveredKcal24 !== null && nonNutri !== null
    ? c.deliveredKcal24 + nonNutri : null;

  rows.push({
    item: "BMI",
    formula: "BMI = 实际体重(kg) ÷ 身高(m)²",
    substitution: c.weightKg !== null && c.heightCm !== null
      ? `${c.weightKg} ÷ (${c.heightCm / 100})²` : miss("体重/身高"),
    result: dw.bmi === null ? "未知" : `${dw.bmi} kg/m²`,
    source: "通用定义；分档见计重体重",
  });
  rows.push({
    item: "理想体重（Devine）",
    formula: "男 = 50 + 2.3×(身高cm−152.4)÷2.54；女 = 45.5 + 2.3×(身高cm−152.4)÷2.54",
    substitution: c.sex !== null && c.heightCm !== null
      ? `${c.sex === "男" ? 50 : 45.5} + 2.3×(${c.heightCm}−152.4)÷2.54`
      : miss(c.sex === null ? "性别" : "身高") + "（性别缺失时以 22×身高(m)² 估算并明示）",
    result: dw.idealKg === null ? "未知" : `${dw.idealKg} kg`,
    source: "Devine 公式；ESPEN 肥胖蛋白按理想体重",
  });
  rows.push({
    item: "计重体重（BMI 分档）",
    formula: "BMI<18.5 消瘦、18.5–<30：计重=实际（干）体重；BMI≥30 肥胖：计重=校正体重=理想+0.4×(实际−理想)",
    substitution: dw.bmi === null ? miss("身高/体重")
      : dw.bmi >= 30
        ? `${dw.idealKg} + 0.4×(${c.weightKg}−${dw.idealKg})`
        : `BMI ${dw.bmi} <30，取实际体重 ${c.weightKg} kg`,
    result: dw.dosingKg === null ? "未知" : `${dw.dosingKg} kg`,
    source: "ESPEN 2023 / ASPEN：肥胖低热卡、校正体重计能量",
  });
  rows.push({
    item: "热量目标（分期）",
    formula: "目标 kcal/d = 分期 kcal/kg/d 区间中值 × 计重体重。早期(入科≤3天) 10–20、急性后期(4–7天) 17.5–20、恢复期(>7天) 25–30 kcal/kg/d",
    substitution: t && dw.dosingKg !== null
      ? `${t.phase}：(${t.kcal[0]}+${t.kcal[1]})÷2 × ${dw.dosingKg} kg`
      : miss(c.icuDays === null ? "入科天数" : "计重体重"),
    result: targetKcal === null ? "未知" : `约 ${targetKcal} kcal/d`,
    source: "ESPEN 2023：早期≤70%能量消耗渐进、3天后80–100%，无间接测热体重法20–25、恢复期25–30",
  });
  rows.push({
    item: "蛋白目标（分期）",
    formula: "目标 g/d = 分期 g/kg/d 区间中值 × 计重体重。早期 0.8–1.2、急性后期 1.0–1.3、恢复期 1.3–2.0 g/kg/d",
    substitution: t && dw.dosingKg !== null
      ? `${t.phase}：(${t.protein[0]}+${t.protein[1]})÷2 × ${dw.dosingKg} kg`
      : miss(c.icuDays === null ? "入科天数" : "计重体重"),
    result: targetProtein === null ? "未知" : `约 ${targetProtein} g/d`,
    source: "ESPEN 2023 渐进至约1.3 g/kg/d；ASPEN 1.2–2.0，≥2.2 无获益",
  });
  const attainRow = (item: string, delivered: number | null, target: number | null, unit: string): CalcRow => ({
    item,
    formula: `达标率 = 近24h实际给予(${unit}) ÷ 分期目标(${unit}) × 100%`,
    substitution: delivered !== null && target !== null
      ? `${Math.round(delivered)} ÷ ${target} × 100%` : miss(delivered === null ? "实际给予量" : "目标"),
    result: delivered === null || target === null ? "未知"
      : `${Math.round((delivered / target) * 100)}%（80–110% 达标，60–<80% 不足，<60% 严重不足，>110% 过度）`,
    source: "ESPEN 2023 达标区间；早期分期目标已含低热卡，不误读",
  });
  rows.push(attainRow("热量达标率", c.deliveredKcal24, targetKcal, "kcal"));
  rows.push(attainRow("蛋白达标率", c.deliveredProtein24, targetProtein, "g"));

  const gap = cumulativeGap(c.days);
  const dayExpr = c.days.filter((d) => d.kcalTarget !== null && d.kcalDelivered !== null)
    .map((d) => `(${d.kcalTarget}−${d.kcalDelivered})`).join("+");
  rows.push({
    item: "累计缺口",
    formula: "累计缺口 = Σ逐日(当日分期目标 − 当日实际给予)，热量与蛋白分别累加；累计达标率 = Σ给予 ÷ Σ目标 × 100%",
    substitution: dayExpr ? `热量 ${dayExpr}` : miss("逐日目标/给予量"),
    result: gap.kcalDeficit === null ? "未知"
      : `${gap.days} 天热量缺口 ${gap.kcalDeficit} kcal（累计达标 ${gap.kcalPct}%）、蛋白缺口 ${gap.proteinDeficit} g（${gap.proteinPct}%）`,
    source: "ESPEN 2023 每日监测达标与累计缺口；负值即累计超目标",
  });
  rows.push({
    item: "非营养热量",
    formula: "丙泊酚1% 1.1 kcal/mL×mL/h×24h + 静脉葡萄糖 3.4 kcal/g×g/d + 枸橼酸 0.59 kcal/mmol×mmol/d",
    substitution: c.propofolMlH !== null && c.dextroseG24 !== null && c.citrateMmol24 !== null
      ? `${c.propofolMlH}×24×1.1 + ${c.dextroseG24}×3.4 + ${c.citrateMmol24}×0.59`
      : miss("丙泊酚/葡萄糖/枸橼酸任一来源"),
    result: nonNutri === null ? "未知（总热量可能低估）" : `${nonNutri} kcal/d，计入总热量`,
    source: "ESPEN 2023 非营养热量计入总量防过度喂养",
  });
  rows.push({
    item: "过度喂养判定",
    formula: "总热量 = 营养给予 + 非营养热量；总热量 ÷ 分期目标 >110% 判过度喂养待复核（伴高血糖/高碳酸/尿素升高更支持）",
    substitution: totalKcal !== null && targetKcal !== null
      ? `(${c.deliveredKcal24}+${nonNutri}) ÷ ${targetKcal} × 100%`
      : miss(totalKcal === null ? "给予量/非营养热量" : "目标"),
    result: totalKcal === null || targetKcal === null ? "未知"
      : `${Math.round((totalKcal / targetKcal) * 100)}%，${totalKcal / targetKcal > 1.1 ? "过度喂养待复核" : "未达过度喂养阈值"}`,
    source: "ESPEN 2023 避免过度喂养；本页阈值 >110% 目标",
  });

  const nrs = nrs2002(c.nrs);
  const impParts: string[] = [];
  if (c.nrs.bmi !== null) impParts.push(`BMI ${c.nrs.bmi}${c.nrs.bmi < 18.5 ? "<18.5→3分" : "→0分"}`);
  if (c.nrs.weightLossPct3m !== null) {
    const v = c.nrs.weightLossPct3m;
    impParts.push(`近3月体重下降 ${v}%→${v > 15 ? 3 : v > 10 ? 2 : v > 5 ? 1 : 0}分`);
  }
  if (c.nrs.intakePctNormal !== null) {
    const v = c.nrs.intakePctNormal;
    impParts.push(`近1周摄入 ${v}%→${v <= 25 ? 3 : v <= 50 ? 2 : v <= 75 ? 1 : 0}分`);
  }
  rows.push({
    item: "NRS2002 评分",
    formula: "总分 = 营养受损(0–3，取 BMI/体重下降/摄入三项最高) + 疾病严重程度(0–3，临床评定) + 年龄≥70岁加1分；≥3 有营养风险，≥5 高风险",
    substitution: [
      impParts.length ? `受损取最高：${impParts.join("，")}` : "受损要素缺失",
      c.nrs.diseaseSeverity === null ? "严重程度缺失" : `严重程度 ${c.nrs.diseaseSeverity} 分`,
      c.nrs.age === null ? "年龄缺失" : `${c.nrs.age} 岁→${c.nrs.age >= 70 ? 1 : 0}分`,
    ].join("；"),
    result: nrs.score === null ? "要素不全，待核实（不给假分）" : `${nrs.score} 分，${nrs.risk}`,
    source: "NRS2002（Kondrup）；ESPEN 筛查推荐",
  });

  const mn = mnutricScore(c.mnutric);
  rows.push({
    item: "mNUTRIC 评分",
    formula: "总分 = 年龄 + APACHE II + SOFA + 合并症数 + 入ICU前住院天数（逐项分档见代入列），0–9 分，≥5 高营养风险",
    substitution: mn.parts.map((p) =>
      `${p.label} ${p.value === null ? "缺失" : p.value}（${p.band}）→${p.points === null ? "?" : p.points}分`).join("；"),
    result: mn.score === null ? "要素不全，待核实（不给假分）"
      : `${mn.score} 分，${mn.score >= 5 ? "高营养风险" : "低营养风险"}`,
    source: "mNUTRIC（Heyland，不含 IL-6 版）；ASPEN/SCCM 筛查推荐",
  });

  const phos = c.phosphateSeries;
  const peak = phos.length ? Math.max(...phos.map((p) => p.value)) : null;
  const lastPhos = phos.length ? phos[phos.length - 1].value : null;
  const dropPct = peak !== null && lastPhos !== null && peak > 0
    ? Math.round(((peak - lastPhos) / peak) * 100) : null;
  rows.push({
    item: "再喂养磷下降",
    formula: "下降% = (喂养后血磷峰值 − 最新血磷) ÷ 峰值 × 100%；下降 10–20% 轻、20–30% 中、>30% 重；血磷 <0.65 mmol/L 亦判高危",
    substitution: peak !== null && lastPhos !== null && phos.length >= 2
      ? `(${peak}−${lastPhos}) ÷ ${peak} × 100%` : miss("血磷序列（不足2点）"),
    result: dropPct === null ? "未知（不默认平稳）"
      : `下降 ${dropPct}%${dropPct > 30 ? "（重度）" : dropPct >= 20 ? "（中度）" : dropPct >= 10 ? "（轻度）" : ""}，最新血磷 ${lastPhos} mmol/L`,
    source: "ASPEN 再喂养共识 2020 分级；ESPEN 磷 <0.65 界值",
  });
  return rows;
}

export interface RespiratoryCalcInput {
  sex: "男" | "女" | null;
  heightCm: number | null;
  ventilated: boolean | null;
  vtMl: number | null;
  pplat: number | null;
  peep: number | null;
  fio2: number | null; // %
  pao2: number | null; // mmHg
  pfRatio: number | null;
  rr: number | null;
  sbt: SbtFullInput;
  vapRecorded: Partial<Record<string, boolean>> | null;
}

export function respiratoryCalcRows(c: RespiratoryCalcInput): CalcRow[] {
  const rows: CalcRow[] = [];
  const pbw = idealBodyWeightDevine(c.sex, c.heightCm);
  const driving = c.pplat !== null && c.peep !== null ? r1(c.pplat - c.peep) : null;
  const pfCalc = c.pao2 !== null && c.fio2 !== null && c.fio2 > 0
    ? Math.round(c.pao2 / (c.fio2 / 100)) : null;
  const mp = mechanicalPower(c.rr, c.vtMl, c.pplat, driving);

  rows.push({
    item: "预测体重 PBW",
    formula: "男 = 50 + 2.3×(身高cm−152.4)÷2.54；女 = 45.5 + 2.3×(身高cm−152.4)÷2.54（按身高性别，不用实际体重）",
    substitution: c.sex !== null && c.heightCm !== null
      ? `${c.sex === "男" ? 50 : 45.5} + 2.3×(${c.heightCm}−152.4)÷2.54`
      : miss(c.sex === null ? "性别" : "身高"),
    result: pbw === null ? "未知" : `${pbw} kg`,
    source: "ARDSNet 预测体重公式",
  });
  rows.push({
    item: "潮气量（mL/kg PBW）",
    formula: "潮气量 mL/kg = 潮气量(mL) ÷ PBW(kg)；肺保护目标约 6、范围 4–8 mL/kg PBW",
    substitution: c.vtMl !== null && pbw !== null
      ? `${c.vtMl} ÷ ${pbw}（6 mL/kg 对应 ${Math.round(pbw * 6)} mL，4–8 对应 ${Math.round(pbw * 4)}–${Math.round(pbw * 8)} mL）`
      : miss(c.vtMl === null ? "潮气量" : "PBW"),
    result: c.vtMl === null || pbw === null ? "未知"
      : `${r1(c.vtMl / pbw)} mL/kg PBW${c.vtMl / pbw > 8 ? "，超过 8 待复核" : c.vtMl / pbw < 4 ? "，低于 4 待复核" : "，在 4–8 范围"}`,
    source: "ARDSNet 低潮气量策略；ATS ARDS 指南 2024",
  });
  rows.push({
    item: "平台压",
    formula: "吸气末屏气测得（无自主呼吸努力时）；判定 <30 cmH₂O",
    substitution: c.pplat === null ? miss("平台压（呼吸机参数未接入）") : `实测 ${c.pplat} cmH₂O`,
    result: c.pplat === null ? "未知" : c.pplat < 30 ? `${c.pplat} cmH₂O，<30 达标` : `${c.pplat} cmH₂O，≥30 待复核`,
    source: "ARDSNet / ATS 2024 肺保护",
  });
  rows.push({
    item: "驱动压",
    formula: "驱动压 = 平台压 − PEEP（cmH₂O）；观察性界值 15，越低越好，非随机验证目标",
    substitution: c.pplat !== null && c.peep !== null
      ? `${c.pplat} − ${c.peep}` : miss(c.pplat === null ? "平台压" : "PEEP"),
    result: driving === null ? "未知"
      : `${driving} cmH₂O${driving > 15 ? "，>15 待复核" : "，≤15"}`,
    source: "Amato 2015 观察性分析；ATS 2024 引用",
  });
  const pfConsistent = pfCalc !== null && c.pfRatio !== null
    && Math.abs(pfCalc - c.pfRatio) <= Math.max(10, c.pfRatio * 0.1);
  rows.push({
    item: "氧合指数",
    formula: "氧合指数 = PaO₂(mmHg) ÷ FiO₂(小数)；ARDS 分级：≤100 重度、100–200 中度、200–300 轻度（PEEP≥5 前提）",
    substitution: pfCalc !== null && (c.pfRatio === null || pfConsistent)
      ? `${c.pao2} ÷ ${(c.fio2 ?? 0) / 100}`
      : c.pfRatio !== null
        ? "同截面 PaO₂ 未接入（现有 PaO₂ 与 FiO₂ 非同一时点，不复算），氧合指数由适配层直接给出"
        : miss(c.pao2 === null ? "PaO₂" : "FiO₂"),
    result: c.pfRatio !== null ? `${Math.round(c.pfRatio)} mmHg`
      : pfCalc !== null ? `${pfCalc} mmHg` : "未知",
    source: "柏林定义 ARDS 分级",
  });
  rows.push({
    item: "机械功估算",
    formula: "机械功(J/min) ≈ 0.098 × 呼吸频率(/min) × 潮气量(L) × (平台压 − 0.5×驱动压)",
    substitution: c.rr !== null && c.vtMl !== null && c.pplat !== null && driving !== null
      ? `0.098 × ${c.rr} × ${c.vtMl / 1000} × (${c.pplat} − 0.5×${driving})`
      : miss("呼吸频率/潮气量/平台压/驱动压任一"),
    result: mp === null ? "未知" : `${mp} J/min（观察性标记，无验证阈值，不作调参目标）`,
    source: "Gattinoni 机械功简化公式（容控恒流假设）",
  });

  const sbtChecks = sbtFullChecks(c.sbt);
  rows.push({
    item: "SBT 脱机初筛标准",
    formula: "逐项全过才进入 SBT 试验：FiO₂≤50%、PEEP≤8 cmH₂O、氧合指数≥150、RASS −2~+1、未用/低剂量血管活性药、GCS≥13、体温<38.5℃、血红蛋白≥70 g/L、咳嗽强、分泌物少、MAP≥65；缺失=待核实不放行",
    substitution: c.ventilated === false ? "未通气，不适用"
      : sbtChecks.map((x) => `${x.label}：${x.detail}（${x.level === "ok" ? "过" : x.level === "unknown" ? "待核实" : "不过"}）`).join("；"),
    result: c.ventilated === null ? "通气状态未知" : c.ventilated === false ? "未通气"
      : sbtScreen(c.sbt).status,
    source: "ATS/ACCP 脱机指南每日 SBT 筛查；初筛过≠可拔管，须 SBT 试验+医生判断",
  });

  const vap = vapChecks(c.ventilated, c.vapRecorded);
  rows.push({
    item: "VAP 预防核查判定",
    formula: "五项逐项判定：近24h有结构化记录=已完成，未记录=待补做/补记，无结构化接口=待床旁核实（不以关键词冒充完成）；完成率=已完成项÷5",
    substitution: c.ventilated !== true ? (c.ventilated === null ? "通气状态未知" : "未通气，不适用")
      : vap.map((x) => `${x.label}：${x.level === "ok" ? "已完成" : x.level === "warn" ? "未记录" : "待核实"}`).join("；"),
    result: c.ventilated !== true ? "不适用/未知"
      : `已完成 ${vap.filter((x) => x.level === "ok").length}/5`,
    source: "VAP 预防 bundle：床头抬高30–45°、口腔护理、气囊压20–30、镇静中断评估、声门下吸引",
  });
  return rows;
}

/* ---------- 呼吸治疗指南流程（2026-12-28 重构） ----------
 * 通气启动与肺保护 → 氧合目标与 PEEP/FiO₂ → 俯卧位/肌松指征 →
 * 每日镇静中断+自主呼吸试验筛查 → SBT 实施与失败标准 → 拔管评估 →
 * 拔管后支持 → 再插管风险分层 → VAP 预防全程。
 * 每步核查，缺失待核实不放行；只提示核查，不下医嘱。 */

export interface RespProcessExtras {
  age: number | null;
  sex: "男" | "女" | null;
  heightCm: number | null;
  vtMl: number | null;
  pplat: number | null;
  onNeuromuscularBlockade: boolean | null;
  sedationInterruptionToday: boolean | null;
  cuffLeakTest: "通过" | "未通过" | null;
  postExtubationSupport: string | null; // HFNC/NIV 记录
  vapRecorded: Partial<Record<string, boolean>> | null;
  fluidBalance24: number | null;
}
export interface RespProcessStep {
  step: string; level: CheckLevel; checks: RuleCheck[];
}
const worstLevel = (checks: RuleCheck[]): CheckLevel =>
  checks.some((c) => c.level === "danger") ? "danger"
    : checks.some((c) => c.level === "warn") ? "warn"
    : checks.some((c) => c.level === "unknown") ? "unknown" : "ok";

/** DEMO 身高与流程记录派生（与营养页同源身高）；真实模式不调用。 */
export function demoHeightCm(patientId: string): number {
  return Math.round(158 + hash(patientId + "h") * 24);
}
export function demoRespExtras(patientId: string, ventilated: boolean, pfRatio: number | null) {
  if (!ventilated) {
    return { onNeuromuscularBlockade: null, sedationInterruptionToday: null,
      cuffLeakTest: null, postExtubationSupport: null };
  }
  return {
    onNeuromuscularBlockade: pfRatio !== null && pfRatio < 150 && hash(patientId + "nmb") > 0.5,
    sedationInterruptionToday: hash(patientId + "sat") > 0.4,
    cuffLeakTest: (hash(patientId + "leak") > 0.25 ? "通过" : "未通过") as "通过" | "未通过",
    postExtubationSupport: hash(patientId + "post") > 0.5 ? "高流量氧疗（HFNC）" : "无创通气（NIV）",
  };
}

export function respiratoryProcessSteps(
  r: SbtFullInput, x: RespProcessExtras,
): RespProcessStep[] {
  const pbw = idealBodyWeightDevine(x.sex, x.heightCm);
  const driving = x.pplat !== null && r.peep !== null ? Math.round((x.pplat - r.peep) * 10) / 10 : null;
  const vtPerKg = x.vtMl !== null && pbw !== null ? Math.round((x.vtMl / pbw) * 10) / 10 : null;
  const sbt = sbtScreen(r);
  const extub = extubationRiskChecks({
    age: x.age, ventHours: r.ventHours, cough: r.cough, secretions: r.secretions,
    fluidBalance24: x.fluidBalance24, pfRatio: r.pfRatio,
  });
  const riskHits = extub.filter((c) => c.level === "warn").length;
  const riskUnknown = extub.filter((c) => c.level === "unknown").length;
  const vap = vapChecks(r.ventilated, x.vapRecorded);
  const notVent: RuleCheck = { label: "通气状态", level: r.ventilated === null ? "unknown" : "ok",
    detail: r.ventilated === null ? "通气记录未接入" : "未记录有创机械通气，本步不适用" };
  const step = (name: string, checks: RuleCheck[]): RespProcessStep =>
    ({ step: name, level: worstLevel(checks), checks });
  if (!r.ventilated) {
    return ["通气启动与肺保护", "氧合目标与 PEEP/FiO₂", "俯卧位/肌松指征",
      "每日镇静中断与脱机筛查", "SBT 实施与失败标准", "拔管评估",
      "拔管后支持", "再插管风险分层", "VAP 预防全程"]
      .map((name) => step(name, [notVent]));
  }
  return [
    step("通气启动与肺保护", [
      { label: "潮气量", level: vtPerKg === null ? "unknown" : vtPerKg > 8 || vtPerKg < 4 ? "warn" : "ok",
        detail: vtPerKg === null ? "潮气量/PBW 缺失，肺保护待核实"
          : `${x.vtMl} mL ÷ PBW ${pbw} kg = ${vtPerKg} mL/kg（目标约6，范围4–8）` },
      { label: "平台压", level: x.pplat === null ? "unknown" : x.pplat >= 30 ? "danger" : "ok",
        detail: x.pplat === null ? "平台压未接入" : `平台压 ${x.pplat} cmH₂O（<30）` },
      { label: "驱动压", level: driving === null ? "unknown" : driving > 15 ? "warn" : "ok",
        detail: driving === null ? "驱动压无法计算（平台压/PEEP 缺失）"
          : `驱动压 ${x.pplat}−${r.peep} = ${driving} cmH₂O（观察性界值15）` },
    ]),
    step("氧合目标与 PEEP/FiO₂", [
      { label: "血氧饱和度", level: r.spo2 === null ? "unknown" : r.spo2 < 88 ? "danger" : r.spo2 > 95 && (r.fio2 ?? 21) > 21 ? "warn" : "ok",
        detail: r.spo2 === null ? "SpO₂ 缺失" : `SpO₂ ${Math.round(r.spo2)}%（ARDS 目标 88–95%，避免高氧）` },
      { label: "FiO₂", level: r.fio2 === null ? "unknown" : r.fio2 >= 60 ? "warn" : "ok",
        detail: r.fio2 === null ? "FiO₂ 缺失" : `FiO₂ ${Math.round(r.fio2)}%${r.fio2 >= 60 ? "，高浓度氧核查 PEEP 滴定与俯卧位" : ""}` },
      { label: "PEEP", level: r.peep === null ? "unknown" : "ok",
        detail: r.peep === null ? "PEEP 未接入，PEEP/FiO₂ 配对无法核查"
          : `PEEP ${r.peep} cmH₂O，按 ARDSNet PEEP/FiO₂ 表与氧合滴定（核查血流动力学耐受）` },
      { label: "氧合指数", level: r.pfRatio === null ? "unknown" : r.pfRatio <= 100 ? "danger" : r.pfRatio <= 200 ? "warn" : "ok",
        detail: r.pfRatio === null ? "氧合指数缺失"
          : `氧合指数 ${Math.round(r.pfRatio)} mmHg（≤100重度、100–200中度、200–300轻度 ARDS）` },
    ]),
    step("俯卧位/肌松指征", [
      proneCheck(r.pfRatio, r.fio2, r.peep),
      { label: "肌松", level: x.onNeuromuscularBlockade === null ? "unknown"
          : x.onNeuromuscularBlockade ? "warn" : "ok",
        detail: x.onNeuromuscularBlockade === null
          ? "肌松药使用未接入；重度 ARDS 早期短程肌松须医生评估（48h 内、氧合指数<150）"
          : x.onNeuromuscularBlockade
            ? "肌松使用中，核查指征、时限（一般≤48h）与镇静镇痛深度"
            : "未使用肌松" },
    ]),
    step("每日镇静中断与脱机筛查", [
      { label: "镇静中断", level: x.sedationInterruptionToday === null ? "unknown"
          : x.sedationInterruptionToday ? "ok" : "warn",
        detail: x.sedationInterruptionToday === null ? "每日镇静中断记录未接入，待床旁核实"
          : x.sedationInterruptionToday ? "今日已行镇静中断评估" : "今日未记录镇静中断，核查禁忌后评估" },
      { label: "RASS", level: r.rass === null ? "unknown" : r.rass >= -2 && r.rass <= 1 ? "ok" : "warn",
        detail: r.rass === null ? "RASS 未接入，镇静深度待核实" : `RASS ${r.rass}（脱机筛查参考 −2~+1）` },
      { label: "脱机筛查", level: sbt.status === "可进入初筛" ? "ok" : sbt.status === "暂不适合" ? "warn" : "unknown",
        detail: `筛查结论：${sbt.status}（FiO₂≤50%、PEEP≤8、氧合≥150、循环稳定逐项见计算口径）` },
    ]),
    step("SBT 实施与失败标准", [
      { label: "实施条件", level: sbt.status === "可进入初筛" ? "ok" : sbt.status === "暂不适合" ? "warn" : "unknown",
        detail: sbt.status === "可进入初筛"
          ? "筛查通过，可评估行 SBT（T管/低水平压力支持 30–120 分钟）"
          : `筛查${sbt.status}，暂不实施 SBT，处理原发病因后每日复筛` },
      { label: "失败标准", level: "ok",
        detail: "试验中任一出现即判失败并恢复通气：呼吸频率>35、SpO₂<90%、心率>140或变化>20%、收缩压>180或<90 mmHg、明显焦虑/出汗/呼吸窘迫" },
      { label: "失败后", level: "ok",
        detail: "SBT 失败查因（心源性肺水肿、呼吸肌无力、分泌物、代谢），24h 后复试，不反复同日强试" },
    ]),
    step("拔管评估", [
      { label: "咳嗽力量", level: r.cough === null ? "unknown" : r.cough === "强" ? "ok" : "warn",
        detail: r.cough === null ? "咳嗽反射未接入，床旁评估" : `咳嗽反射${r.cough}` },
      { label: "气道分泌物", level: r.secretions === null ? "unknown" : r.secretions === "少" ? "ok" : "warn",
        detail: r.secretions === null ? "分泌物量未接入" : `分泌物${r.secretions}` },
      { label: "意识", level: r.gcs === null ? "unknown" : r.gcs >= 13 ? "ok" : "warn",
        detail: r.gcs === null ? "GCS 缺失，意识与气道保护待核实" : `GCS ${r.gcs}（参考≥13 且能配合保护气道）` },
      { label: "气囊漏气试验", level: x.cuffLeakTest === null ? "unknown" : x.cuffLeakTest === "通过" ? "ok" : "warn",
        detail: x.cuffLeakTest === null
          ? "气囊漏气试验未记录；喉头水肿高危（插管>6天/困难插管/女性/再插管史）拔管前核查"
          : `气囊漏气试验${x.cuffLeakTest}${x.cuffLeakTest === "未通过" ? "，核查激素预处理与拔管时机" : ""}` },
    ]),
    step("拔管后支持", [
      { label: "序贯支持", level: x.postExtubationSupport === null ? "unknown" : "ok",
        detail: x.postExtubationSupport === null
          ? "拔管后支持计划未记录；高危者拔管后即刻 HFNC 或 NIV 序贯（COPD/心衰优先 NIV）"
          : `计划/记录：${x.postExtubationSupport}，拔管后即刻衔接并监测 48h` },
      { label: "再插管准备", level: "ok",
        detail: "拔管后床旁备再插管条件，氧合/呼吸频率/意识恶化及时评估，不以 NIV 延迟必要再插管" },
    ]),
    step("再插管风险分层", [
      ...extub,
      { label: "风险分层", level: riskHits >= 3 ? "danger" : riskHits >= 1 ? "warn" : riskUnknown ? "unknown" : "ok",
        detail: `命中风险因素 ${riskHits} 项${riskUnknown ? `、${riskUnknown} 项待核实` : ""}：${riskHits >= 3 ? "高危" : riskHits >= 1 ? "中危" : "低危"}（因素计数分层，非预测模型）` },
    ]),
    step("VAP 预防全程", vap),
  ];
}
