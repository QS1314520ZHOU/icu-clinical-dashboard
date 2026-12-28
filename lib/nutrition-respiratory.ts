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
