/**
 * SOFA / qSOFA 评分：可测试纯函数，不依赖页面与数据源。
 *
 * 口径（Vincent et al. SOFA 原始标准，见 docs/CLINICAL_RULES.md）：
 * - 六个器官子项各 0–4 分，总分 0–24；输入应为时间窗内最差值，
 *   且呼吸/心血管项的最差值必须与呼吸支持/血管活性药剂量同时刻配对
 *   （配对在 repository 层按小时完成，本文件只做阈值判定）。
 * - 缺失数据不得默认当正常：子项 score=null；部分数据只能给出下限时
 *   partial=true（如尿量覆盖不足、血管活性药用药未知、肾项单缺失），
 *   总分只汇总已知/下限，complete=false，界面显示「≥总分」。
 * - 血管活性药剂量 null = 未知（数据源未提供），0 = 已知未用，两者严格区分。
 */

export interface UrineWindow {
  /** 覆盖时段内实测尿量合计 mL（不外推） */
  totalMl: number;
  /** 实际有记录的小时数 */
  coverageHours: number;
  /** 时间窗应有小时数（通常 24，入科初期更少） */
  expectedHours: number;
}

export interface SofaInputs {
  /** PaO2/FiO2, mmHg（窗内与呼吸支持同时刻的最差配对结果） */
  pfRatio: number | null;
  /** 该 PaO2/FiO2 时刻是否呼吸支持；null = 未知 */
  respiratorySupport: boolean | null;
  platelets: number | null;
  bilirubin: number | null;
  map: number | null;
  /** 以下剂量 µg/kg/min；null=未知，0=已知未用 */
  norepinephrineDose: number | null;
  epinephrineDose: number | null;
  dopamineDose: number | null;
  dobutamineDose: number | null;
  gcs: number | null;
  creatinine: number | null;
  urine: UrineWindow | null;
}

export interface SubScore {
  organ: "respiratory" | "coagulation" | "liver" | "cardiovascular" | "cns" | "renal";
  label: string;
  /** null = 数据缺失，未计分（不默认 0）；partial 时为下限 */
  score: number | null;
  basis: string;
  threshold: string;
  missing: boolean;
  /** 部分数据：得分只是下限，真实得分可能更高 */
  partial: boolean;
}

export interface SofaResult {
  subScores: SubScore[];
  total: number;
  complete: boolean;
  missingOrgans: string[];
  partialOrgans: string[];
}

/** 异常值（NaN/Infinity/负值/超生理范围）按缺失处理，绝不算出满分或正常分 */
const validNum = (v: number | null, min: number, exclusiveMin = false): v is number =>
  v !== null && Number.isFinite(v) && (exclusiveMin ? v > min : v >= min);
const validGcs = (v: number | null): v is number =>
  v !== null && Number.isInteger(v) && v >= 3 && v <= 15;

function missing(organ: SubScore["organ"], label: string, what: string): SubScore {
  return {
    organ, label, score: null,
    basis: `${what}缺失，未计分`,
    threshold: "缺失不默认正常，需补测",
    missing: true, partial: false,
  };
}

export function respiratoryScore(pfRatio: number | null, support: boolean | null): SubScore {
  if (!validNum(pfRatio, 0, true)) return missing("respiratory", "呼吸", pfRatio === null ? "PaO₂/FiO₂ " : "PaO₂/FiO₂ 数据异常，");
  let score: number;
  let threshold: string;
  let partial = false;
  if (pfRatio >= 400) { score = 0; threshold = "≥400"; }
  else if (pfRatio >= 300) { score = 1; threshold = "<400"; }
  else if (pfRatio >= 200) { score = 2; threshold = "<300"; }
  else if (support === null) {
    // <200 时得分取决于呼吸支持，未知则只能给下限 2 分
    score = 2; partial = true;
    threshold = "<200 且呼吸支持未知，按下限 2 分（支持时 3–4 分）";
  } else if (pfRatio >= 100) {
    score = support ? 3 : 2;
    threshold = support ? "<200 且呼吸支持" : "<200 无呼吸支持，按 2 分";
  } else {
    score = support ? 4 : 2;
    threshold = support ? "<100 且呼吸支持" : "<100 无呼吸支持，按 2 分";
  }
  return {
    organ: "respiratory", label: "呼吸", score,
    basis: `PaO₂/FiO₂ ${Math.round(pfRatio)} mmHg${support === null ? "，呼吸支持未知" : support ? "，呼吸支持中" : "，无呼吸支持"}`,
    threshold, missing: false, partial,
  };
}

export function coagulationScore(platelets: number | null): SubScore {
  if (!validNum(platelets, 0)) return missing("coagulation", "凝血", platelets === null ? "血小板" : "血小板数据异常，");
  let score: number; let threshold: string;
  if (platelets >= 150) { score = 0; threshold = "≥150"; }
  else if (platelets >= 100) { score = 1; threshold = "<150"; }
  else if (platelets >= 50) { score = 2; threshold = "<100"; }
  else if (platelets >= 20) { score = 3; threshold = "<50"; }
  else { score = 4; threshold = "<20"; }
  return {
    organ: "coagulation", label: "凝血", score,
    basis: `血小板 ${Math.round(platelets)} ×10⁹/L`, threshold, missing: false, partial: false,
  };
}

export function liverScore(bilirubin: number | null): SubScore {
  if (!validNum(bilirubin, 0)) return missing("liver", "肝", bilirubin === null ? "胆红素" : "胆红素数据异常，");
  let score: number; let threshold: string;
  if (bilirubin < 1.2) { score = 0; threshold = "<1.2"; }
  else if (bilirubin < 2.0) { score = 1; threshold = "1.2–1.9"; }
  else if (bilirubin < 6.0) { score = 2; threshold = "2.0–5.9"; }
  else if (bilirubin < 12.0) { score = 3; threshold = "6.0–11.9"; }
  else { score = 4; threshold = "≥12.0"; }
  return {
    organ: "liver", label: "肝", score,
    basis: `胆红素 ${bilirubin.toFixed(1)} mg/dL`, threshold, missing: false, partial: false,
  };
}

export interface VasoDoses {
  norepinephrine: number | null;
  epinephrine: number | null;
  dopamine: number | null;
  dobutamine: number | null;
}

/**
 * 心血管项（SOFA 原始标准）：
 * 多巴胺 >15 或肾上腺素/去甲肾上腺素 >0.1 → 4；
 * 多巴胺 >5 或肾上腺素/去甲肾上腺素 ≤0.1（>0）→ 3；
 * 多巴胺 ≤5（>0）或多巴酚丁胺任意剂量 → 2；MAP <70 → 1；否则 0。
 * 任一药物剂量未知时，得分只是下限（partial），除非已知药物已达 4 分。
 */
export function cardiovascularScore(rawMap: number | null, rawDoses: VasoDoses): SubScore {
  const map = validNum(rawMap, 0, true) ? rawMap : null;
  const cleanDose = (d: number | null) => validNum(d, 0) ? d : null;
  const doses: VasoDoses = {
    norepinephrine: cleanDose(rawDoses.norepinephrine),
    epinephrine: cleanDose(rawDoses.epinephrine),
    dopamine: cleanDose(rawDoses.dopamine),
    dobutamine: cleanDose(rawDoses.dobutamine),
  };
  const epiLike = [doses.norepinephrine, doses.epinephrine]
    .filter((d): d is number => d !== null);
  const epiMax = epiLike.length ? Math.max(...epiLike) : null;
  const unknownDrugs = [
    doses.norepinephrine === null && "去甲肾上腺素",
    doses.epinephrine === null && "肾上腺素",
    doses.dopamine === null && "多巴胺",
    doses.dobutamine === null && "多巴酚丁胺",
  ].filter(Boolean) as string[];

  let score: number | null = null;
  let basis = "";
  let threshold = "";
  if ((epiMax !== null && epiMax > 0.1) || (doses.dopamine !== null && doses.dopamine > 15)) {
    score = 4;
    basis = epiMax !== null && epiMax > 0.1
      ? `肾上腺素/去甲肾上腺素 ${epiMax.toFixed(2)} µg/kg/min`
      : `多巴胺 ${doses.dopamine!.toFixed(1)} µg/kg/min`;
    threshold = "肾上腺素/去甲肾上腺素 >0.1 或多巴胺 >15 µg/kg/min";
  } else if ((epiMax !== null && epiMax > 0) || (doses.dopamine !== null && doses.dopamine > 5)) {
    score = 3;
    basis = epiMax !== null && epiMax > 0
      ? `肾上腺素/去甲肾上腺素 ${epiMax.toFixed(2)} µg/kg/min`
      : `多巴胺 ${doses.dopamine!.toFixed(1)} µg/kg/min`;
    threshold = "肾上腺素/去甲肾上腺素 ≤0.1 或多巴胺 >5 µg/kg/min";
  } else if ((doses.dopamine !== null && doses.dopamine > 0)
    || (doses.dobutamine !== null && doses.dobutamine > 0)) {
    score = 2;
    basis = doses.dopamine !== null && doses.dopamine > 0
      ? `多巴胺 ${doses.dopamine.toFixed(1)} µg/kg/min`
      : `多巴酚丁胺 ${doses.dobutamine!.toFixed(1)} µg/kg/min`;
    threshold = "多巴胺 ≤5 或多巴酚丁胺任意剂量";
  } else if (map !== null) {
    score = map < 70 ? 1 : 0;
    basis = `MAP ${Math.round(map)} mmHg${unknownDrugs.length ? "" : "，未用血管活性药"}`;
    threshold = map < 70 ? "MAP <70" : "MAP ≥70";
  }

  if (score === null) return missing("cardiovascular", "心血管", "MAP 与血管活性药");
  const partial = unknownDrugs.length > 0 && score < 4;
  if (partial) basis += `；${unknownDrugs.join("、")}用药未知，得分为下限`;
  return {
    organ: "cardiovascular", label: "心血管", score, basis, threshold,
    missing: false, partial,
  };
}

export function cnsScore(gcs: number | null): SubScore {
  if (!validGcs(gcs)) return missing("cns", "中枢", gcs === null ? "GCS " : "GCS 数据异常（须 3–15 整数），");
  let score: number; let threshold: string;
  if (gcs >= 15) { score = 0; threshold = "15"; }
  else if (gcs >= 13) { score = 1; threshold = "13–14"; }
  else if (gcs >= 10) { score = 2; threshold = "10–12"; }
  else if (gcs >= 6) { score = 3; threshold = "6–9"; }
  else { score = 4; threshold = "<6"; }
  return {
    organ: "cns", label: "中枢", score,
    basis: `GCS ${Math.round(gcs)} 分`, threshold, missing: false, partial: false,
  };
}

/**
 * 肾项：肌酐与尿量取高。尿量只汇总实测覆盖时段、不外推：
 * - 覆盖满窗：<200→4，<500→3，≥500→0；
 * - 覆盖不足：实测合计已 ≥500 可确定尿量项 0 分；合计 <500 时真实
 *   24h 总量只会更高，无法判定是否 <500/<200，尿量项为不确定（partial）；
 * - 肌酐或尿量单缺失：得分只是下限（partial），不宣称完整。
 */
export function renalScore(rawCreatinine: number | null, rawUrine: UrineWindow | null): SubScore {
  const creatinine = validNum(rawCreatinine, 0) ? rawCreatinine : null;
  const urine = rawUrine !== null && validNum(rawUrine.totalMl, 0)
    && validNum(rawUrine.coverageHours, 0) && validNum(rawUrine.expectedHours, 0, true)
    ? rawUrine : null;
  if (creatinine === null && urine === null) {
    return missing("renal", "肾", "肌酐与尿量");
  }
  let crScore: number | null = null; let crThreshold = "";
  if (creatinine !== null) {
    if (creatinine < 1.2) { crScore = 0; crThreshold = "肌酐 <1.2"; }
    else if (creatinine < 2.0) { crScore = 1; crThreshold = "肌酐 1.2–1.9"; }
    else if (creatinine < 3.5) { crScore = 2; crThreshold = "肌酐 2.0–3.4"; }
    else if (creatinine < 5.0) { crScore = 3; crThreshold = "肌酐 3.5–4.9"; }
    else { crScore = 4; crThreshold = "肌酐 ≥5.0"; }
  }
  let urineScore: number | null = null; let urineThreshold = "";
  let urinePartial = false;
  if (urine !== null) {
    const full = urine.coverageHours >= urine.expectedHours;
    if (full) {
      if (urine.totalMl < 200) { urineScore = 4; urineThreshold = "尿量 <200 mL/24h"; }
      else if (urine.totalMl < 500) { urineScore = 3; urineThreshold = "尿量 <500 mL/24h"; }
      else { urineScore = 0; urineThreshold = "尿量 ≥500 mL/24h"; }
    } else if (urine.totalMl >= 500) {
      urineScore = 0;
      urineThreshold = `尿量实测合计已 ≥500 mL（覆盖 ${urine.coverageHours}/${urine.expectedHours}h）`;
    } else {
      urinePartial = true;
      urineThreshold = `尿量覆盖 ${urine.coverageHours}/${urine.expectedHours}h 不足，不外推，无法判定 <500`;
    }
  }
  const known = [crScore, urineScore].filter((s): s is number => s !== null);
  if (!known.length) {
    // 只有覆盖不足的尿量且合计 <500：无法计分，按缺失处理但说明原因
    return {
      organ: "renal", label: "肾", score: null,
      basis: `肌酐缺失，尿量实测 ${Math.round(urine!.totalMl)} mL（覆盖 ${urine!.coverageHours}/${urine!.expectedHours}h，不外推）`,
      threshold: urineThreshold, missing: true, partial: true,
    };
  }
  const score = Math.max(...known);
  const partial = urinePartial || creatinine === null || urine === null;
  const basisParts: string[] = [];
  basisParts.push(creatinine !== null ? `肌酐 ${creatinine.toFixed(2)} mg/dL` : "肌酐缺失");
  if (urine !== null) {
    basisParts.push(
      `尿量 ${Math.round(urine.totalMl)} mL（覆盖 ${urine.coverageHours}/${urine.expectedHours}h${urine.coverageHours < urine.expectedHours ? "，不完整" : ""}）`,
    );
  } else basisParts.push("尿量缺失");
  if (partial && score < 4) basisParts.push("得分为下限");
  return {
    organ: "renal", label: "肾", score,
    basis: basisParts.join("，"),
    threshold: [crThreshold, urineThreshold].filter(Boolean).join("；"),
    missing: false, partial: partial && score < 4,
  };
}

export function computeSofa(inputs: SofaInputs): SofaResult {
  const subScores = [
    respiratoryScore(inputs.pfRatio, inputs.respiratorySupport),
    coagulationScore(inputs.platelets),
    liverScore(inputs.bilirubin),
    cardiovascularScore(inputs.map, {
      norepinephrine: inputs.norepinephrineDose,
      epinephrine: inputs.epinephrineDose,
      dopamine: inputs.dopamineDose,
      dobutamine: inputs.dobutamineDose,
    }),
    cnsScore(inputs.gcs),
    renalScore(inputs.creatinine, inputs.urine),
  ];
  const missingOrgans = subScores.filter((s) => s.missing).map((s) => s.label);
  const partialOrgans = subScores.filter((s) => s.partial && !s.missing).map((s) => s.label);
  const total = subScores.reduce((sum, s) => sum + (s.score ?? 0), 0);
  return {
    subScores, total,
    complete: missingOrgans.length === 0 && partialOrgans.length === 0,
    missingOrgans, partialOrgans,
  };
}

export interface QsofaInputs {
  rr: number | null;
  sbp: number | null;
  gcs: number | null;
}

export interface QsofaItem {
  label: string;
  basis: string;
  hit: boolean | null;
}

export interface QsofaResult {
  items: QsofaItem[];
  total: number;
  complete: boolean;
  highRisk: boolean;
}

/** 输入须已做时效过滤（陈旧观测在 repository 层置 null 并标注）。 */
export function computeQsofa(raw: QsofaInputs): QsofaResult {
  const inputs: QsofaInputs = {
    rr: validNum(raw.rr, 0) ? raw.rr : null,
    sbp: validNum(raw.sbp, 0, true) ? raw.sbp : null,
    gcs: validGcs(raw.gcs) ? raw.gcs : null,
  };
  const items: QsofaItem[] = [
    {
      label: "呼吸频率 ≥22 /min",
      basis: inputs.rr === null ? "呼吸频率缺失或已过期" : `呼吸 ${Math.round(inputs.rr)} /min`,
      hit: inputs.rr === null ? null : inputs.rr >= 22,
    },
    {
      label: "收缩压 ≤100 mmHg",
      basis: inputs.sbp === null ? "收缩压缺失或已过期" : `收缩压 ${Math.round(inputs.sbp)} mmHg`,
      hit: inputs.sbp === null ? null : inputs.sbp <= 100,
    },
    {
      label: "GCS <15",
      basis: inputs.gcs === null ? "GCS 缺失或已过期" : `GCS ${Math.round(inputs.gcs)} 分`,
      hit: inputs.gcs === null ? null : inputs.gcs < 15,
    },
  ];
  const total = items.filter((i) => i.hit === true).length;
  return {
    items, total,
    complete: items.every((i) => i.hit !== null),
    highRisk: total >= 2,
  };
}
