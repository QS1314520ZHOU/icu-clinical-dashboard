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

/* 异常输入拦截：非有限/非正体重身高、负给予量、负压力、FiO₂ 超 21–100%
 * 一律按未知/数据异常处理，绝不算出 Infinity/NaN/负值冒充正常。
 * 判定一律用未舍入值，显示保留足够小数使显示与判定一致。 */
const fin = (v: number | null | undefined): v is number =>
  v !== null && v !== undefined && Number.isFinite(v);
const pos = (v: number | null | undefined): v is number => fin(v) && v > 0;
const nonNeg = (v: number | null | undefined): v is number => fin(v) && v >= 0;
const validFio2 = (v: number | null | undefined): v is number => fin(v) && v >= 21 && v <= 100;
/** 显示格式化：整数不带小数，非整数至多 2 位（判定仍用原值，边界附近显示不误导）。 */
export const fmtNum = (v: number) => String(Math.round(v * 100) / 100);
const fmt1 = (v: number) => String(Math.round(v * 10) / 10);
const fmt2 = (v: number) => String(Math.round(v * 100) / 100);

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
};

/** 分期目标（kcal/kg/d、蛋白 g/kg/d）：早期低热卡渐进，源扫描器口径。 */
export function nutritionTargets(icuDays: number | null) {
  if (!pos(icuDays)) return null;
  if (icuDays <= 3) return { kcal: [10, 20] as const, protein: [0.8, 1.2] as const, phase: "早期（入科≤3天，低热卡渐进）" };
  if (icuDays <= 7) return { kcal: [17.5, 20] as const, protein: [1.0, 1.3] as const, phase: "过渡期（入科4–7天）" };
  return { kcal: [25, 30] as const, protein: [1.3, 2.0] as const, phase: "恢复期（入科>7天）" };
}

export interface NutritionInput {
  icuHours: number | null;
  route: "肠内" | "肠外" | "混合" | "未开始" | null;
  startHour: number | null;
  weightKg: number | null;
  /** 热量计重体重（肥胖校正后）；缺失回退实际体重，见 dosingWeight */
  dosingKg?: number | null;
  /** 蛋白计重体重（肥胖按理想体重）；缺失回退 dosingKg/实际体重 */
  proteinKg?: number | null;
  /** 非营养热量 kcal/24h（丙泊酚/葡萄糖/枸橼酸）；缺失为 null，总热量过度判定未知 */
  nonNutriKcal?: number | null;
  deliveredKcal24: number | null;
  deliveredProtein24: number | null;
  intolerance: string[] | null;
  feedingInterrupted: boolean | null;
  phosphate: number | null;
  potassium: number | null;
  magnesium: number | null;
  glucose: number | null;
}

/** 再喂养电解质低限（全站统一）：磷 <0.8 偏低、<0.65 高危（ESPEN）；
 * 钾 <3.5、镁 <0.7 偏低。nutritionChecks/磷趋势/风险分层共用，
 * 禁止各处自定阈值互相矛盾。 */
export const ELECTROLYTE_LOW = {
  phosphate: 0.8, phosphateSevere: 0.65, potassium: 3.5, magnesium: 0.7,
} as const;

/** 启动前电解质是否偏低：任一低于低限=true；全测且均不低=false；
 * 有缺失且已测不低=null（未知，不默认正常） */
export function electrolytesLowFlag(
  phosphate: number | null, potassium: number | null, magnesium: number | null,
): boolean | null {
  const pairs: [number | null, number][] = [
    [phosphate, ELECTROLYTE_LOW.phosphate],
    [potassium, ELECTROLYTE_LOW.potassium],
    [magnesium, ELECTROLYTE_LOW.magnesium],
  ];
  if (pairs.some(([v, low]) => pos(v) && v < low)) return true;
  if (pairs.some(([v]) => !pos(v))) return null;
  return false;
}

export interface NutritionAttainmentRates {
  kcalRate: number | null;
  proteinRate: number | null;
  kcalTarget: number | null;
  proteinTarget: number | null;
}

/**
 * 结构化达标率（未舍入 %）：AI/巡查/质控直接取数，
 * 禁止从核查文案正则反解析（文案改动即错、截断小数）。
 */
export function nutritionAttainmentRates(n: NutritionInput): NutritionAttainmentRates {
  const days = nonNeg(n.icuHours) ? Math.max(1, Math.ceil(n.icuHours / 24)) : null;
  const t = nutritionTargets(days);
  const rateOf = (delivered: number | null,
    perKg: readonly [number, number] | undefined, kg: number | null) => {
    if (!t || !perKg || !pos(kg) || !nonNeg(delivered)) {
      return { rate: null, target: null };
    }
    const target = ((perKg[0] + perKg[1]) / 2) * kg;
    return { rate: (delivered / target) * 100, target };
  };
  const kcal = rateOf(n.deliveredKcal24, t?.kcal, n.dosingKg ?? n.weightKg);
  const protein = rateOf(n.deliveredProtein24, t?.protein,
    n.proteinKg ?? n.dosingKg ?? n.weightKg);
  return {
    kcalRate: kcal.rate, proteinRate: protein.rate,
    kcalTarget: kcal.target, proteinTarget: protein.target,
  };
}

export function nutritionChecks(n: NutritionInput): RuleCheck[] {
  const checks: RuleCheck[] = [];
  const days = nonNeg(n.icuHours) ? Math.max(1, Math.ceil(n.icuHours / 24)) : null;
  // 启动时效：入科≥48h 未开始 = 延迟；未满 48h 提示窗口
  if (n.route === null) {
    checks.push({ label: "营养启动", level: "unknown", detail: "喂养途径未接入，无法判定启动时效" });
  } else if (n.route === "未开始") {
    checks.push(!nonNeg(n.icuHours)
      ? { label: "营养启动", level: "unknown", detail: "尚未开始但入科时长缺失或数据异常，启动时效未知（目标 24–48 小时内启动肠内营养）" }
      : n.icuHours >= 48
      ? { label: "营养启动", level: "danger", detail: `入科已 ${Math.round(n.icuHours)} 小时仍未开始营养支持（目标 24–48 小时内启动肠内营养）` }
      : { label: "营养启动", level: "warn", detail: "尚未开始，目标入科 24–48 小时内启动肠内营养" });
  } else {
    checks.push({ label: "营养启动", level: "ok", detail: `${n.route}营养已启动${nonNeg(n.startHour) ? `（入科后约 ${Math.round(n.startHour)} 小时）` : ""}` });
  }
  // 达标：目标区间中值作分母，判定用未舍入达标率；热量按计重（肥胖校正）体重、
  // 蛋白按蛋白计重（肥胖理想）体重；体重/给予量缺失或异常 = 未知不估算
  const t = nutritionTargets(days);
  const kcalKg = n.dosingKg ?? n.weightKg;
  const proteinKg = n.proteinKg ?? n.dosingKg ?? n.weightKg;
  const rateOf = (delivered: number | null, perKg: readonly [number, number] | undefined,
    kg: number | null) => {
    if (!t || !perKg || !pos(kg) || !nonNeg(delivered)) return null;
    const target = ((perKg[0] + perKg[1]) / 2) * kg;
    return { target, rate: (delivered / target) * 100 };
  };
  const attain = (label: string, delivered: number | null,
    perKg: readonly [number, number] | undefined, unit: string, kg: number | null, kgLabel: string) => {
    const r = rateOf(delivered, perKg, kg);
    if (!r || !t) {
      const bad = (kg !== null && !pos(kg)) || (delivered !== null && !nonNeg(delivered));
      checks.push({ label, level: "unknown",
        detail: bad ? "体重或实际给予量数据异常（非正/负值），达标率未知，请核实原始数据"
          : "体重或实际给予量缺失，达标率未知（不估算）" });
      return;
    }
    checks.push({
      label, level: r.rate > 110 ? "warn" : r.rate >= 80 ? "ok" : r.rate >= 60 ? "warn" : "danger",
      detail: `近24h给予 ${fmtNum(delivered!)} ${unit}，${t.phase}目标约 ${fmtNum(r.target)} ${unit}（${kgLabel} ${fmtNum(kg!)} kg），达标 ${fmt1(r.rate)}%${r.rate > 110 ? "，已超 110% 待复核" : ""}`,
    });
  };
  attain("热量达标", n.deliveredKcal24, t?.kcal, "kcal", kcalKg, "计重体重");
  attain("蛋白达标", n.deliveredProtein24, t?.protein, "g", proteinKg, "蛋白计重体重");
  // 总热量过度：营养达标与总热量（含非营养）过度分别呈现，结论不漏报。
  // 非营养缺失时：营养已超 110% 仍判过度；营养未超则未知（不能排除总热量过度）。
  {
    const r = rateOf(n.deliveredKcal24, t?.kcal, kcalKg);
    if (!r) {
      checks.push({ label: "总热量过度", level: "unknown", detail: "热量目标或给予量缺失/异常，总热量过度判定未知" });
    } else if (nonNeg(n.nonNutriKcal)) {
      const totalRate = ((n.deliveredKcal24! + n.nonNutriKcal) / r.target) * 100;
      checks.push(totalRate > 110
        ? { label: "总热量过度", level: "warn",
            detail: `总热量含非营养 ${fmtNum(n.nonNutriKcal)} kcal 后达标 ${fmt1(totalRate)}%（营养 ${fmt1(r.rate)}%），过度喂养待复核` }
        : { label: "总热量过度", level: "ok",
            detail: `总热量含非营养 ${fmtNum(n.nonNutriKcal)} kcal 后达标 ${fmt1(totalRate)}%（营养 ${fmt1(r.rate)}%），未达过度阈值（>110%）` });
    } else if (r.rate > 110) {
      checks.push({ label: "总热量过度", level: "warn",
        detail: `非营养热量缺失，但营养热量单独已达标 ${fmt1(r.rate)}% 超 110%，总热量必然过度，待复核` });
    } else {
      checks.push({ label: "总热量过度", level: "unknown",
        detail: `非营养热量缺失，营养达标 ${fmt1(r.rate)}% 不能排除总热量过度，判定未知` });
    }
  }
  // 不耐受：信号 + 中断关联才升级（源扫描器口径）
  if (n.intolerance === null) {
    checks.push({ label: "喂养耐受", level: "unknown", detail: "胃肠耐受记录未接入" });
  } else if (n.intolerance.length === 0) {
    checks.push({ label: "喂养耐受", level: "ok", detail: "近72h无不耐受信号记录" });
  } else {
    checks.push({
      label: "喂养耐受", level: n.feedingInterrupted ? "danger" : "warn",
      detail: `不耐受信号：${n.intolerance.join("、")}${n.feedingInterrupted === true ? "，且喂养已中断，需复核途径与速率" : n.feedingInterrupted === false ? "，喂养未中断，继续观察" : "，喂养是否中断未知，待核实"}`,
    });
  }
  // 再喂养：电解质缺失 = 未知，不判平稳
  const lows: string[] = [];
  if (pos(n.phosphate) && n.phosphate < ELECTROLYTE_LOW.phosphate) lows.push(`磷 ${n.phosphate} mmol/L`);
  if (pos(n.potassium) && n.potassium < ELECTROLYTE_LOW.potassium) lows.push(`钾 ${n.potassium} mmol/L`);
  if (pos(n.magnesium) && n.magnesium < ELECTROLYTE_LOW.magnesium) lows.push(`镁 ${n.magnesium} mmol/L`);
  const severePhosphate = pos(n.phosphate)
    && n.phosphate < ELECTROLYTE_LOW.phosphateSevere;
  const missingLy = [n.phosphate, n.potassium, n.magnesium].filter((v) => !pos(v)).length;
  checks.push(lows.length
    ? {
        label: "再喂养风险", level: severePhosphate ? "danger" : "warn",
        detail: `电解质偏低：${lows.join("、")}${severePhosphate ? "（磷低于 0.65 高危界值）" : ""}，核查补充与喂养递增速率`,
      }
    : missingLy > 0
      ? { label: "再喂养风险", level: "unknown", detail: "磷/钾/镁不全，无法判定再喂养风险（不默认平稳）" }
      : { label: "再喂养风险", level: "ok", detail: "磷/钾/镁均在低限以上" });
  if (n.glucose !== null && !pos(n.glucose)) {
    checks.push({ label: "血糖", level: "unknown", detail: "血糖数据异常（非正值），请核实原始数据" });
  } else if (n.glucose !== null) {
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
  /** 去甲肾上腺素剂量 µg/kg/min（单位已确认时才填）；低剂量 SBT 口径用 */
  vasopressorDoseUgKgMin?: number | null;
}

export type SbtStatus = "可进入初筛" | "暂不适合" | "待核实" | "未通气" | "未知";

export function sbtScreen(r: RespiratoryInput): { status: SbtStatus; checks: RuleCheck[] } {
  if (r.ventilated === null) return { status: "未知", checks: [{ label: "通气状态", level: "unknown", detail: "通气记录未接入" }] };
  if (!r.ventilated) return { status: "未通气", checks: [{ label: "通气状态", level: "ok", detail: "未记录有创机械通气" }] };
  const checks: RuleCheck[] = [];
  let fail = false, unverified = false;
  const gate = (label: string, value: number | null, ok: boolean, detail: string,
    missingFails: boolean, valid = true) => {
    if (value === null || !valid) {
      if (missingFails) fail = true; else unverified = true;
      checks.push({ label, level: "unknown",
        detail: `${label}${value === null ? "缺失" : "数据异常（超出合理范围）"}，${missingFails ? "不进入初筛" : "待核实"}` });
    } else {
      if (!ok) fail = true;
      checks.push({ label, level: ok ? "ok" : "warn", detail });
    }
  };
  gate("FiO₂", r.fio2, (r.fio2 ?? 999) <= 50, `FiO₂ ${r.fio2}%（初筛门槛 ≤50%）`, true, validFio2(r.fio2));
  gate("PEEP", r.peep, (r.peep ?? 999) <= 8, `PEEP ${r.peep} cmH₂O（门槛 ≤8）`, true, nonNeg(r.peep));
  gate("氧合指数", r.pfRatio, (r.pfRatio ?? 0) >= 150, `氧合指数 ${fmtNum(r.pfRatio ?? 0)} mmHg（门槛 ≥150）`, false, pos(r.pfRatio));
  gate("RASS", r.rass, r.rass !== null && r.rass >= -2 && r.rass <= 1, `RASS ${r.rass}（门槛 −2~+1）`, false,
    fin(r.rass) && Number.isInteger(r.rass) && r.rass >= -5 && r.rass <= 4);
  // 血管药口径：SBT 要求循环稳定——未用或低剂量去甲肾（≤0.1
  // µg/kg/min 且单位已确认）可进入初筛；剂量未知按暂不适合不放行，
  // 与肠内启动低剂量滋养口径（≤0.3）区分并明示。
  const dose = r.vasopressorDoseUgKgMin;
  if (r.onVasopressor === null && !nonNeg(dose)) {
    unverified = true;
    checks.push({ label: "循环", level: "unknown", detail: "血管活性药使用未核实" });
  } else if (nonNeg(dose)) {
    const lowDose = dose <= 0.1;
    if (!lowDose) fail = true;
    checks.push({
      label: "循环", level: lowDose ? "ok" : "warn",
      detail: lowDose
        ? `去甲肾上腺素低剂量 ${dose} µg/kg/min（≤0.1），循环相对稳定`
        : `去甲肾上腺素 ${dose} µg/kg/min（>0.1），循环未稳定暂不初筛`,
    });
  } else if (r.onVasopressor) {
    // 在用但剂量/单位未知：按暂不适合（不放行），核实低剂量后重评
    fail = true;
    checks.push({ label: "循环", level: "warn", detail: "升压药使用中但剂量/单位未核实，暂不初筛（核实去甲肾≤0.1 µg/kg/min 后可重评）" });
  } else {
    checks.push({ label: "循环", level: "ok", detail: "未使用血管活性药" });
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
export function nrs2002(raw: NrsInput): NrsResult {
  // 异常值按缺失处理：BMI/年龄非正、下降/摄入为负、严重程度超出 0–3
  const n: NrsInput = {
    age: fin(raw.age) && Number.isInteger(raw.age) && raw.age >= 0 && raw.age <= 130
      ? raw.age : null,
    bmi: pos(raw.bmi) && raw.bmi >= 10 && raw.bmi <= 80 ? raw.bmi : null,
    weightLossPct3m: nonNeg(raw.weightLossPct3m) && raw.weightLossPct3m <= 100
      ? raw.weightLossPct3m : null,
    intakePctNormal: nonNeg(raw.intakePctNormal) && raw.intakePctNormal <= 200
      ? raw.intakePctNormal : null,
    diseaseSeverity: fin(raw.diseaseSeverity) && Number.isInteger(raw.diseaseSeverity)
      && raw.diseaseSeverity >= 0 && raw.diseaseSeverity <= 3
      ? raw.diseaseSeverity : null,
  };
  const elements: RuleCheck[] = [];
  let impairment: number | null = null;
  if (n.bmi === null && n.weightLossPct3m === null && n.intakePctNormal === null) {
    elements.push({ label: "营养受损", level: "unknown", detail: "BMI/体重下降/摄入量均未接入，无法评分" });
  } else {
    impairment = 0;
    const reasons: string[] = [];
    if (n.bmi !== null) {
      if (n.bmi < 18.5) { impairment = Math.max(impairment, 3); reasons.push(`BMI ${fmt2(n.bmi)} <18.5`); }
      else reasons.push(`BMI ${fmt2(n.bmi)}`);
    }
    if (n.weightLossPct3m !== null) {
      const s = n.weightLossPct3m > 15 ? 3 : n.weightLossPct3m > 10 ? 2 : n.weightLossPct3m > 5 ? 1 : 0;
      impairment = Math.max(impairment, s);
      reasons.push(`近3月体重下降 ${n.weightLossPct3m}%`);
    }
    if (n.intakePctNormal !== null) {
      // NRS2002 原表：摄入 0–25% 计 3、25–60% 计 2、50–75% 计 1
      // （50–60% 重叠区取高分 2，与原表「取最高」口径一致）
      const s = n.intakePctNormal <= 25 ? 3 : n.intakePctNormal <= 60 ? 2 : n.intakePctNormal <= 75 ? 1 : 0;
      impairment = Math.max(impairment, s);
      reasons.push(`近1周摄入约正常需求 ${n.intakePctNormal}%`);
    }
    const missingElements = [
      n.bmi === null ? "BMI" : null,
      n.weightLossPct3m === null ? "体重下降" : null,
      n.intakePctNormal === null ? "摄入量" : null,
    ].filter(Boolean);
    const bmiBandNote = n.bmi !== null && n.bmi >= 18.5 && n.bmi <= 20.5
      ? "；BMI 18.5–20.5 伴一般状况差应计 2 分，该要素未接入" : "";
    elements.push({
      label: "营养受损",
      level: impairment >= 2 ? "warn" : missingElements.length && impairment < 3 ? "unknown" : "ok",
      detail: `${reasons.join("；")}，受损评分${missingElements.length && impairment < 3 ? "至少" : ""} ${impairment} 分`
        + `${missingElements.length ? `（${missingElements.join("/")}未接入，可能更高）` : ""}${bmiBandNote}`,
    });
    // 要素不全且未达满分：总分只能是下限，不给假分（待核实）
    if (missingElements.length && impairment < 3) impairment = null;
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
  const bmi = base.weightKg ? base.weightKg / ((heightCm / 100) ** 2) : null; // 未舍入，分档判定用原值
  const started = base.route !== "未开始" && base.route !== null;
  const dwDemo = dosingWeight(base.weightKg, heightCm);
  const dosingKg = dwDemo.dosingKg ?? base.weightKg;
  const proteinKg = dwDemo.proteinKg ?? dosingKg;
  const days: NutritionDay[] = [];
  const totalDays = Math.min(7, Math.max(1, Math.ceil((icuHours ?? 72) / 24)));
  for (let d = 1; d <= totalDays; d++) {
    const t = nutritionTargets(d)!;
    const ramp = started ? Math.min(1, 0.35 + d * 0.13 + hash(patientId + "d" + d) * 0.15) : 0;
    days.push({
      day: d,
      kcalTarget: dosingKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * dosingKg) : null,
      kcalDelivered: dosingKg ? Math.round(((t.kcal[0] + t.kcal[1]) / 2) * dosingKg * ramp) : null,
      proteinTarget: proteinKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * proteinKg) : null,
      proteinDelivered: proteinKg ? Math.round(((t.protein[0] + t.protein[1]) / 2) * proteinKg * Math.max(0, ramp - 0.07)) : null,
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

/** 再喂养磷下降评估：按 hour 排序，以序列首值作参照基线。
 * 无喂养前基线时首值只是参照，可能低估真实下降，结论中明示此局限，
 * 不以峰值冒充基线误判。分级用未舍入下降率；单点/异常值判未知。 */
export interface RefeedingAssessment {
  baseline: number; baselineHour: number; last: number; lastHour: number;
  dropPct: number; // 未舍入，负值表示上升
  grade: "重度下降" | "中度下降" | "轻度下降" | null;
  level: CheckLevel;
}
export function refeedingAssessment(
  phosphateSeries: { hour: number; value: number }[],
): RefeedingAssessment | null {
  const pts = phosphateSeries
    .filter((p) => fin(p.hour) && pos(p.value))
    .sort((a, b) => a.hour - b.hour);
  if (pts.length < 2) return null;
  const baseline = pts[0].value, last = pts[pts.length - 1].value;
  const dropPct = ((baseline - last) / baseline) * 100;
  // ASPEN 共识分级：下降 10–20% 轻、20–30% 中、>30% 重；ESPEN：磷 <0.65
  const grade = dropPct > 30 ? "重度下降" as const
    : dropPct >= 20 ? "中度下降" as const
    : dropPct >= 10 ? "轻度下降" as const : null;
  const level: CheckLevel = last < ELECTROLYTE_LOW.phosphateSevere || dropPct > 30
    ? "danger"
    : grade || last < ELECTROLYTE_LOW.phosphate ? "warn" : "ok";
  return { baseline, baselineHour: pts[0].hour, last, lastHour: pts[pts.length - 1].hour,
    dropPct, grade, level };
}
export function refeedingCheck(phosphateSeries: { hour: number; value: number }[]): RuleCheck {
  const a = refeedingAssessment(phosphateSeries);
  if (!a) {
    return { label: "磷趋势", level: "unknown", detail: "血磷序列不足 2 个有效点，下降幅度未知（不默认平稳）" };
  }
  const change = a.dropPct >= 0 ? `较首值下降 ${fmt1(a.dropPct)}%` : `较首值上升 ${fmt1(-a.dropPct)}%`;
  const basis = `以序列首值 ${a.baseline} mmol/L 为参照基线（无喂养前基线，可能低估下降）`;
  if (a.level === "danger") {
    return { label: "磷趋势", level: "danger",
      detail: `血磷 ${a.last} mmol/L，${change}${a.grade ? `（${a.grade}）` : "（低于 ESPEN 0.65 界值）"}，${basis}，核查再喂养综合征与补充` };
  }
  if (a.grade || a.last < ELECTROLYTE_LOW.phosphate) {
    return { label: "磷趋势", level: "warn",
      detail: `血磷 ${a.last} mmol/L${a.last < ELECTROLYTE_LOW.phosphate ? "（低于 0.8 低限）" : ""}，${change}${a.grade ? `（${a.grade}）` : ""}，${basis}，复查电解质与递增速率` };
  }
  return { label: "磷趋势", level: "ok", detail: `血磷 ${a.last} mmol/L，${change}，${basis}` };
}

export interface VentPoint {
  hour: number; fio2: number | null; peep: number | null;
  vtMl: number | null; pplat: number | null; driving: number | null;
  /** 气道峰压；数据源未接入时缺失，机械功只能给弹性分量下限估算 */
  ppeak?: number | null;
  pfRatio: number | null;
}
/**
 * DEMO 通气参数统一派生（工作台/呼吸页/AI 共用同一公式，禁止各处
 * 自定 Vt/PEEP 互相矛盾）：由氧合指数确定性派生，界面标演示。
 */
export function demoVentParams(pfRatio: number | null): {
  peep: number; vtMl: number; driving: number;
} {
  const pf = pfRatio ?? 260;
  const resp = Math.max(0, Math.min(1, (350 - pf) / 260));
  return {
    peep: Math.round(5 + resp * 8),
    vtMl: Math.round(430 - resp * 70),
    driving: Math.round(10 + resp * 7),
  };
}

/** DEMO 通气参数序列：由氧合序列确定性派生；真实模式不调用（参数未接入）。 */
export function demoVentSeries(
  patientId: string,
  series: { hour: number; fio2: number | null; pfRatio: number | null }[],
): VentPoint[] {
  return series.map((p, i) => {
    const base = demoVentParams(p.pfRatio);
    const driving = base.driving + Math.round(hash(patientId + "dp" + i) * 2);
    return {
      hour: p.hour, fio2: p.fio2, peep: base.peep,
      vtMl: base.vtMl,
      pplat: base.peep + driving, driving, pfRatio: p.pfRatio,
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
  add("意识", fin(r.gcs) && Number.isInteger(r.gcs) && r.gcs >= 3 && r.gcs <= 15 ? r.gcs : null, (r.gcs ?? 0) >= 13, `GCS ${r.gcs}（参考 ≥13，须能配合）`);
  add("体温", pos(r.temp) ? r.temp : null, (r.temp ?? 99) < 38.5, `体温 ${r.temp}℃（参考 <38.5℃）`);
  add("血红蛋白", pos(r.hgb) ? r.hgb : null, (r.hgb ?? 0) >= 70, `血红蛋白 ${r.hgb} g/L（参考 ≥70）`);
  add("咳嗽反射", r.cough, r.cough === "强", `咳嗽反射${r.cough}`);
  add("气道分泌物", r.secretions, r.secretions === "少", `分泌物${r.secretions}`);
  add("平均动脉压", pos(r.map) ? r.map : null, (r.map ?? 0) >= 65, `MAP ${r.map} mmHg（参考 ≥65）`);
  return checks;
}

export interface SbtFullAssessment {
  status: SbtStatus;
  screenStatus: SbtStatus;
  checks: RuleCheck[];
}

/**
 * SBT 全项结论：初筛门槛 + 全项核查合并判定，计算清单/流程/AI
 * 共用同一结论，禁止初筛过但全项未过时仍报「可进入初筛」。
 * 全项任一 warn → 暂不适合；任一 unknown → 待核实。
 */
export function sbtFullAssessment(r: SbtFullInput): SbtFullAssessment {
  const screen = sbtScreen(r);
  const checks = sbtFullChecks(r);
  if (screen.status === "未通气" || screen.status === "未知") {
    return { status: screen.status, screenStatus: screen.status, checks };
  }
  const status: SbtStatus = checks.some((c) => c.level === "warn" || c.level === "danger")
    ? "暂不适合"
    : checks.some((c) => c.level === "unknown") ? "待核实" : "可进入初筛";
  return { status, screenStatus: screen.status, checks };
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
    item("高龄", !nonNeg(r.age) ? null : r.age > 65, `年龄 ${r.age} 岁${(r.age ?? 0) > 65 ? "（>65，拔管失败风险因素）" : ""}`),
    item("通气时长", !nonNeg(r.ventHours) ? null : r.ventHours > 168,
      `已通气 ${r.ventHours === null ? "未知" : fmtNum(r.ventHours) + " 小时"}${(r.ventHours ?? 0) > 168 ? "（>7 天，风险因素）" : ""}`),
    item("咳嗽力量", r.cough === null ? null : r.cough === "弱", `咳嗽反射${r.cough ?? "未知"}`),
    item("分泌物量", r.secretions === null ? null : r.secretions === "多", `分泌物${r.secretions ?? "未知"}`),
    item("液体正平衡", !fin(r.fluidBalance24) ? null : r.fluidBalance24 > 1000,
      `近24h液体平衡 ${!fin(r.fluidBalance24) ? "未知" : fmtNum(r.fluidBalance24) + " mL"}${fin(r.fluidBalance24) && r.fluidBalance24 > 1000 ? "（正平衡明显，核查容量）" : ""}`),
    item("氧合储备", !pos(r.pfRatio) ? null : r.pfRatio < 200,
      `氧合指数 ${!pos(r.pfRatio) ? "未知" : fmtNum(r.pfRatio)}${pos(r.pfRatio) && r.pfRatio < 200 ? "（<200，储备不足）" : ""}`),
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
    item("气囊压", nonNeg(a.cuffPressure) ? a.cuffPressure : null,
      a.cuffPressure !== null && (a.cuffPressure < 20 || a.cuffPressure > 30) ? "warn" : "ok",
      `气囊压 ${a.cuffPressure} cmH₂O（参考 20–30）`),
    item("湿化方式", a.humidification, "ok", `${a.humidification}`),
    item("吸痰频次", nonNeg(a.suctionPerDay) ? a.suctionPerDay : null, (a.suctionPerDay ?? 0) >= 10 ? "warn" : "ok",
      `近24h吸痰约 ${a.suctionPerDay} 次${(a.suctionPerDay ?? 0) >= 10 ? "，分泌物偏多复核" : ""}`),
    item("痰液性状", a.sputum, /黄|绿|脓/.test(a.sputum ?? "") ? "warn" : "ok", `${a.sputum}`),
  ];
}

export interface MechanicalPowerEstimate {
  value: number; // J/min
  /** full=含峰压的完整估算；elastic-lower-bound=无峰压时弹性分量下限（低估） */
  kind: "full" | "elastic-lower-bound";
  label: string;
}
/**
 * 机械功估算（J/min，Gattinoni 简化式）：有气道峰压时用峰压
 * 0.098×RR×VT(L)×(Ppeak−0.5×驱动压)；无峰压时以平台压代入只含
 * 弹性+PEEP 分量、缺阻力分量，是下限估算必然低估，不得称完整机械功。
 * 观察性风险标记，无验证阈值，不作调参目标；异常输入返回 null。
 */
export function mechanicalPowerEstimate(rr: number | null, vtMl: number | null,
  pplat: number | null, driving: number | null,
  ppeak: number | null = null): MechanicalPowerEstimate | null {
  if (!pos(rr) || !pos(vtMl) || !pos(pplat) || !nonNeg(driving)) return null;
  if (ppeak !== null && (!pos(ppeak) || ppeak < pplat)) return null; // 峰压<平台压为数据异常
  const pressure = ppeak ?? pplat;
  const inner = pressure - 0.5 * driving;
  if (!(inner > 0)) return null;
  const value = Math.round(0.098 * rr * (vtMl / 1000) * inner * 10) / 10;
  return ppeak !== null
    ? { value, kind: "full", label: "机械功估算" }
    : { value, kind: "elastic-lower-bound", label: "机械功弹性分量下限估算（无峰压，低估）" };
}
/** 俯卧位评估核查（PROSEVA 口径）：只提示核查，不下医嘱。 */
export function proneCheck(pfRatio: number | null, fio2: number | null, peep: number | null): RuleCheck {
  if (!pos(pfRatio) || !validFio2(fio2)) {
    return { label: "俯卧位评估", level: "unknown", detail: "氧合指数/FiO₂ 缺失或数据异常，无法核查" };
  }
  if (peep !== null && !nonNeg(peep)) {
    return { label: "俯卧位评估", level: "unknown", detail: "PEEP 数据异常（负值），俯卧位条件待核实" };
  }
  if (pfRatio < 150 && fio2 >= 60) {
    if (peep === null) {
      return { label: "俯卧位评估", level: "unknown",
        detail: `氧合指数 ${fmtNum(pfRatio)}、FiO₂ ${fmtNum(fio2)}% 已达氧合条件，但 PEEP 未知（条件须 PEEP ≥5 cmH₂O），待核实后评估` };
    }
    if (peep >= 5) {
      return { label: "俯卧位评估", level: "warn",
        detail: `氧合指数 ${fmtNum(pfRatio)}、FiO₂ ${fmtNum(fio2)}%、PEEP ${fmtNum(peep)} cmH₂O，达重度 ARDS 俯卧位评估条件（PROSEVA），请医生评估禁忌与时机` };
    }
  }
  return { label: "俯卧位评估", level: "ok",
    detail: `未达俯卧位评估条件（氧合指数 <150 且 FiO₂ ≥60% 且 PEEP ≥5 cmH₂O；当前氧合 ${fmtNum(pfRatio)}、FiO₂ ${fmtNum(fio2)}%、PEEP ${peep === null ? "未知" : fmtNum(peep)}）` };
}

/* ---------- 重症营养完整管理补齐（2026-12-28 指南调研第二轮） ----------
 * 依据 ESPEN 2023、ASPEN/SCCM、中国急诊危重症肠内营养共识 2022、
 * 中国重症肠外营养共识 2024。规则只提示核查，不开处方、不调速率；
 * 结构化数据未接入项一律未知，不编造。 */

export interface DosingWeight {
  bmi: number | null; // 未舍入原值，分档判定用原值、显示再格式化
  idealKg: number | null;
  /** 热量计重体重：肥胖校正体重，其余实际（干）体重；身高缺失暂按实际体重待核实 */
  dosingKg: number | null;
  /** 蛋白计重体重：肥胖按理想体重，其余同 dosingKg */
  proteinKg: number | null;
  basis: string;
}

/** Devine 理想体重：男 50、女 45.5 kg 起，身高每超过 152.4 cm 加 2.3 kg/2.54 cm。 */
export function idealBodyWeightDevine(sex: "男" | "女" | null, heightCm: number | null): number | null {
  if (sex === null || !pos(heightCm)) return null;
  const base = sex === "男" ? 50 : 45.5;
  const ideal = Math.round((base + 2.3 * ((heightCm - 152.4) / 2.54)) * 10) / 10;
  return ideal > 0 ? ideal : null;
}

/**
 * 计重体重 BMI 分档（BMI 用未舍入值判定）：BMI<30 按实际（干）体重；
 * BMI≥30 热量按校正体重 = 理想 + 0.4×（实际−理想）、蛋白按理想体重，
 * 避免按实际体重过度喂养。性别缺失时理想体重以 BMI 22 法估算并明示。
 * 身高缺失/异常：热量与蛋白暂按实际体重并明示待核实（肥胖时可能高估）；
 * 体重非正/缺失：计重未知，不出负值。
 */
export function dosingWeight(
  weightKg: number | null, heightCm: number | null, sex: "男" | "女" | null = null,
): DosingWeight {
  if (!pos(weightKg)) {
    return { bmi: null, idealKg: null, dosingKg: null, proteinKg: null,
      basis: weightKg === null ? "体重缺失，计重体重未知（水肿/液体潴留时用干体重）"
        : "体重数据异常（非正值），计重体重未知，请核实原始数据" };
  }
  if (!pos(heightCm) || heightCm < 80 || heightCm > 250 || weightKg > 400) {
    return { bmi: null, idealKg: null, dosingKg: weightKg, proteinKg: weightKg,
      basis: `身高/体重${heightCm === null ? "缺失" : "数据异常（超出合理范围）"}，热量与蛋白暂按实际体重 ${fmtNum(weightKg)} kg 计重，待核实后按 BMI 分档修正（肥胖时可能高估）` };
  }
  const h = heightCm / 100;
  const bmi = weightKg / (h * h);
  const devine = idealBodyWeightDevine(sex, heightCm);
  const idealKg = devine ?? Math.round(22 * h * h * 10) / 10;
  const idealNote = devine === null ? "（性别缺失，理想体重按 BMI 22 估算）" : "";
  if (bmi >= 30) {
    const adj = Math.round((idealKg + 0.4 * (weightKg - idealKg)) * 10) / 10;
    return { bmi, idealKg, dosingKg: adj, proteinKg: idealKg,
      basis: `BMI ${fmt2(bmi)} ≥30 肥胖，热量计重=校正体重 ${adj} kg、蛋白计重=理想体重 ${idealKg} kg${idealNote}` };
  }
  return { bmi, idealKg, dosingKg: weightKg, proteinKg: weightKg,
    basis: `BMI ${fmt2(bmi)} ${bmi < 18.5 ? "<18.5 消瘦" : "18.5–<30"}，热量与蛋白计重=实际（干）体重 ${fmtNum(weightKg)} kg（理想 ${idealKg} kg${idealNote}）` };
}

export interface CumulativeGap {
  kcalDeficit: number | null; proteinDeficit: number | null;
  kcalPct: number | null; proteinPct: number | null;
  /** 热量/蛋白各自数据齐全（目标>0 且给予≥0）的有效天数，分别计算 */
  kcalDays: number; proteinDays: number;
  /** 兼容旧字段 = kcalDays；新代码用 kcalDays/proteinDays */
  days: number;
}
/**
 * 累计缺口：热量与蛋白分别按各自数据齐全日累加，缺失/异常日不按 0 计入
 * 也不拖累另一项；某项无有效日则该项未知。早期低热卡目标已含分期。
 */
export function cumulativeGap(days: NutritionDay[]): CumulativeGap {
  const side = (target: (d: NutritionDay) => number | null,
    delivered: (d: NutritionDay) => number | null) => {
    const valid = days.filter((d) => pos(target(d)) && nonNeg(delivered(d)));
    if (!valid.length) return { deficit: null, pct: null, days: 0 };
    const t = valid.reduce((a, d) => a + target(d)!, 0);
    const got = valid.reduce((a, d) => a + delivered(d)!, 0);
    return { deficit: Math.round((t - got) * 10) / 10,
      pct: Math.round((got / t) * 10000) / 100, days: valid.length };
  };
  const kcal = side((d) => d.kcalTarget, (d) => d.kcalDelivered);
  const protein = side((d) => d.proteinTarget, (d) => d.proteinDelivered);
  return {
    kcalDeficit: kcal.deficit, proteinDeficit: protein.deficit,
    kcalPct: kcal.pct, proteinPct: protein.pct,
    kcalDays: kcal.days, proteinDays: protein.days, days: kcal.days,
  };
}

/** 非营养热量换算系数：丙泊酚 1%（10% 脂肪乳载体）1.1 kcal/mL；
 *  静脉葡萄糖（一水合物）3.4 kcal/g；枸橼酸 0.59 kcal/mmol。 */
export const NON_NUTRI_COEF = { propofolKcalMl: 1.1, dextroseKcalG: 3.4, citrateKcalMmol: 0.59 } as const;

/** 非营养热量 kcal/24h；任一来源未知返回 null 不低估。 */
export function nonNutritionalKcal(det: Pick<NutritionDetail,
  "propofolMlH" | "dextroseG24" | "citrateMmol24">): number | null {
  if (!nonNeg(det.propofolMlH) || !nonNeg(det.dextroseG24) || !nonNeg(det.citrateMmol24)) return null;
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
  if (!pos(r.map)) {
    checks.push({ label: "血流动力学", level: "unknown", detail: "平均动脉压缺失或数据异常，启动门控待核实" });
  } else if (r.map < 65) {
    checks.push({ label: "血流动力学", level: "danger", detail: `平均动脉压 ${fmtNum(r.map)} mmHg <65，休克未控制，未启动者暂缓、已启动者低剂量并警惕肠缺血` });
  } else {
    checks.push({ label: "血流动力学", level: "ok", detail: `平均动脉压 ${fmtNum(r.map)} mmHg ≥65` });
  }
  if (nonNeg(r.vasopressorDose)) {
    checks.push(r.vasopressorDose > 0.3
      ? { label: "血管活性药", level: "warn", detail: `去甲肾上腺素约 ${r.vasopressorDose} µg/kg/min 剂量较高，肠内宜低剂量并警惕肠缺血` }
      : { label: "血管活性药", level: "ok", detail: `去甲肾上腺素约 ${r.vasopressorDose} µg/kg/min，减量中可滋养型启动` });
  } else if (r.onVasopressor === null) {
    checks.push({ label: "血管活性药", level: "unknown", detail: "血管活性药剂量未接入，待核实" });
  } else {
    checks.push({ label: "血管活性药", level: r.onVasopressor ? "warn" : "ok",
      detail: r.onVasopressor ? "血管活性药使用中（剂量未接入），低剂量启动并观察耐受" : "未使用血管活性药" });
  }
  checks.push(!nonNeg(r.lactate)
    ? { label: "灌注", level: "unknown", detail: "乳酸缺失或数据异常，灌注待核实" }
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
  attainmentPct: number | null; // 热量达标 %（未舍入）
  nrsScore: number | null;
  parenteralPct: number | null;
}
/** 肠外/补充性肠外时机（中国重症肠外共识 2024 / ESPEN / ASPEN）：只提示评估。 */
export function pnDecisionCheck(r: PnDecisionInput): RuleCheck {
  const label = "肠外营养时机";
  if (r.route === null || !pos(r.icuDays)) {
    return { label, level: "unknown", detail: "途径或入科天数未接入，无法判定肠外时机" };
  }
  const attainment = nonNeg(r.attainmentPct) ? r.attainmentPct : null;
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
  if (r.route === "肠外") {
    if (attainment === null) {
      return { label, level: "unknown", detail: "全肠外营养但达标率未知，减停/过渡时机待核实" };
    }
    return attainment >= 80
      ? { label, level: "warn", detail: `全肠外营养给予达标 ${fmt1(attainment)}%，核查肠内恢复条件与逐步减停肠外防过度喂养` }
      : { label, level: "warn", detail: `全肠外营养给予达标仅 ${fmt1(attainment)}%，核查肠外处方量与肠内恢复条件` };
  }
  const pnPct = nonNeg(r.parenteralPct) && r.parenteralPct <= 100 ? r.parenteralPct : null;
  if (pnPct !== null && pnPct > 0 && attainment !== null && attainment >= 80) {
    return { label, level: "warn", detail: `肠内已达标 ${fmt1(attainment!)}% 且仍含肠外 ${pnPct}%，核查逐步减停肠外防过度喂养` };
  }
  if (r.icuDays >= 7 && attainment !== null && attainment < 60) {
    return { label, level: "warn", detail: `入科 ${r.icuDays} 天肠内达标仅 ${fmt1(attainment!)}%（<60%），评估补充性肠外` };
  }
  if (attainment === null) {
    return { label, level: "unknown", detail: "达标率未知，补充性肠外时机待核实" };
  }
  return { label, level: "ok", detail: `肠内达标 ${fmt1(attainment)}%，暂无补充性肠外指征信号` };
}

/** 不耐受处理路径：按信号触发阶梯核查（床头/促动力/幽门后/腹泻处理），不下医嘱。 */
export function intolerancePathwayChecks(
  tolerance: ToleranceRecord[] | null,
  interruptions: { reason: string; hours: number }[] | null,
): RuleCheck[] {
  if (tolerance === null || tolerance.length === 0) {
    // 空数组=无耐受记录（未记录），不等于记录为无不耐受
    return [{ label: "不耐受路径", level: "unknown",
      detail: tolerance === null
        ? "耐受记录未接入，处理路径待核实"
        : "无耐受记录（空记录不等于无不耐受），处理路径待核实" }];
  }
  const grvKnown = tolerance.some((t) => nonNeg(t.gastricResidualMl));
  const maxGrv = Math.max(0, ...tolerance.map((t) => nonNeg(t.gastricResidualMl) ? t.gastricResidualMl : 0));
  const vomiting = tolerance.some((t) => t.vomiting);
  const bloating = tolerance.some((t) => t.bloating);
  const diarrheaKnown = tolerance.some((t) => nonNeg(t.diarrheaStools));
  const diarrhea = Math.max(0, ...tolerance.map((t) => nonNeg(t.diarrheaStools) ? t.diarrheaStools : 0));
  const interruptedH = interruptions?.reduce((a, x) => a + (nonNeg(x.hours) ? x.hours : 0), 0) ?? null;
  const checks: RuleCheck[] = [];
  checks.push(maxGrv > 500 || vomiting
    ? { label: "胃排空", level: "warn", detail: `胃残余最高 ${maxGrv} mL${vomiting ? "伴呕吐" : ""}，核查促胃肠动力药、镇静镇痛与血糖电解质，持续不耐受评估幽门后喂养` }
    : !grvKnown && !tolerance.some((t) => t.vomiting === false)
      ? { label: "胃排空", level: "unknown", detail: "胃残余与呕吐均未记录，胃排空待核实" }
      : { label: "胃排空", level: "ok", detail: grvKnown ? `胃残余最高 ${maxGrv} mL（≤500 不单独停喂）` : "无呕吐记录，胃残余未记录" });
  checks.push(bloating
    ? { label: "腹胀", level: "warn", detail: "腹胀记录，核查腹腔压力、便秘与喂养速率递增节奏" }
    : tolerance.some((t) => t.bloating === false)
      ? { label: "腹胀", level: "ok", detail: "记录无腹胀" }
      : { label: "腹胀", level: "unknown", detail: "腹胀未记录，待核实" });
  checks.push(diarrhea >= 3
    ? { label: "腹泻", level: "warn", detail: `腹泻最多 ${diarrhea} 次/日，核查抗生素、渗透压负荷与艰难梭菌，评估可溶性纤维` }
    : diarrheaKnown
      ? { label: "腹泻", level: "ok", detail: `腹泻最多 ${diarrhea} 次/日` }
      : { label: "腹泻", level: "unknown", detail: "腹泻次数未记录，待核实" });
  checks.push({ label: "误吸预防", level: "unknown", detail: "床头抬高 30–45°、管路位置确认无结构化记录，床旁核实" });
  if (interruptions === null) {
    checks.push({ label: "中断补偿", level: "unknown", detail: "喂养中断记录未接入，中断时长未知" });
  } else if (interruptedH !== null) {
    checks.push(interruptedH >= 6
      ? { label: "中断补偿", level: "warn", detail: `近24h中断 ${interruptedH} 小时，核查容量导向补足（不单次大剂量追赶）` }
      : { label: "中断补偿", level: "ok",
          detail: interruptions.length === 0
            ? "记录无喂养中断" : `近24h中断 ${interruptedH} 小时` });
  }
  return checks;
}

/** 再喂养风险分层（启动前）：要素不全待核实；高危提示低热量启动+硫胺素核查。 */
export function refeedingRiskCheck(n: NrsInput, electrolytesLow: boolean | null): RuleCheck {
  const label = "再喂养风险分层";
  const factors: string[] = [];
  if (pos(n.bmi) && n.bmi < 16) factors.push(`BMI ${fmt2(n.bmi)} <16`);
  if (nonNeg(n.weightLossPct3m) && n.weightLossPct3m <= 100 && n.weightLossPct3m > 15) factors.push(`体重下降 ${n.weightLossPct3m}%`);
  if (nonNeg(n.intakePctNormal) && n.intakePctNormal <= 200 && n.intakePctNormal <= 25) factors.push("摄入极少");
  if (electrolytesLow) factors.push("启动前电解质偏低");
  const known = [
    pos(n.bmi) && n.bmi >= 10 && n.bmi <= 80,
    nonNeg(n.weightLossPct3m) && n.weightLossPct3m <= 100,
    nonNeg(n.intakePctNormal) && n.intakePctNormal <= 200,
  ].filter(Boolean).length;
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
  if (pos(r.pfRatio) && r.pfRatio <= 300) {
    checks.push({ label: "ARDS/低氧", level: "warn", detail: `氧合指数 ${fmtNum(r.pfRatio)}（柏林分级 ≤300），避免过度喂养增二氧化碳负荷，液体与能量密度一并核查` });
  }
  if (r.onRrt) {
    checks.push({ label: "CRRT", level: "warn", detail: "CRRT 氨基酸与微量营养素丢失，蛋白目标上调（约 1.5–1.7 g/kg/d）并核查枸橼酸热量与磷镁补充" });
  } else if (pos(r.creatinineMgDl) && r.creatinineMgDl >= 2) {
    checks.push({ label: "AKI", level: "warn", detail: `肌酐 ${r.creatinineMgDl} mg/dL，不因 AKI 限制蛋白，渐进约 1.0–1.3 g/kg/d 并监测尿素与电解质` });
  }
  if (/肝衰|肝硬化|肝功能衰竭/.test(dx) || (pos(r.bilirubinMgDl) && r.bilirubinMgDl >= 6)) {
    checks.push({ label: "肝功能不全", level: "warn", detail: "不常规限制蛋白（约 1.2–1.5 g/kg/d），肝性脑病核查支链氨基酸与夜间加餐" });
  }
  if (pos(r.bmi) && r.bmi >= 30) {
    checks.push({ label: "肥胖", level: "warn", detail: `BMI ${fmt2(r.bmi)}，低热卡高蛋白：能量按校正体重、蛋白按理想体重，避免实际体重全量喂养` });
  }
  if (nonNeg(r.age) && r.age >= 80) {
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
  /** 48h 启动率分母：已启动且启动时刻已知 + 未启动且入科≥48h（逾期未启动计失败） */
  startedWithin48Denominator: number;
  startedWithin48Numerator: number;
  attainment80Pct: number | null; intolerancePct: number | null;
  parenteralPct: number | null;
}
/** 全科营养质控汇总：分母只含可判定者，未知不计入也不冒充达标。
 * 热量达标与详情页同一计重口径：优先 dosingKg（肥胖校正），缺失回退实际体重；
 * 调用方须为每人注入 dosingKg/proteinKg（见页面总览），不得只传实际体重。 */
export function nutritionQcSummary(inputs: NutritionInput[]): NutritionQc {
  const pct = (num: number, den: number) => den ? Math.round((num / den) * 1000) / 10 : null;
  // 48h 启动率分母：逾期未启动（入科≥48h 仍未开始）是失败样本必须进
  // 分母；未满 48h 未启动尚未到期不进；已启动但启动时刻未知不可判定不进
  const startDenominator = inputs.filter((n) =>
    (n.route !== null && n.route !== "未开始" && nonNeg(n.startHour))
    || (n.route === "未开始" && nonNeg(n.icuHours) && n.icuHours >= 48));
  const startNumerator = startDenominator.filter((n) =>
    n.route !== "未开始" && (n.startHour ?? 999) <= 48).length;
  const attainKnown = inputs.filter((n) => pos(n.dosingKg ?? n.weightKg)
    && nonNeg(n.deliveredKcal24) && nonNeg(n.icuHours));
  const attain80 = attainKnown.filter((n) => {
    const t = nutritionTargets(Math.max(1, Math.ceil((n.icuHours ?? 24) / 24)))!;
    const target = ((t.kcal[0] + t.kcal[1]) / 2) * (n.dosingKg ?? n.weightKg)!;
    return (n.deliveredKcal24 ?? 0) / target >= 0.8; // 未舍入判定
  }).length;
  const tolKnown = inputs.filter((n) => n.intolerance !== null);
  const routeKnown = inputs.filter((n) => n.route !== null);
  return {
    total: inputs.length,
    startedWithin48Pct: pct(startNumerator, startDenominator.length),
    startedWithin48Denominator: startDenominator.length,
    startedWithin48Numerator: startNumerator,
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
  // 异常值（超生理/量表范围、小数计数）按缺失处理，不给假分
  const ranges: Record<string, [number, number]> = {
    "年龄": [0, 130], "APACHE II": [0, 71], "SOFA": [0, 24],
    "合并症数": [0, 100], "入ICU前住院天数": [0, 3650],
  };
  const part = (label: string, band: string, value: number | null,
    score: (v: number) => number) => {
    const [lo, hi] = ranges[label];
    const valid = fin(value) && Number.isInteger(value) && value >= lo && value <= hi;
    return {
      label, band, value: valid ? value : null,
      points: valid ? score(value) : null,
    };
  };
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
  const heightMissing = !pos(c.heightCm) && pos(c.weightKg);
  const provisional = heightMissing ? "（身高缺失，暂按实际体重待核实）" : "";
  // 目标保留未舍入值供达标/过度判定，显示再取整，避免代入与结果不一致
  const targetKcal = t && dw.dosingKg !== null
    ? ((t.kcal[0] + t.kcal[1]) / 2) * dw.dosingKg : null;
  const targetProtein = t && dw.proteinKg !== null
    ? ((t.protein[0] + t.protein[1]) / 2) * dw.proteinKg : null;
  const nonNutri = nonNutritionalKcal(c);
  const deliveredKcal = nonNeg(c.deliveredKcal24) ? c.deliveredKcal24 : null;
  const totalKcal = deliveredKcal !== null && nonNutri !== null
    ? deliveredKcal + nonNutri : null;
  const nutriRate = deliveredKcal !== null && targetKcal !== null
    ? (deliveredKcal / targetKcal) * 100 : null;

  rows.push({
    item: "BMI",
    formula: "BMI = 实际体重(kg) ÷ 身高(m)²（分档判定用未舍入值）",
    substitution: pos(c.weightKg) && pos(c.heightCm)
      ? `${fmtNum(c.weightKg)} ÷ (${c.heightCm / 100})²`
      : miss(c.weightKg !== null && !pos(c.weightKg) ? "体重（数据异常）"
        : c.heightCm !== null && !pos(c.heightCm) ? "身高（数据异常）" : "体重/身高"),
    result: dw.bmi === null ? "未知" : `${fmt2(dw.bmi)} kg/m²`,
    source: "通用定义；分档见计重体重",
  });
  rows.push({
    item: "理想体重（Devine）",
    formula: "男 = 50 + 2.3×(身高cm−152.4)÷2.54；女 = 45.5 + 2.3×(身高cm−152.4)÷2.54",
    substitution: c.sex !== null && pos(c.heightCm)
      ? `${c.sex === "男" ? 50 : 45.5} + 2.3×(${c.heightCm}−152.4)÷2.54`
      : !pos(c.heightCm) ? miss("身高")
      : miss("性别") + "（以 22×身高(m)² 估算并明示）",
    result: dw.idealKg === null ? "未知" : `${dw.idealKg} kg`,
    source: "Devine 公式；ESPEN 肥胖蛋白按理想体重",
  });
  rows.push({
    item: "计重体重（BMI 分档）",
    formula: "BMI<30：热量与蛋白计重=实际（干）体重；BMI≥30 肥胖：热量计重=校正体重=理想+0.4×(实际−理想)，蛋白计重=理想体重；身高缺失暂按实际体重待核实",
    substitution: dw.dosingKg === null ? miss(pos(c.weightKg) ? "计重体重" : "体重")
      : heightMissing ? `身高缺失，暂按实际体重 ${fmtNum(c.weightKg!)} kg（待核实）`
      : dw.bmi !== null && dw.bmi >= 30
        ? `热量 ${dw.idealKg} + 0.4×(${fmtNum(c.weightKg!)}−${dw.idealKg})；蛋白取理想 ${dw.idealKg} kg`
        : `BMI ${fmt2(dw.bmi!)} <30，取实际体重 ${fmtNum(c.weightKg!)} kg`,
    result: dw.dosingKg === null ? "未知"
      : `热量 ${fmtNum(dw.dosingKg)} kg、蛋白 ${fmtNum(dw.proteinKg!)} kg${provisional}`,
    source: "ESPEN 2023 / ASPEN：肥胖低热卡、校正体重计能量、理想体重计蛋白",
  });
  rows.push({
    item: "热量目标（分期）",
    formula: "目标 kcal/d = 分期 kcal/kg/d 区间中值 × 热量计重体重（肥胖校正体重）。早期(入科≤3天) 10–20、急性后期(4–7天) 17.5–20、恢复期(>7天) 25–30 kcal/kg/d",
    substitution: t && dw.dosingKg !== null
      ? `${t.phase}：(${t.kcal[0]}+${t.kcal[1]})÷2 × ${fmtNum(dw.dosingKg)} kg${provisional}`
      : miss(!t ? "入科天数" : "计重体重"),
    result: targetKcal === null ? "未知" : `约 ${fmtNum(targetKcal)} kcal/d`,
    source: "ESPEN 2023：早期≤70%能量消耗渐进、3天后80–100%，无间接测热体重法20–25、恢复期25–30",
  });
  rows.push({
    item: "蛋白目标（分期）",
    formula: "目标 g/d = 分期 g/kg/d 区间中值 × 蛋白计重体重（肥胖按理想体重）。早期 0.8–1.2、急性后期 1.0–1.3、恢复期 1.3–2.0 g/kg/d",
    substitution: t && dw.proteinKg !== null
      ? `${t.phase}：(${t.protein[0]}+${t.protein[1]})÷2 × ${fmtNum(dw.proteinKg)} kg${dw.bmi !== null && dw.bmi >= 30 ? "（理想体重）" : provisional}`
      : miss(!t ? "入科天数" : "蛋白计重体重"),
    result: targetProtein === null ? "未知" : `约 ${fmtNum(targetProtein)} g/d`,
    source: "ESPEN 2023 渐进至约1.3 g/kg/d；ASPEN 1.2–2.0，≥2.2 无获益",
  });
  const attainRow = (item: string, delivered: number | null, target: number | null, unit: string): CalcRow => {
    const ok = nonNeg(delivered) && target !== null;
    const rate = ok ? (delivered / target) * 100 : null;
    return {
      item,
      formula: `达标率 = 近24h实际给予(${unit}) ÷ 分期目标(${unit}) × 100%（判定用未舍入值）`,
      substitution: ok ? `${fmtNum(delivered)} ÷ ${fmtNum(target)} × 100%`
        : miss(delivered !== null && !nonNeg(delivered) ? "实际给予量（数据异常）"
          : delivered === null ? "实际给予量" : "目标"),
      result: rate === null ? "未知"
        : `${fmt1(rate)}%（${rate > 110 ? "过度" : rate >= 80 ? "达标" : rate >= 60 ? "不足" : "严重不足"}；80–110% 达标，60–<80% 不足，<60% 严重不足，>110% 过度）`,
      source: "ESPEN 2023 达标区间；早期分期目标已含低热卡，不误读",
    };
  };
  rows.push(attainRow("热量达标率", c.deliveredKcal24, targetKcal, "kcal"));
  rows.push(attainRow("蛋白达标率", c.deliveredProtein24, targetProtein, "g"));

  const gap = cumulativeGap(c.days);
  const expr = (target: (d: NutritionDay) => number | null,
    delivered: (d: NutritionDay) => number | null) => c.days
    .filter((d) => pos(target(d)) && nonNeg(delivered(d)))
    .map((d) => `(${fmtNum(target(d)!)}−${fmtNum(delivered(d)!)})`).join("+");
  const kcalExpr = expr((d) => d.kcalTarget, (d) => d.kcalDelivered);
  const proteinExpr = expr((d) => d.proteinTarget, (d) => d.proteinDelivered);
  rows.push({
    item: "累计缺口",
    formula: "累计缺口 = Σ逐日(当日分期目标 − 当日实际给予)；热量与蛋白分别按各自数据齐全日累加，缺失日不按 0；累计达标率 = Σ给予 ÷ Σ目标 × 100%",
    substitution: kcalExpr || proteinExpr
      ? [kcalExpr ? `热量（有效 ${gap.kcalDays} 天）${kcalExpr}` : "热量无有效日",
         proteinExpr ? `蛋白（有效 ${gap.proteinDays} 天）${proteinExpr}` : "蛋白无有效日"].join("；")
      : miss("逐日目标/给予量"),
    result: gap.kcalDeficit === null && gap.proteinDeficit === null ? "未知"
      : [gap.kcalDeficit === null ? "热量未知（无有效日）"
          : `热量有效 ${gap.kcalDays} 天缺口 ${fmtNum(gap.kcalDeficit)} kcal（累计达标 ${gap.kcalPct}%）`,
         gap.proteinDeficit === null ? "蛋白未知（无有效日）"
          : `蛋白有效 ${gap.proteinDays} 天缺口 ${fmtNum(gap.proteinDeficit)} g（累计达标 ${gap.proteinPct}%）`].join("、"),
    source: "ESPEN 2023 每日监测达标与累计缺口；负值即累计超目标",
  });
  rows.push({
    item: "非营养热量",
    formula: "丙泊酚1% 1.1 kcal/mL×mL/h×24h + 静脉葡萄糖 3.4 kcal/g×g/d + 枸橼酸 0.59 kcal/mmol×mmol/d",
    substitution: nonNutri !== null
      ? `${c.propofolMlH}×24×1.1 + ${c.dextroseG24}×3.4 + ${c.citrateMmol24}×0.59`
      : miss("丙泊酚/葡萄糖/枸橼酸任一来源（缺失或负值异常）"),
    result: nonNutri === null ? "未知（总热量可能低估）" : `${nonNutri} kcal/d，计入总热量`,
    source: "ESPEN 2023 非营养热量计入总量防过度喂养",
  });
  rows.push({
    item: "过度喂养判定",
    formula: "总热量 = 营养给予 + 非营养热量；总热量 ÷ 分期目标 >110%（未舍入）判过度喂养待复核。非营养缺失时营养单独已超 110% 仍判过度，未超则未知不能排除",
    substitution: totalKcal !== null && targetKcal !== null
      ? `(${fmtNum(deliveredKcal!)}+${nonNutri}) ÷ ${fmtNum(targetKcal)} × 100%`
      : nutriRate !== null
        ? `营养 ${fmtNum(deliveredKcal!)} ÷ ${fmtNum(targetKcal!)} × 100% = ${fmt1(nutriRate)}%，非营养热量缺失，总热量 ≥ 营养热量`
        : miss(targetKcal === null ? "目标" : "给予量"),
    result: totalKcal !== null && targetKcal !== null
      ? `总热量 ${fmt1((totalKcal / targetKcal) * 100)}%（营养 ${fmt1(nutriRate!)}%），${totalKcal / targetKcal > 1.1 ? "过度喂养待复核" : "未达过度喂养阈值"}`
      : nutriRate !== null && nutriRate > 110
        ? `营养单独 ${fmt1(nutriRate)}% 已超 110%，总热量必然过度，过度喂养待复核`
        : nutriRate !== null ? "未知（非营养缺失，不能排除总热量过度）" : "未知",
    source: "ESPEN 2023 避免过度喂养；本页阈值 >110% 目标",
  });

  const nrs = nrs2002(c.nrs);
  const impParts: string[] = [];
  if (pos(c.nrs.bmi)) impParts.push(`BMI ${fmt2(c.nrs.bmi)}${c.nrs.bmi < 18.5 ? "<18.5→3分" : "→0分"}`);
  if (nonNeg(c.nrs.weightLossPct3m)) {
    const v = c.nrs.weightLossPct3m;
    impParts.push(`近3月体重下降 ${v}%→${v > 15 ? 3 : v > 10 ? 2 : v > 5 ? 1 : 0}分`);
  }
  if (nonNeg(c.nrs.intakePctNormal)) {
    const v = c.nrs.intakePctNormal;
    impParts.push(`近1周摄入 ${v}%→${v <= 25 ? 3 : v <= 60 ? 2 : v <= 75 ? 1 : 0}分`);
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

  const a = refeedingAssessment(c.phosphateSeries);
  rows.push({
    item: "再喂养磷下降",
    formula: "下降% = (序列首值 − 最新血磷) ÷ 首值 × 100%（按时间排序，判定用未舍入值）；10%≤下降<20% 轻、20%≤下降≤30% 中、>30% 重；血磷 <0.8 偏低、<0.65 高危。无喂养前基线时首值仅作参照，可能低估下降",
    substitution: a ? `(${a.baseline}−${a.last}) ÷ ${a.baseline} × 100%（首值作参照基线，非喂养前基线）`
      : miss("血磷序列（有效点不足 2 个）"),
    result: !a ? "未知（不默认平稳）"
      : a.dropPct >= 0
        ? `下降 ${fmt1(a.dropPct)}%${a.grade ? `（${a.grade}）` : ""}，最新血磷 ${a.last} mmol/L`
        : `上升 ${fmt1(-a.dropPct)}%，最新血磷 ${a.last} mmol/L`,
    source: "ASPEN 再喂养共识 2020 分级；ESPEN 磷 <0.65 界值",
  });
  return rows;
}

/** 氧合指数柏林分级（全站统一）：≤100 重度、≤200 中度、≤300 轻度、>300 未达 ARDS 氧合标准。
 * 判定用未舍入值；非正/非有限判未知。ARDS 诊断另需 PEEP≥5 等前提。 */
export function pfGrade(pfRatio: number | null):
  { label: string; level: CheckLevel } | null {
  if (!pos(pfRatio)) return null;
  if (pfRatio <= 100) return { label: "重度降低", level: "danger" };
  if (pfRatio <= 200) return { label: "中度降低", level: "warn" };
  if (pfRatio <= 300) return { label: "轻度降低", level: "warn" };
  return { label: "未达 ARDS 氧合标准", level: "ok" };
}

export interface RespiratoryCalcInput {
  sex: "男" | "女" | null;
  heightCm: number | null;
  ventilated: boolean | null;
  vtMl: number | null;
  pplat: number | null;
  /** 气道峰压（有则机械功用峰压）；未接入为 null/缺失，只给弹性分量下限估算 */
  ppeak?: number | null;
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
  const vtMl = pos(c.vtMl) ? c.vtMl : null;
  const pplat = nonNeg(c.pplat) ? c.pplat : null;
  const peep = nonNeg(c.peep) ? c.peep : null;
  const ppeak = c.ppeak ?? null;
  const drivingRaw = pplat !== null && peep !== null ? pplat - peep : null;
  const driving = drivingRaw !== null && drivingRaw >= 0 ? Math.round(drivingRaw * 10) / 10 : null;
  const pfCalc = pos(c.pao2) && validFio2(c.fio2) ? c.pao2 / (c.fio2 / 100) : null;
  const mp = mechanicalPowerEstimate(c.rr, vtMl, pplat, driving, ppeak);

  rows.push({
    item: "预测体重 PBW",
    formula: "男 = 50 + 2.3×(身高cm−152.4)÷2.54；女 = 45.5 + 2.3×(身高cm−152.4)÷2.54（按身高性别，不用实际体重）",
    substitution: c.sex !== null && pos(c.heightCm)
      ? `${c.sex === "男" ? 50 : 45.5} + 2.3×(${c.heightCm}−152.4)÷2.54`
      : miss(c.sex === null ? "性别" : "身高"),
    result: pbw === null ? "未知" : `${pbw} kg`,
    source: "ARDSNet 预测体重公式",
  });
  const vtPerKg = vtMl !== null && pbw !== null ? vtMl / pbw : null;
  rows.push({
    item: "潮气量（mL/kg PBW）",
    formula: "潮气量 mL/kg = 潮气量(mL) ÷ PBW(kg)；肺保护目标约 6、范围 4–8 mL/kg PBW（判定用未舍入值）",
    substitution: vtMl !== null && pbw !== null
      ? `${fmtNum(vtMl)} ÷ ${pbw}（6 mL/kg 对应 ${Math.round(pbw * 6)} mL，4–8 对应 ${Math.round(pbw * 4)}–${Math.round(pbw * 8)} mL）`
      : miss(c.vtMl !== null && !pos(c.vtMl) ? "潮气量（数据异常）" : vtMl === null ? "潮气量" : "PBW"),
    result: vtPerKg === null ? "未知"
      : `${fmt2(vtPerKg)} mL/kg PBW${vtPerKg > 8 ? "，超过 8 待复核" : vtPerKg < 4 ? "，低于 4 待复核" : "，在 4–8 范围"}`,
    source: "ARDSNet 低潮气量策略；ATS ARDS 指南 2024",
  });
  rows.push({
    item: "平台压",
    formula: "吸气末屏气测得（无自主呼吸努力时）；判定 <30 cmH₂O",
    substitution: pplat === null
      ? miss(c.pplat !== null ? "平台压（数据异常）" : "平台压（呼吸机参数未接入）")
      : `实测 ${fmtNum(pplat)} cmH₂O`,
    result: pplat === null ? "未知" : pplat < 30 ? `${fmtNum(pplat)} cmH₂O，<30 达标` : `${fmtNum(pplat)} cmH₂O，≥30 待复核`,
    source: "ARDSNet / ATS 2024 肺保护",
  });
  rows.push({
    item: "驱动压",
    formula: "驱动压 = 平台压 − PEEP（cmH₂O）；观察性界值 15，越低越好，非随机验证目标；负值判数据异常",
    substitution: pplat !== null && peep !== null
      ? `${fmtNum(pplat)} − ${fmtNum(peep)}` : miss(pplat === null ? "平台压" : "PEEP"),
    result: drivingRaw !== null && drivingRaw < 0 ? "未知（平台压低于 PEEP，数据异常）"
      : driving === null ? "未知"
      : `${fmt2(drivingRaw!)} cmH₂O${drivingRaw! > 15 ? "，>15 待复核" : "，≤15"}`,
    source: "Amato 2015 观察性分析；ATS 2024 引用",
  });
  // 氧合指数：代入与结果必须一致。PaO₂/FiO₂ 可复算且与适配层值接近时以复算为准；
  // 不一致时明示采用适配层值（现有 PaO₂ 与 FiO₂ 可能非同一时点），不拿复算代入配适配层结果。
  const adapterPf = pos(c.pfRatio) ? c.pfRatio : null;
  const pfConsistent = pfCalc !== null && adapterPf !== null
    && Math.abs(pfCalc - adapterPf) <= Math.max(10, adapterPf * 0.1);
  const pfShown = pfConsistent || adapterPf === null ? pfCalc : adapterPf;
  const grade = pfGrade(pfShown);
  rows.push({
    item: "氧合指数",
    formula: "氧合指数 = PaO₂(mmHg) ÷ FiO₂(小数)；柏林分级：≤100 重度、≤200 中度、≤300 轻度（PEEP≥5 前提，判定用未舍入值）",
    substitution: pfCalc !== null && (adapterPf === null || pfConsistent)
      ? `${fmtNum(c.pao2!)} ÷ ${fmtNum(c.fio2! / 100)}${pfConsistent ? `（与适配层值 ${fmtNum(adapterPf!)} 接近，以复算为准）` : ""}`
      : adapterPf !== null
        ? pfCalc !== null
          ? `适配层直接给出（PaO₂÷FiO₂ 复算 ${fmtNum(pfCalc)} 与适配层值不一致，可能非同一时点，不采用复算代入）`
          : `适配层直接给出（${c.fio2 !== null && !validFio2(c.fio2) ? "FiO₂ 数据异常" : "同截面 PaO₂/FiO₂ 不全"}，不复算）`
        : miss(c.pao2 !== null && !pos(c.pao2) ? "PaO₂（数据异常）"
          : c.fio2 !== null && !validFio2(c.fio2) ? "FiO₂（数据异常，超出 21–100%）"
          : c.pao2 === null ? "PaO₂" : "FiO₂"),
    result: pfShown === null || !grade ? "未知" : `${fmtNum(pfShown)} mmHg（${grade.label}）`,
    source: "柏林定义 ARDS 分级",
  });
  rows.push({
    item: mp?.kind === "full" ? "机械功估算" : "机械功弹性分量下限估算",
    formula: ppeak !== null
      ? "机械功(J/min) ≈ 0.098 × 呼吸频率(/min) × 潮气量(L) × (气道峰压 − 0.5×驱动压)"
      : "无气道峰压：弹性分量下限(J/min) ≈ 0.098 × 呼吸频率(/min) × 潮气量(L) × (平台压 − 0.5×驱动压)，缺阻力分量必然低估，不是完整机械功",
    substitution: mp !== null
      ? `0.098 × ${fmtNum(c.rr!)} × ${fmtNum(vtMl! / 1000)} × (${fmtNum(ppeak ?? pplat!)} − 0.5×${fmtNum(driving!)})`
      : miss(ppeak !== null && pplat !== null && ppeak < pplat
          ? "气道峰压（低于平台压，数据异常）" : "呼吸频率/潮气量/平台压/驱动压任一（缺失或异常）"),
    result: mp === null ? "未知"
      : mp.kind === "full"
        ? `${mp.value} J/min（观察性标记，无验证阈值，不作调参目标）`
        : `下限约 ${mp.value} J/min，实际机械功更高（低估；观察性标记，无验证阈值）`,
    source: "Gattinoni 机械功简化公式（容控恒流假设）",
  });

  const sbtChecks = sbtFullChecks(c.sbt);
  rows.push({
    item: "SBT 脱机初筛标准",
    formula: "逐项全过才进入 SBT 试验：FiO₂≤50%、PEEP≤8 cmH₂O、氧合指数≥150、RASS −2~+1（整数）、未用或低剂量去甲肾（≤0.1 µg/kg/min）、GCS≥13、体温<38.5℃、血红蛋白≥70 g/L、咳嗽强、分泌物少、MAP≥65；缺失=待核实不放行，结论为全项合并判定",
    substitution: c.ventilated === false ? "未通气，不适用"
      : sbtChecks.map((x) => `${x.label}：${x.detail}（${x.level === "ok" ? "过" : x.level === "unknown" ? "待核实" : "不过"}）`).join("；"),
    result: c.ventilated === null ? "通气状态未知" : c.ventilated === false ? "未通气"
      : sbtFullAssessment(c.sbt).status,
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
  const drivingRaw = nonNeg(x.pplat) && nonNeg(r.peep) ? x.pplat - r.peep : null;
  const driving = drivingRaw !== null && drivingRaw >= 0 ? Math.round(drivingRaw * 10) / 10 : null;
  const vtPerKg = pos(x.vtMl) && pbw !== null ? x.vtMl / pbw : null; // 未舍入判定
  const sbt = sbtFullAssessment(r);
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
        detail: vtPerKg === null ? "潮气量/PBW 缺失或数据异常，肺保护待核实"
          : `${fmtNum(x.vtMl!)} mL ÷ PBW ${pbw} kg = ${fmt2(vtPerKg)} mL/kg（目标约6，范围4–8）` },
      { label: "平台压", level: !nonNeg(x.pplat) ? "unknown" : x.pplat >= 30 ? "danger" : "ok",
        detail: !nonNeg(x.pplat) ? "平台压未接入或数据异常" : `平台压 ${fmtNum(x.pplat)} cmH₂O（<30）` },
      { label: "驱动压", level: driving === null ? "unknown" : drivingRaw! > 15 ? "warn" : "ok",
        detail: drivingRaw !== null && drivingRaw < 0 ? "驱动压为负（平台压低于 PEEP），数据异常待核实"
          : driving === null ? "驱动压无法计算（平台压/PEEP 缺失或异常）"
          : `驱动压 ${fmtNum(x.pplat!)}−${fmtNum(r.peep!)} = ${fmt2(drivingRaw!)} cmH₂O（观察性界值15）` },
    ]),
    step("氧合目标与 PEEP/FiO₂", [
      { label: "血氧饱和度", level: !(fin(r.spo2) && r.spo2 >= 0 && r.spo2 <= 100) ? "unknown" : r.spo2 < 88 ? "danger" : r.spo2 > 95 && validFio2(r.fio2) && r.fio2 > 21 ? "warn" : "ok",
        detail: !(fin(r.spo2) && r.spo2 >= 0 && r.spo2 <= 100) ? "SpO₂ 缺失或数据异常" : `SpO₂ ${fmtNum(r.spo2)}%（ARDS 目标 88–95%，避免高氧）` },
      { label: "FiO₂", level: !validFio2(r.fio2) ? "unknown" : r.fio2 >= 60 ? "warn" : "ok",
        detail: !validFio2(r.fio2) ? "FiO₂ 缺失或数据异常（超出 21–100%）" : `FiO₂ ${fmtNum(r.fio2)}%${r.fio2 >= 60 ? "，高浓度氧核查 PEEP 滴定与俯卧位" : ""}` },
      { label: "PEEP", level: !nonNeg(r.peep) ? "unknown" : "ok",
        detail: !nonNeg(r.peep) ? "PEEP 未接入或数据异常，PEEP/FiO₂ 配对无法核查"
          : `PEEP ${fmtNum(r.peep)} cmH₂O，按 ARDSNet PEEP/FiO₂ 表与氧合滴定（核查血流动力学耐受）` },
      { label: "氧合指数", level: pfGrade(r.pfRatio)?.level ?? "unknown",
        detail: !pos(r.pfRatio) ? "氧合指数缺失或数据异常"
          : `氧合指数 ${fmtNum(r.pfRatio)} mmHg（${pfGrade(r.pfRatio)!.label}；柏林分级 ≤100重度、≤200中度、≤300轻度，PEEP≥5 前提）` },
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
      { label: "RASS", level: !(fin(r.rass) && Number.isInteger(r.rass) && r.rass >= -5 && r.rass <= 4) ? "unknown" : r.rass >= -2 && r.rass <= 1 ? "ok" : "warn",
        detail: !(fin(r.rass) && Number.isInteger(r.rass) && r.rass >= -5 && r.rass <= 4) ? "RASS 未接入或数据异常（须 −5~+4 整数），镇静深度待核实" : `RASS ${r.rass}（脱机筛查参考 −2~+1）` },
      { label: "脱机筛查", level: sbt.status === "可进入初筛" ? "ok" : sbt.status === "暂不适合" ? "warn" : "unknown",
        detail: `全项筛查结论：${sbt.status}（初筛 ${sbt.screenStatus}；FiO₂≤50%、PEEP≤8、氧合≥150、RASS/循环/意识/咳嗽分泌物逐项见计算口径）` },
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
      { label: "意识", level: !(fin(r.gcs) && r.gcs >= 3 && r.gcs <= 15) ? "unknown" : r.gcs >= 13 ? "ok" : "warn",
        detail: !(fin(r.gcs) && r.gcs >= 3 && r.gcs <= 15) ? "GCS 缺失或数据异常，意识与气道保护待核实" : `GCS ${r.gcs}（参考≥13 且能配合保护气道）` },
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
