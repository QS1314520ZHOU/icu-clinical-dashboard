/** 领域类型：结构对齐 MIMIC-IV（patients / icustays / chartevents+labevents / 干预）。 */

export type MetricCode =
  | "hr" // 心率 bpm
  | "sbp" // 收缩压 mmHg
  | "dbp" // 舒张压 mmHg
  | "map" // 平均动脉压 mmHg
  | "rr" // 呼吸频率 /min
  | "spo2" // 血氧饱和度 %
  | "temp" // 体温 ℃
  | "gcs" // 格拉斯哥昏迷评分
  | "lactate" // 乳酸 mmol/L
  | "creatinine" // 肌酐 mg/dL
  | "bilirubin" // 总胆红素 mg/dL
  | "platelets" // 血小板 ×10^9/L
  | "pfRatio" // PaO2/FiO2 mmHg
  | "urine" // 尿量 mL/h
  | "fio2"; // 吸入氧浓度 %

export interface MetricMeta {
  code: MetricCode;
  label: string;
  unit: string;
  /** 参考范围 [低, 高]，超出标异常；null 表示不判定 */
  ref: [number, number] | null;
  decimals: number;
}

export const METRICS: Record<MetricCode, MetricMeta> = {
  hr: { code: "hr", label: "心率", unit: "bpm", ref: [60, 100], decimals: 0 },
  sbp: { code: "sbp", label: "收缩压", unit: "mmHg", ref: [90, 140], decimals: 0 },
  dbp: { code: "dbp", label: "舒张压", unit: "mmHg", ref: [60, 90], decimals: 0 },
  map: { code: "map", label: "MAP", unit: "mmHg", ref: [65, 105], decimals: 0 },
  rr: { code: "rr", label: "呼吸", unit: "/min", ref: [12, 20], decimals: 0 },
  spo2: { code: "spo2", label: "SpO₂", unit: "%", ref: [94, 100], decimals: 0 },
  temp: { code: "temp", label: "体温", unit: "℃", ref: [36, 37.5], decimals: 1 },
  gcs: { code: "gcs", label: "GCS", unit: "分", ref: [15, 15], decimals: 0 },
  lactate: { code: "lactate", label: "乳酸", unit: "mmol/L", ref: [0.5, 2], decimals: 1 },
  creatinine: { code: "creatinine", label: "肌酐", unit: "mg/dL", ref: [0.5, 1.2], decimals: 2 },
  bilirubin: { code: "bilirubin", label: "胆红素", unit: "mg/dL", ref: [0.2, 1.2], decimals: 1 },
  platelets: { code: "platelets", label: "血小板", unit: "×10⁹/L", ref: [150, 400], decimals: 0 },
  pfRatio: { code: "pfRatio", label: "PaO₂/FiO₂", unit: "mmHg", ref: [300, 500], decimals: 0 },
  urine: { code: "urine", label: "尿量", unit: "mL/h", ref: [30, 200], decimals: 0 },
  fio2: { code: "fio2", label: "FiO₂", unit: "%", ref: [21, 60], decimals: 0 },
};

export interface Patient {
  id: string;
  name: string;
  age: number;
  sex: "男" | "女";
  diagnosis: string;
}

export interface IcuStay {
  id: string;
  patientId: string;
  bed: string;
  /** 入科时刻（演示锚点，ISO） */
  admitTime: string;
  /** 故事线类型，仅演示种子使用 */
  archetype: string;
}

export interface Observation {
  stayId: string;
  code: MetricCode;
  /** 入科后第几小时（0–47） */
  hour: number;
  time: string;
  value: number;
  unit: string;
  source: "seed" | "mimic";
}

export type InterventionType =
  | "ventilation" // 有创机械通气
  | "norepinephrine" // 去甲肾上腺素 µg/kg/min
  | "antibiotic" // 抗生素（疑似感染事件）
  | "culture" // 血培养（疑似感染事件）
  | "fluid" // 液体复苏
  | "rrt"; // 连续肾脏替代治疗

export interface Intervention {
  id: string;
  stayId: string;
  type: InterventionType;
  label: string;
  startHour: number;
  endHour: number | null;
  dose: number | null;
  doseUnit: string | null;
  note: string;
}

export type RiskLevel = "high" | "warn" | "watch" | "stable";

export const RISK_LABEL: Record<RiskLevel, string> = {
  high: "高风险",
  warn: "警告",
  watch: "关注",
  stable: "稳定",
};

export type AlertStatus = "pending" | "acknowledged" | "ignored" | "resolved";

export const ALERT_STATUS_LABEL: Record<AlertStatus, string> = {
  pending: "未处理",
  acknowledged: "已确认",
  ignored: "已忽略",
  resolved: "已处置",
};

export interface AlertEvidence {
  reason: string;
  baselineSofa: number | null;
  currentSofa: number | null;
  sofaDelta: number | null;
  suspectedInfectionHour: number | null;
  lactate: number | null;
  map: number | null;
  urine: number | null;
  qsofa: number | null;
  window: string;
  missing: string[];
}

export interface Alert {
  id: string;
  stayId: string;
  patientId: string;
  bed: string;
  patientName: string;
  type: "sepsis" | "qsofa";
  level: RiskLevel;
  title: string;
  hour: number;
  time: string;
  status: AlertStatus;
  handledBy: string | null;
  handledAt: string | null;
  evidence: AlertEvidence;
}
