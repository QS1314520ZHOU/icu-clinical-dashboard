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

export interface CardTag {
  label: string;
  level: "info" | "low" | "medium" | "high" | "unknown";
  tooltip: string;
}

export interface Patient {
  id: string;
  /** 姓名；null = 缺失，页面显示「姓名未知」 */
  name: string | null;
  /** 年龄（岁）；null = 缺失，禁止用 0 或展示文本冒充 */
  age: number | null;
  /** 性别；未知 = 缺失，禁止默认男/女 */
  sex: "男" | "女" | "未知";
  /** 诊断；null = 缺失，页面显示「诊断未知」 */
  diagnosis: string | null;
  /** 诊疗号（真实模式适配器映射；演示模式无此字段不显示） */
  mrn?: string | null;
  /** 责任医生（真实模式映射；无则显示未知，不编造） */
  bedDoctor?: string | null;
  /** 医疗组；null/缺省 = 未知（真实模式未映射时不得默认分组） */
  medicalGroup?: string | null;
  /** 住院号（演示种子生成；真实模式无映射时为 null 显示未知） */
  admissionNo?: string | null;
  /** 卡片底部风险标签（patient_card 骨架：新/术/VTE/管/疮/养/转等） */
  cardTags?: CardTag[];
}

export interface IcuStay {
  id: string;
  patientId: string;
  /** 床位；null = 缺失，页面显示「床位未知」 */
  bed: string | null;
  /**
   * 入科时刻（ISO）；null = 入科时间未知（数据异常），
   * 禁止用 1970 或当前时间伪造，禁止参与住院时长计算。
   */
  admitTime: string | null;
  /** 出科时刻（ISO）；null/缺省 = 当前在科（多次入科时区分历史 stay） */
  dischargeTime?: string | null;
  /** 外部住院/就诊标识（encounterId 等），真实模式映射保留 */
  externalStayId?: string | null;
  /** 故事线类型，仅演示种子使用 */
  archetype: string;
}

export interface Observation {
  stayId: string;
  code: MetricCode;
  /**
   * 内部时间轴小时：入科时间已知时为入科后小时数；
   * 入科时间未知时为绝对时间 epoch 小时数（同一 stay 内口径一致，
   * 快照一律由统一 asOf 换算，禁止跨患者直接比较 hour）。
   */
  hour: number;
  /** 观测绝对时间（ISO），截面过滤以此为准 */
  time: string;
  value: number;
  unit: string;
  source: "seed" | "mimic" | "real" | "fixture";
  /** 质量状态：ok 正常；suspect 待确认（不参与评分）；缺省视为 ok */
  quality?: "ok" | "suspect";
  /** 原始值（单位换算前）；与 value（标准化值）并存可追溯，缺省=未保留 */
  rawValue?: number | null;
  /** 原始单位原文；null=上游未给单位（按标准单位假设并计数） */
  rawUnit?: string | null;
  /** 原始时间原文（时区/格式未改写）；time 为标准化 ISO */
  rawTime?: string | null;
  /** 来源系统原文（如 Java 后端 sourceSystem）；未知为 null，不编造 */
  sourceSystem?: string | null;
  /** 来源记录标识原文（sourceRecordId）；未知为 null */
  sourceRecordId?: string | null;
  /** 上游原始参数编码（如 MAP_IBP/CREA）；未知为 null */
  sourceParameterCode?: string | null;
  /** 入库/报告时间（ingestTime/reportedAt 标准化 ISO）；未知为 null */
  ingestTime?: string | null;
  /** 采集到入库延迟分钟（ingest-event）；任一时间缺失为 null，不按 0 */
  delayMinutes?: number | null;
}

export type InterventionType =
  | "ventilation" // 有创机械通气
  | "norepinephrine" // 去甲肾上腺素 µg/kg/min
  | "epinephrine" // 肾上腺素 µg/kg/min
  | "dopamine" // 多巴胺 µg/kg/min
  | "dobutamine" // 多巴酚丁胺 µg/kg/min
  | "antibiotic" // 抗生素（疑似感染事件）
  | "culture" // 血培养（疑似感染事件）
  | "fluid" // 液体复苏
  | "rrt"; // 连续肾脏替代治疗

/**
 * 血管药口径（全站统一）：升压药=去甲肾/肾上腺素/多巴胺；
 * 多巴酚丁胺为强心药，不计入升压药（Bundle 升压项、SBT 循环、
 * 总览「升压」标签均按此口径；SOFA 心血管项四药分别计分不变）。
 * dose 统一 µg/kg/min（映射层按 doseUnit 换算，未知单位剂量为 null）。
 */
export const VASOPRESSOR_TYPES: InterventionType[] = [
  "norepinephrine", "epinephrine", "dopamine",
];
export const INOTROPE_TYPES: InterventionType[] = ["dobutamine"];

/** 干预类型中文名：上游未给 label 或 label 就是英文 type 时用它，不直出英文 */
export const INTERVENTION_TYPE_LABEL: Record<InterventionType, string> = {
  ventilation: "有创机械通气",
  norepinephrine: "去甲肾上腺素",
  epinephrine: "肾上腺素",
  dopamine: "多巴胺",
  dobutamine: "多巴酚丁胺",
  antibiotic: "抗生素",
  culture: "血培养",
  fluid: "液体复苏",
  rrt: "连续肾脏替代治疗",
};

/** 干预展示名：label 为英文 type 码/缺失时映射中文，已有中文名保留 */
export function interventionLabel(
  iv: { type: InterventionType; label?: string | null },
): string {
  const label = iv.label?.trim();
  if (!label || label === iv.type
    || label in INTERVENTION_TYPE_LABEL) {
    return INTERVENTION_TYPE_LABEL[iv.type]
      ?? (label && label in INTERVENTION_TYPE_LABEL
        ? INTERVENTION_TYPE_LABEL[label as InterventionType] : "其他干预");
  }
  return label;
}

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

export interface AlertHistoryEntry {
  hour: number;
  time: string;
  kind: "triggered" | "escalated" | "status";
  level: RiskLevel;
  reason: string;
  fromStatus?: AlertStatus;
  toStatus?: AlertStatus;
  actor?: string;
}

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
  /** 疑似感染是否培养-抗生素配对（未配对为弱证据，不触发脓毒症预警） */
  infectionPaired?: boolean;
  baselineComplete?: boolean;
  urineCoverageHours?: number;
}

export interface Alert {
  id: string;
  stayId: string;
  patientId: string;
  bed: string | null;
  patientName: string | null;
  type: "sepsis" | "qsofa";
  level: RiskLevel;
  title: string;
  hour: number;
  time: string;
  status: AlertStatus;
  handledBy: string | null;
  handledAt: string | null;
  evidence: AlertEvidence;
  /** 首次触发小时（= hour，保留字段便于审计） */
  firstHour?: number;
  /** 最近一次等级升级小时，无升级为 null */
  escalatedHour?: number | null;
  episodeHour?: number | null;
  history?: AlertHistoryEntry[];
  /** 后端乐观锁版本（Java 后端预警回写 expectedVersion） */
  version?: number;
  /** 预警来源：后端权威 / 本地规则生成（真实模式降级必须标注）/ 演示生成 */
  origin?: "backend" | "local-rule" | "demo";
}

/** 映射层数据质量计数：被剔除/降级的数据必须计数提示，不得静默当正常值 */
export interface DataQuality {
  droppedUnknownCode: number;
  droppedUnknownUnit: number;
  droppedInvalidValue: number;
  droppedInvalidTime: number;
  droppedFutureTime: number;
  droppedQuality: number;
  suspectQuality: number;
  duplicateObservations: number;
  /** 同键重复但数值/单位冲突（取最后一条并计数，不静默覆盖） */
  conflictingDuplicates: number;
  assumedUnit: number;
  missingAdmitTime: number;
  missingAge: number;
  missingSex: number;
  /** 关联失败：观测/干预找不到对应患者住院，已剔除计数 */
  linkageFailures: number;
  /** 入库延迟超阈值观测数（保留使用，单独计数提示时效风险） */
  delayedObservations: number;
  /** 明确非在科状态行（invalid/invaild/wait_admitted 等）已剔除计数，不计入在科统计 */
  droppedNonAdmittedRows: number;
  /** 在院状态值无法识别行（保留展示但计数警告，不擅自定在院口径） */
  unknownAdmissionStatusRows: number;
  /** 科室/医疗组占位脏值行（标未知，不计入科室分组统计） */
  dirtyDeptRows: number;
  warnings: string[];
}

export function emptyDataQuality(): DataQuality {
  return {
    droppedUnknownCode: 0, droppedUnknownUnit: 0, droppedInvalidValue: 0,
    droppedInvalidTime: 0, droppedFutureTime: 0, droppedQuality: 0,
    suspectQuality: 0, duplicateObservations: 0, conflictingDuplicates: 0,
    assumedUnit: 0,
    missingAdmitTime: 0, missingAge: 0, missingSex: 0,
    linkageFailures: 0, delayedObservations: 0,
    droppedNonAdmittedRows: 0, unknownAdmissionStatusRows: 0,
    dirtyDeptRows: 0, warnings: [],
  };
}

/** Java 后端权威评估（真实模式正式判定只认后端；本地规则只作演示/回放） */
export interface BackendAssessment {
  source: "sepsis-java";
  patientId: string;
  stayId: string | null;
  /** 后端脓毒症判定；null = 后端未返回/不可用，不得用本地规则冒充 */
  sepsis: boolean | null;
  sofa: number | null;
  qsofa: number | null;
  level: string | null;
  ruleVersion: string | null;
  assessedAt: string | null;
  evidence: string[];
  bundle: {
    status: string | null;
    completed: number | null;
    total: number | null;
    detail: string | null;
  } | null;
  raw?: Record<string, unknown>;
}

export interface ModelStatus {
  available: boolean;
  label: string;
  detail: string | null;
  version: string | null;
}
