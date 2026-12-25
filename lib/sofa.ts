/**
 * SOFA / qSOFA 评分：可测试纯函数，不依赖页面与数据源。
 *
 * 口径（Vincent et al. SOFA 原始标准）：
 * - 六个器官子项各 0–4 分，总分 0–24；输入应为时间窗内最差值。
 * - 缺失数据不得默认当正常：子项返回 score=null 并标注缺失，
 *   总分只汇总已知子项，complete=false，界面显示为「≥总分（缺 N 项）」。
 */

export interface SofaInputs {
  /** PaO2/FiO2, mmHg */
  pfRatio: number | null;
  /** 是否呼吸支持（有创通气/CPAP） */
  respiratorySupport: boolean;
  /** 血小板 ×10^9/L */
  platelets: number | null;
  /** 总胆红素 mg/dL */
  bilirubin: number | null;
  /** MAP mmHg */
  map: number | null;
  /** 去甲肾上腺素/肾上腺素最大剂量 µg/kg/min，0 表示未用 */
  vasopressorDose: number;
  /** 多巴胺/多巴酚丁胺最大剂量 µg/kg/min，0 表示未用 */
  dopamineDose: number;
  /** GCS */
  gcs: number | null;
  /** 肌酐 mg/dL */
  creatinine: number | null;
  /** 24h 尿量 mL */
  urine24h: number | null;
}

export interface SubScore {
  organ: "respiratory" | "coagulation" | "liver" | "cardiovascular" | "cns" | "renal";
  label: string;
  /** null = 数据缺失，未计分（不默认 0） */
  score: number | null;
  /** 依据数值描述，如「PaO₂/FiO₂ 142 mmHg，呼吸支持中」 */
  basis: string;
  /** 命中阈值描述 */
  threshold: string;
  missing: boolean;
}

export interface SofaResult {
  subScores: SubScore[];
  /** 已知子项之和；complete=false 时为下限 */
  total: number;
  complete: boolean;
  missingOrgans: string[];
}

function missing(organ: SubScore["organ"], label: string, what: string): SubScore {
  return {
    organ,
    label,
    score: null,
    basis: `${what}缺失，未计分`,
    threshold: "缺失不默认正常，需补测",
    missing: true,
  };
}

export function respiratoryScore(pfRatio: number | null, support: boolean): SubScore {
  if (pfRatio === null) return missing("respiratory", "呼吸", "PaO₂/FiO₂ ");
  let score: number;
  let threshold: string;
  if (pfRatio >= 400) { score = 0; threshold = "≥400"; }
  else if (pfRatio >= 300) { score = 1; threshold = "<400"; }
  else if (pfRatio >= 200) { score = 2; threshold = "<300"; }
  else if (pfRatio >= 100) {
    score = support ? 3 : 2;
    threshold = support ? "<200 且呼吸支持" : "<200 无呼吸支持，按 2 分";
  } else {
    score = support ? 4 : 2;
    threshold = support ? "<100 且呼吸支持" : "<100 无呼吸支持，按 2 分";
  }
  return {
    organ: "respiratory", label: "呼吸", score,
    basis: `PaO₂/FiO₂ ${Math.round(pfRatio)} mmHg${support ? "，呼吸支持中" : "，无呼吸支持"}`,
    threshold, missing: false,
  };
}

export function coagulationScore(platelets: number | null): SubScore {
  if (platelets === null) return missing("coagulation", "凝血", "血小板");
  let score: number; let threshold: string;
  if (platelets >= 150) { score = 0; threshold = "≥150"; }
  else if (platelets >= 100) { score = 1; threshold = "<150"; }
  else if (platelets >= 50) { score = 2; threshold = "<100"; }
  else if (platelets >= 20) { score = 3; threshold = "<50"; }
  else { score = 4; threshold = "<20"; }
  return {
    organ: "coagulation", label: "凝血", score,
    basis: `血小板 ${Math.round(platelets)} ×10⁹/L`, threshold, missing: false,
  };
}

export function liverScore(bilirubin: number | null): SubScore {
  if (bilirubin === null) return missing("liver", "肝", "胆红素");
  let score: number; let threshold: string;
  if (bilirubin < 1.2) { score = 0; threshold = "<1.2"; }
  else if (bilirubin < 2.0) { score = 1; threshold = "1.2–1.9"; }
  else if (bilirubin < 6.0) { score = 2; threshold = "2.0–5.9"; }
  else if (bilirubin < 12.0) { score = 3; threshold = "6.0–11.9"; }
  else { score = 4; threshold = "≥12.0"; }
  return {
    organ: "liver", label: "肝", score,
    basis: `胆红素 ${bilirubin.toFixed(1)} mg/dL`, threshold, missing: false,
  };
}

export function cardiovascularScore(
  map: number | null,
  vasopressorDose: number,
  dopamineDose: number,
): SubScore {
  if (vasopressorDose > 0.1) {
    return { organ: "cardiovascular", label: "心血管", score: 4,
      basis: `去甲肾上腺素 ${vasopressorDose.toFixed(2)} µg/kg/min`,
      threshold: "去甲肾上腺素 >0.1 µg/kg/min", missing: false };
  }
  if (vasopressorDose > 0) {
    return { organ: "cardiovascular", label: "心血管", score: 3,
      basis: `去甲肾上腺素 ${vasopressorDose.toFixed(2)} µg/kg/min`,
      threshold: "去甲肾上腺素 ≤0.1 µg/kg/min", missing: false };
  }
  if (dopamineDose > 15) {
    return { organ: "cardiovascular", label: "心血管", score: 4,
      basis: `多巴胺 ${dopamineDose.toFixed(1)} µg/kg/min`,
      threshold: "多巴胺 >15 µg/kg/min", missing: false };
  }
  if (dopamineDose > 5) {
    return { organ: "cardiovascular", label: "心血管", score: 3,
      basis: `多巴胺 ${dopamineDose.toFixed(1)} µg/kg/min`,
      threshold: "多巴胺 >5 µg/kg/min", missing: false };
  }
  if (dopamineDose > 0) {
    return { organ: "cardiovascular", label: "心血管", score: 2,
      basis: `多巴胺 ${dopamineDose.toFixed(1)} µg/kg/min`,
      threshold: "多巴胺 ≤5 µg/kg/min", missing: false };
  }
  if (map === null) return missing("cardiovascular", "心血管", "MAP ");
  return {
    organ: "cardiovascular", label: "心血管",
    score: map < 70 ? 1 : 0,
    basis: `MAP ${Math.round(map)} mmHg，未用血管活性药`,
    threshold: map < 70 ? "MAP <70" : "MAP ≥70", missing: false,
  };
}

export function cnsScore(gcs: number | null): SubScore {
  if (gcs === null) return missing("cns", "中枢", "GCS ");
  let score: number; let threshold: string;
  if (gcs >= 15) { score = 0; threshold = "15"; }
  else if (gcs >= 13) { score = 1; threshold = "13–14"; }
  else if (gcs >= 10) { score = 2; threshold = "10–12"; }
  else if (gcs >= 6) { score = 3; threshold = "6–9"; }
  else { score = 4; threshold = "<6"; }
  return {
    organ: "cns", label: "中枢", score,
    basis: `GCS ${Math.round(gcs)} 分`, threshold, missing: false,
  };
}

export function renalScore(creatinine: number | null, urine24h: number | null): SubScore {
  if (creatinine === null && urine24h === null) {
    return missing("renal", "肾", "肌酐与尿量");
  }
  let crScore = -1; let crThreshold = "";
  if (creatinine !== null) {
    if (creatinine < 1.2) { crScore = 0; crThreshold = "肌酐 <1.2"; }
    else if (creatinine < 2.0) { crScore = 1; crThreshold = "肌酐 1.2–1.9"; }
    else if (creatinine < 3.5) { crScore = 2; crThreshold = "肌酐 2.0–3.4"; }
    else if (creatinine < 5.0) { crScore = 3; crThreshold = "肌酐 3.5–4.9"; }
    else { crScore = 4; crThreshold = "肌酐 ≥5.0"; }
  }
  let urineScore = -1; let urineThreshold = "";
  if (urine24h !== null) {
    if (urine24h < 200) { urineScore = 4; urineThreshold = "尿量 <200 mL/24h"; }
    else if (urine24h < 500) { urineScore = 3; urineThreshold = "尿量 <500 mL/24h"; }
    else { urineScore = 0; urineThreshold = "尿量 ≥500 mL/24h"; }
  }
  const score = Math.max(crScore, urineScore);
  const basisParts: string[] = [];
  if (creatinine !== null) basisParts.push(`肌酐 ${creatinine.toFixed(2)} mg/dL`);
  else basisParts.push("肌酐缺失");
  if (urine24h !== null) basisParts.push(`尿量 ${Math.round(urine24h)} mL/24h`);
  else basisParts.push("尿量缺失");
  return {
    organ: "renal", label: "肾", score,
    basis: basisParts.join("，"),
    threshold: [crThreshold, urineThreshold].filter(Boolean).join("；"),
    missing: false,
  };
}

export function computeSofa(inputs: SofaInputs): SofaResult {
  const subScores = [
    respiratoryScore(inputs.pfRatio, inputs.respiratorySupport),
    coagulationScore(inputs.platelets),
    liverScore(inputs.bilirubin),
    cardiovascularScore(inputs.map, inputs.vasopressorDose, inputs.dopamineDose),
    cnsScore(inputs.gcs),
    renalScore(inputs.creatinine, inputs.urine24h),
  ];
  const missingOrgans = subScores.filter((s) => s.missing).map((s) => s.label);
  const total = subScores.reduce((sum, s) => sum + (s.score ?? 0), 0);
  return { subScores, total, complete: missingOrgans.length === 0, missingOrgans };
}

export interface QsofaInputs {
  rr: number | null;
  sbp: number | null;
  gcs: number | null;
}

export interface QsofaItem {
  label: string;
  basis: string;
  hit: boolean | null; // null = 缺失
}

export interface QsofaResult {
  items: QsofaItem[];
  /** 已知项命中数；complete=false 时为下限 */
  total: number;
  complete: boolean;
  /** ≥2 提示高风险 */
  highRisk: boolean;
}

export function computeQsofa(inputs: QsofaInputs): QsofaResult {
  const items: QsofaItem[] = [
    {
      label: "呼吸频率 ≥22 /min",
      basis: inputs.rr === null ? "呼吸频率缺失" : `呼吸 ${Math.round(inputs.rr)} /min`,
      hit: inputs.rr === null ? null : inputs.rr >= 22,
    },
    {
      label: "收缩压 ≤100 mmHg",
      basis: inputs.sbp === null ? "收缩压缺失" : `收缩压 ${Math.round(inputs.sbp)} mmHg`,
      hit: inputs.sbp === null ? null : inputs.sbp <= 100,
    },
    {
      label: "GCS <15",
      basis: inputs.gcs === null ? "GCS 缺失" : `GCS ${Math.round(inputs.gcs)} 分`,
      hit: inputs.gcs === null ? null : inputs.gcs < 15,
    },
  ];
  const total = items.filter((i) => i.hit === true).length;
  return {
    items,
    total,
    complete: items.every((i) => i.hit !== null),
    highRisk: total >= 2,
  };
}
