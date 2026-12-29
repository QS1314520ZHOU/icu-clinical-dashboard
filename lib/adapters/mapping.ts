/**
 * 真实后端响应 → 本系统数据集的字段映射（纯函数，契约测试覆盖）。
 * 口径（第三轮）：
 * - 年龄缺失 = null（禁止 0 岁），性别缺失 = 未知（禁止默认男性）；
 * - 入科时间缺失/非法 = null（禁止 1970/当前时间伪造），该 stay 的
 *   观测 hour 用绝对 epoch 小时，住院时长不计算；
 * - 未知参数编码、未知单位、质量作废、非法/未来时间、超出
 *   生理合理范围的值：剔除并计入 dataQuality，禁止静默当正常值；
 * - 单位换算集中在 convertUnit，未知单位不猜；
 * - 同一患者多次入科多 stay 并存，患者去重；
 * - 原始值/单位/时间原文与来源标识保留（rawValue/rawUnit/rawTime/
 *   sourceSystem/sourceRecordId），标准化值并存；关联失败、冲突重复、
 *   入库延迟分别计数（linkageFailures/conflictingDuplicates/
 *   delayedObservations），缺失不伪装正常。
 */
import type { ClinicalDataset } from "../clinical-engine";
import {
  buildIdentityMappings, internalPatientId, internalStayId,
} from "../identity";
import { cleanGroupLabel, isDirtyDeptCode } from "../dept-code";
import {
  METRICS, emptyDataQuality, interventionLabel,
  type Alert, type BackendAssessment, type CardTag, type DataQuality,
  type Intervention, type InterventionType, type MetricCode, type ModelStatus,
  type Observation,
} from "../types";

type Json = Record<string, unknown>;

export interface MappingOptions {
  /** 截面时间：晚于 asOf+5min 的观测视为未来时间剔除 */
  asOf?: Date;
  /** 年龄计算参考时刻，默认 asOf 或当前时间 */
  referenceTime?: Date;
}

function asArray(value: unknown, field: string): Json[] {
  if (!Array.isArray(value)) throw new Error(`后端响应字段 ${field} 不是数组`);
  return value as Json[];
}
/** 总床位：上游未给/非正数即未知 null，禁止以在院人数充当 */
function validTotalBeds(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value > 0
    ? Math.floor(value) : null;
}
function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
export function sexOf(value: unknown): "男" | "女" | "未知" {
  const v = String(value ?? "").trim().toLowerCase();
  if (["男", "male", "m", "1"].includes(v)) return "男";
  if (["女", "female", "f", "2"].includes(v)) return "女";
  return "未知";
}
export function ageOf(row: Json, reference: Date): number | null {
  const age = num(row.age);
  if (age !== null && age >= 0 && age <= 130) return Math.floor(age);
  const birthday = str(row.birthday) ?? str(row.birthDate) ?? str(row.dateOfBirth);
  if (birthday) {
    const born = new Date(birthday).getTime();
    if (Number.isFinite(born) && born <= reference.getTime()) {
      const years = Math.floor(
        (reference.getTime() - born) / (365.25 * 86400_000),
      );
      if (years >= 0 && years <= 130) return years;
    }
  }
  return null;
}
export function validTime(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  // ISO 日期逐项校验，拒绝 2026-02-31/24:00 被 Date 静默进位
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    const rt = new Date(Date.UTC(y, m - 1, d));
    if (rt.getUTCFullYear() !== y || rt.getUTCMonth() + 1 !== m
      || rt.getUTCDate() !== d) return null;
    if (iso[4] !== undefined && (Number(iso[4]) > 23 || Number(iso[5]) > 59
      || (iso[6] !== undefined && Number(iso[6]) > 59))) return null;
  }
  const time = new Date(raw).getTime();
  // 1970 前后视为占位伪造时间，按未知处理
  if (!Number.isFinite(time) || time < Date.UTC(1980, 0, 1)) return null;
  return new Date(time).toISOString();
}

/**
 * 在院状态分类（M4 防御，不擅自定在院权威口径）：
 * - 明确非在科（invalid/拼写异常 invaild/wait_admitted）剔除计数，
 *   不计入在科统计（审计：124 vs 127 差 3 人正是此类行）；
 * - discharged 且有出科时间为历史住院保留；无出科时间无法归入当前
 *   在科，剔除计数待上游核对；
 * - admitted/wait_discharged/在科等已知在科保留；
 * - 未知状态值（如 valid）保留展示但计数警告，不静默当在科或出科；
 * - 无状态字段（Java 视图）不判定，维持上游列表口径。
 */
export type AdmissionStatusClass =
  | "admitted" | "historical" | "non_admitted" | "unknown" | "absent";

const NON_ADMITTED_STATUS = new Set([
  "invalid", "invaild", "wait_admitted", "cancelled", "canceled", "void",
]);
const ADMITTED_STATUS = new Set([
  "admitted", "wait_discharged", "in_icu", "in_hospital", "在科", "在院", "住院中",
]);
const DISCHARGED_STATUS = new Set(["discharged", "discharge", "已出科", "出科"]);

export function classifyAdmissionStatus(
  row: Json, dischargeTime: string | null,
): AdmissionStatusClass {
  const raw = str(row.status) ?? str(row.patientStatus)
    ?? str(row.admissionStatus) ?? str(row.zyzt);
  if (!raw) return "absent";
  const status = raw.trim().toLowerCase();
  if (NON_ADMITTED_STATUS.has(status)) return "non_admitted";
  if (DISCHARGED_STATUS.has(status)) {
    return dischargeTime ? "historical" : "non_admitted";
  }
  if (ADMITTED_STATUS.has(status)) return "admitted";
  return "unknown";
}

/** 按状态分类计数并决定是否保留该行；剔除/未知均计数，不静默。 */
function keepAdmissionRow(
  row: Json, dischargeTime: string | null, quality: DataQuality,
): boolean {
  const cls = classifyAdmissionStatus(row, dischargeTime);
  if (cls === "non_admitted") {
    quality.droppedNonAdmittedRows++;
    return false;
  }
  if (cls === "unknown") {
    quality.unknownAdmissionStatusRows++;
    if (!quality.warnings.some((w) => w.includes("在院状态无法识别"))) {
      quality.warnings.push(
        "存在在院状态无法识别的记录，已保留展示待上游确认口径，不擅自计入或剔除",
      );
    }
  }
  return true;
}

/** 入科时间：未来时间（>asOf+5min）按未知处理计数，不伪造住院时长 */
function admitTimeOf(
  value: unknown, asOf: Date, quality: DataQuality,
): string | null {
  const time = validTime(value);
  if (time && new Date(time).getTime() > asOf.getTime() + 5 * 60_000) {
    quality.droppedFutureTime++;
    if (!quality.warnings.some((w) => w.includes("入科时间为未来时间"))) {
      quality.warnings.push("入科时间为未来时间，已按未知处理，住院时长不计算");
    }
    return null;
  }
  return time;
}

/** 生理合理范围：超出视为数据异常剔除（不参与评分） */
const PLAUSIBLE: Record<MetricCode, [number, number]> = {
  hr: [10, 300], sbp: [30, 300], dbp: [10, 200], map: [20, 250],
  rr: [0, 80], spo2: [10, 100], temp: [25, 45], gcs: [3, 15],
  lactate: [0, 30], creatinine: [0.05, 30], bilirubin: [0.05, 60],
  platelets: [0, 3000], pfRatio: [20, 1000], urine: [0, 2000], fio2: [21, 100],
};

/**
 * 单位换算到本系统标准单位。返回 null = 未知单位（剔除并计数，不猜）。
 * 空单位按标准单位接受但计 assumedUnit。
 */
export function convertUnit(
  code: MetricCode, value: number, unitRaw: string | null,
  quality: DataQuality,
): number | null {
  const unit = (unitRaw ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!unit) { quality.assumedUnit++; return value; }
  const canonical = METRICS[code].unit.toLowerCase().replace(/\s+/g, "");
  if (unit === canonical) return value;
  const table: Partial<Record<MetricCode, Record<string, (v: number) => number>>> = {
    creatinine: {
      "μmol/l": (v) => v / 88.4, "umol/l": (v) => v / 88.4,
      "µmol/l": (v) => v / 88.4, "mmol/l": (v) => v / 0.0884,
    },
    bilirubin: {
      "μmol/l": (v) => v / 17.1, "umol/l": (v) => v / 17.1,
      "µmol/l": (v) => v / 17.1, "mmol/l": (v) => v / 0.0171,
    },
    lactate: { "mg/dl": (v) => v / 9.01 },
    temp: { "°f": (v) => ((v - 32) * 5) / 9, "f": (v) => ((v - 32) * 5) / 9,
      "°c": (v) => v, "c": (v) => v, "℃": (v) => v },
    fio2: { "fraction": (v) => v * 100, "1": (v) => v * 100 },
    spo2: { "fraction": (v) => v * 100 },
    // URINE_OUTPUT 上游单位 ml 为小时尿量（Java HourlyUrineAssessment 按小时桶判定）
    urine: { "l/h": (v) => v * 1000, "ml/24h": (v) => v / 24, "ml": (v) => v },
    pfRatio: { "kpa": (v) => v * 7.50062 },
    sbp: { "kpa": (v) => v * 7.50062 },
    dbp: { "kpa": (v) => v * 7.50062 },
    map: { "kpa": (v) => v * 7.50062 },
    platelets: { "10^3/ul": (v) => v, "10^3/µl": (v) => v, "k/ul": (v) => v,
      "10^9/l": (v) => v, "×10^9/l": (v) => v, "x10^9/l": (v) => v },
    hr: { "/min": (v) => v, "次/分": (v) => v },
    rr: { "次/分": (v) => v, "bpm": (v) => v },
    gcs: { "分": (v) => v, "points": (v) => v, "score": (v) => v },
  };
  const convert = table[code]?.[unit];
  if (convert) return convert(value);
  // FiO2/SpO2 以小数形式且单位标 % 时按分数处理（0.5 -> 50%）
  if ((code === "fio2" || code === "spo2") && unit === "%" && value > 0 && value <= 1) {
    return value * 100;
  }
  return null;
}

type QualityVerdict = "ok" | "suspect" | "drop";
export function qualityOf(row: Json): QualityVerdict {
  // Java 后端 clinicalUse=context_only 的观测只作上下文，不参与评分
  if (String(row.clinicalUse ?? "") === "context_only") return "suspect";
  // 住院归属待核对（encounterLinkStatus=unconfirmed）：关联不确定，不参与评分
  if (String(row.encounterLinkStatus ?? "") === "unconfirmed") return "suspect";
  const raw = String(
    row.quality ?? row.qualityStatus ?? row.status ?? row.validity ?? "",
  ).trim().toLowerCase();
  if (!raw) return row.valid === false || row.voided === true ? "drop" : "ok";
  if (["void", "voided", "cancelled", "canceled", "invalid", "deleted",
    "作废", "无效", "已删除", "错误"].includes(raw)) return "drop";
  if (["suspect", "pending", "unconfirmed", "unverified", "待确认", "可疑", "待复核"].includes(raw)) {
    return "suspect";
  }
  if (["ok", "valid", "confirmed", "normal", "abnormal", "异常", "正常", "已确认"].includes(raw)) {
    return "ok";
  }
  // 未知质量状态不静默当正常：按待确认处理，不参与评分
  return "suspect";
}

const INTERVENTION_TYPES: InterventionType[] = [
  "ventilation", "norepinephrine", "epinephrine", "dopamine",
  "dobutamine", "antibiotic", "culture", "fluid", "rrt",
];

/** 内部 hour：入科已知用相对小时，未知用 epoch 小时（同 stay 内一致） */
export function hourForTime(admitTime: string | null, timeIso: string): number {
  const time = new Date(timeIso).getTime();
  if (admitTime) {
    return Math.floor((time - new Date(admitTime).getTime()) / 3600_000);
  }
  return Math.floor(time / 3600_000);
}

interface StayShell {
  id: string; patientId: string; bed: string | null;
  admitTime: string | null; dischargeTime: string | null;
  externalStayId: string | null; archetype: string;
}

function finalizeObservations(
  raw: Observation[], quality: DataQuality,
): Observation[] {
  const byKey = new Map<string, Observation>();
  for (const obs of raw) {
    const key = `${obs.stayId}|${obs.code}|${obs.time}`;
    const prev = byKey.get(key);
    if (prev) {
      quality.duplicateObservations++;
      // 同键数值冲突不得静默覆盖：计数并警告，仍取最后一条（上游修正语义待确认）
      if (prev.value !== obs.value || prev.rawUnit !== obs.rawUnit) {
        quality.conflictingDuplicates++;
      }
    }
    byKey.set(key, obs); // 重复观测取最后一条并计数
  }
  if (quality.conflictingDuplicates > 0) {
    quality.warnings.push(
      `同患者同指标同时刻数值冲突 ${quality.conflictingDuplicates} 条，已取最后一条，待上游核对`,
    );
  }
  return [...byKey.values()].sort(
    (a, b) => a.stayId.localeCompare(b.stayId)
      || new Date(a.time).getTime() - new Date(b.time).getTime(),
  );
}

/** 入库延迟计数阈值（分钟）：超过计 delayedObservations，观测仍保留并标注 delayMinutes */
export const DELAYED_INGEST_MINUTES = 360;

function pushObservation(
  out: Observation[], quality: DataQuality, args: {
    stay: StayShell; code: MetricCode | null; timeRaw: unknown;
    valueRaw: unknown; unitRaw: unknown; row: Json; asOf?: Date;
  },
): void {
  if (!args.code) { quality.droppedUnknownCode++; return; }
  const time = validTime(args.timeRaw);
  if (!time) { quality.droppedInvalidTime++; return; }
  if (args.asOf && new Date(time).getTime() > args.asOf.getTime() + 5 * 60_000) {
    quality.droppedFutureTime++; return;
  }
  // 异常早时间：早于入科（未知时以截面）5 年以上视为脏时间剔除计数
  // （审计实测 collectTime 最小 2000-01-09 类），不参与评分/趋势。
  const earlyBase = args.stay.admitTime
    ? new Date(args.stay.admitTime).getTime()
    : args.asOf?.getTime();
  if (earlyBase !== undefined
    && new Date(time).getTime() < earlyBase - 5 * 365 * 86400_000) {
    quality.droppedInvalidTime++; return;
  }
  const rawValue = num(args.valueRaw);
  if (rawValue === null) { quality.droppedInvalidValue++; return; }
  const verdict = qualityOf(args.row);
  if (verdict === "drop") { quality.droppedQuality++; return; }
  const rawUnit = str(args.unitRaw);
  const value = convertUnit(args.code, rawValue, rawUnit, quality);
  if (value === null) { quality.droppedUnknownUnit++; return; }
  const [lo, hi] = PLAUSIBLE[args.code];
  if (value < lo || value > hi) { quality.droppedInvalidValue++; return; }
  if (verdict === "suspect") quality.suspectQuality++;
  if (args.row.simulated === true
    && !quality.warnings.some((w) => w.includes("simulated"))) {
    quality.warnings.push("上游观测标记 simulated=true（模拟数据），真实模式须核对数据源，禁止当真实患者数据");
  }
  // 溯源：原始值/单位/时间原文与来源标识保留，标准化值并存（缺失为 null，不编造）
  const ingestTime = validTime(args.row.ingestTime)
    ?? validTime(args.row.reportedAt) ?? validTime(args.row.sampledAt);
  const delayMinutes = ingestTime
    ? Math.round((new Date(ingestTime).getTime() - new Date(time).getTime()) / 60_000)
    : null;
  if (delayMinutes !== null && delayMinutes > DELAYED_INGEST_MINUTES) {
    quality.delayedObservations++;
  }
  out.push({
    stayId: args.stay.id, code: args.code,
    hour: hourForTime(args.stay.admitTime, time),
    time, value, unit: METRICS[args.code].unit, source: "real",
    quality: verdict,
    rawValue, rawUnit,
    rawTime: str(args.timeRaw),
    sourceSystem: str(args.row.sourceSystem) ?? str(args.row.source_system),
    sourceRecordId: str(args.row.sourceRecordId) ?? str(args.row.source_record_id),
    sourceParameterCode: str(args.row.sourceParameterCode)
      ?? str(args.row.parameterCode) ?? str(args.row.code),
    ingestTime, delayMinutes,
  });
}

function doseOf(row: Json, quality: DataQuality): number | null {
  const dose = num(row.dose);
  if (dose === null) return null;
  if (dose < 0 || dose > 100) {
    quality.warnings.push("血管活性药剂量超出合理范围，已按未知处理");
    return null;
  }
  const unit = (str(row.doseUnit) ?? "").toLowerCase().replace(/\s+/g, "");
  if (!unit || unit.includes("µg/kg/min") || unit.includes("ug/kg/min")
    || unit.includes("mcg/kg/min")) return dose;
  if (unit.includes("ng/kg/min")) return dose / 1000;
  if (unit.includes("mg/kg/h")) return (dose * 1000) / 60;
  quality.warnings.push(`未知剂量单位 ${unit}，剂量按未知处理`);
  return null;
}

export function mapClinicalDataset(
  body: unknown, options: MappingOptions = {},
): ClinicalDataset {
  const root = body as Json;
  const patientRows = asArray(root.patients, "patients");
  const stayRows = asArray(root.stays, "stays");
  const obsRows = asArray(root.observations ?? [], "observations");
  const ivRows = asArray(root.interventions ?? [], "interventions");
  const quality = emptyDataQuality();
  const reference = options.referenceTime ?? options.asOf ?? new Date();
  // 未来时间剔除默认以当前时刻为截面，调用方未传 asOf 也不得放行未来观测
  const asOf = options.asOf ?? reference;

  const patientByExt = new Map(patientRows.map((p) => [String(p.externalPatientId ?? ""), p]));
  const rawStayPatientIds = new Set(
    stayRows.map((s) => String(s.externalPatientId ?? "")),
  );
  const keptStayRows = stayRows.filter((s) => keepAdmissionRow(
    { ...patientByExt.get(String(s.externalPatientId ?? "")), ...s },
    validTime(s.dischargeTime), quality,
  ));
  const mappings = buildIdentityMappings(keptStayRows.map((s) => ({
    externalPatientId: String(s.externalPatientId ?? ""),
    externalStayId: str(s.externalStayId),
    mrn: str(patientByExt.get(String(s.externalPatientId ?? ""))?.mrn),
    bed: str(s.bed),
    admitTime: validTime(s.admitTime),
    dischargeTime: validTime(s.dischargeTime),
  })));
  const mappingByStayKey = new Map(
    mappings.map((m) => [m.externalStayId ?? m.externalPatientId, m]),
  );

  const seenPatients = new Set<string>();
  const patients: import("../types").Patient[] = [];
  for (const p of patientRows) {
    const extId = String(p.externalPatientId ?? "");
    if (!mappings.some((m) => m.externalPatientId === extId)) {
      // 住院行因明确非在科状态被剔除的患者不计入在科统计（已计数）；
      // 原始响应本就无住院记录属契约破坏，仍拒绝映射。
      if (rawStayPatientIds.has(extId)) continue;
      throw new Error(`患者 ${extId} 无对应住院记录，拒绝映射`);
    }
    const patientId = internalPatientId(extId);
    if (seenPatients.has(patientId)) continue;
    seenPatients.add(patientId);
    const age = ageOf(p, reference);
    const sex = sexOf(p.sex ?? p.gender);
    if (age === null) quality.missingAge++;
    if (sex === "未知") quality.missingSex++;
    patients.push({
      id: patientId,
      name: str(p.name),
      age, sex,
      diagnosis: str(p.diagnosis),
      mrn: str(p.mrn),
      bedDoctor: str(p.bedDoctor),
      cardTags: Array.isArray(p.cardTags) ? (p.cardTags as CardTag[]) : undefined,
    });
  }

  const stays: StayShell[] = keptStayRows.map((s, i) => {
    const mapping = mappings[i];
    const admitTime = admitTimeOf(s.admitTime, asOf, quality);
    if (!admitTime) quality.missingAdmitTime++;
    return {
      id: mapping.stayId, patientId: mapping.patientId,
      bed: str(s.bed), admitTime,
      dischargeTime: validTime(s.dischargeTime),
      externalStayId: mapping.externalStayId ?? null, archetype: "real",
    };
  });
  const stayByKey = new Map(
    stays.map((s, i) => [mappings[i].externalStayId ?? mappings[i].externalPatientId, s]),
  );

  const rawObs: Observation[] = [];
  for (const o of obsRows) {
    const stay = stayByKey.get(str(o.externalStayId) ?? "");
    if (!stay) { quality.linkageFailures++; continue; }
    const codeRaw = str(o.code);
    pushObservation(rawObs, quality, {
      stay, code: codeRaw && codeRaw in METRICS ? codeRaw as MetricCode : null,
      timeRaw: o.time, valueRaw: o.value, unitRaw: o.unit, row: o, asOf,
    });
  }

  const interventions: Intervention[] = [];
  ivRows.forEach((iv, i) => {
    const stay = stayByKey.get(str(iv.externalStayId) ?? "");
    const type = str(iv.type) as InterventionType | null;
    const startTime = validTime(iv.startTime);
    if (!stay) { quality.linkageFailures++; return; }
    if (!type || !INTERVENTION_TYPES.includes(type) || !startTime) {
      quality.warnings.push("干预记录类型/开始时间非法，已剔除");
      return;
    }
    if (new Date(startTime).getTime() > asOf.getTime() + 5 * 60_000) {
      quality.droppedFutureTime++;
      return;
    }
    const endTime = validTime(iv.endTime);
    interventions.push({
      id: `${stay.id}-iv${i + 1}`, stayId: stay.id, type,
      label: interventionLabel({ type, label: str(iv.label) }),
      startHour: hourForTime(stay.admitTime, startTime),
      endHour: endTime ? hourForTime(stay.admitTime, endTime) : null,
      dose: doseOf(iv, quality), doseUnit: str(iv.doseUnit), note: str(iv.note) ?? "",
    });
  });

  return {
    patients, stays, observations: finalizeObservations(rawObs, quality),
    interventions,
    // 上游未给总床位即未知（null），禁止以在院人数充当（空床/使用率随之未知）
    totalBeds: validTotalBeds(num(root.totalBeds)),
    anchorTime: null,
    vasoKnown: root.vasoKnown === true,
    ventilationKnown: root.ventilationKnown === true,
    dataQuality: quality,
    externalIdByPatientId: new Map(
      mappings.map((m) => [m.patientId, m.externalPatientId]),
    ),
  };
}

/** patient_card 卡片接口映射：只有卡片字段，时序为空，评分明确不完整。 */
export function mapPatientCardDashboard(
  body: unknown, totalBeds?: number, options: MappingOptions = {},
): ClinicalDataset {
  const allRows = asArray(body, "patients");
  const quality = emptyDataQuality();
  const reference = options.referenceTime ?? options.asOf ?? new Date();
  const asOf = options.asOf ?? reference;
  const rows = allRows.filter((p) => keepAdmissionRow(
    p, validTime(p.dischargeTime) ?? validTime(p.icuDischargeTime), quality,
  ));
  const mappings = buildIdentityMappings(rows.map((p) => ({
    externalPatientId: String(p.id ?? p.patientId ?? ""),
    externalStayId: str(p.patientId) ?? str(p.id),
    mrn: str(p.mrn),
    bed: str(p.hisBed ?? p.bed),
    admitTime: validTime(p.icuAdmissionTime) ?? validTime(p.admissionTime),
    dischargeTime: validTime(p.dischargeTime) ?? validTime(p.icuDischargeTime),
  })));

  const tag = (label: string, risk: unknown): CardTag | null => {
    if (!risk || typeof risk !== "object") return null;
    const r = risk as Json;
    const level = str(r.level);
    return {
      label,
      level: level === "high" || level === "medium" || level === "low" ? level : "unknown",
      tooltip: `${label}：${str(r.result) ?? "未分级"}${r.score != null ? `，评分 ${r.score}` : ""}`,
    };
  };

  const seen = new Set<string>();
  const patients: import("../types").Patient[] = [];
  const stays: StayShell[] = [];
  rows.forEach((p, i) => {
    const mapping = mappings[i];
    if (!seen.has(mapping.patientId)) {
      seen.add(mapping.patientId);
      const tags: CardTag[] = [];
      if (p.newAdmission) tags.push({ label: "新", level: "info", tooltip: "新入科" });
      if (p.surgeryAdmission) tags.push({ label: "术", level: "info", tooltip: "入科类型：手术" });
      const vte = tag("VTE", p.vteRisk); if (vte) tags.push(vte);
      const pipe = tag("管", p.pipeRisk); if (pipe) tags.push(pipe);
      const pressure = tag("疮", p.pressureDamageRisk); if (pressure) tags.push(pressure);
      const nutrition = tag("养", p.nutritionRisk); if (nutrition) tags.push(nutrition);
      if (p.transferIn) tags.push({ label: "转", level: "info", tooltip: "入科类型包含转入" });
      const age = ageOf(p, reference);
      const sex = sexOf(p.gender ?? p.sex);
      if (age === null) quality.missingAge++;
      if (sex === "未知") quality.missingSex++;
      patients.push({
        id: mapping.patientId,
        name: str(p.name),
        age, sex,
        diagnosis: str(p.clinicalDiagnosis) ?? str(p.admissionDiagnosis),
        mrn: str(p.mrn),
        bedDoctor: str(p.bedDoctor),
        // patient_card Patient.medicalGroup（大交班分组）；缺失/占位脏值为
        // null 显示未知，不默认分组、不计入分组统计（M16）
        medicalGroup: (() => {
          const group = cleanGroupLabel(p.medicalGroup);
          if (!group && str(p.medicalGroup)) quality.dirtyDeptRows++;
          if (isDirtyDeptCode(p.deptCode ?? p.departmentCode)) {
            quality.dirtyDeptRows++;
          }
          return group;
        })(),
        cardTags: tags,
      });
    }
    const admitTime = admitTimeOf(
      validTime(p.icuAdmissionTime) ?? validTime(p.admissionTime), asOf, quality,
    );
    if (!admitTime) quality.missingAdmitTime++;
    stays.push({
      id: mapping.stayId, patientId: mapping.patientId,
      bed: str(p.hisBed ?? p.bed), admitTime,
      dischargeTime: validTime(p.dischargeTime) ?? validTime(p.icuDischargeTime),
      externalStayId: mapping.externalStayId ?? null, archetype: "real",
    });
  });

  return {
    patients, stays, observations: [], interventions: [],
    totalBeds: validTotalBeds(totalBeds ?? null),
    anchorTime: null, vasoKnown: false, ventilationKnown: false,
    dataQuality: quality,
    externalIdByPatientId: new Map(
      mappings.map((m) => [m.patientId, m.externalPatientId]),
    ),
  };
}

export function unwrapEnvelope(body: unknown): unknown {
  const root = body as Json;
  if (root && typeof root === "object" && "data" in root && "code" in root) {
    if (root.code !== "OK") {
      throw new Error(`后端返回错误：${String(root.message ?? root.code)}`);
    }
    return root.data;
  }
  return body;
}

const PARAMETER_CODE_MAP: Record<string, MetricCode> = {
  HR: "hr", SBP: "sbp", SBP_IBP: "sbp", SBP_NIBP: "sbp",
  DBP: "dbp", DBP_IBP: "dbp", DBP_NIBP: "dbp",
  MAP: "map", MAP_IBP: "map", MAP_NIBP: "map",
  RR: "rr", SPO2: "spo2", TEMP: "temp", GCS: "gcs",
  LACTATE: "lactate", CREA: "creatinine", TBIL: "bilirubin",
  PLT: "platelets", PF_RATIO: "pfRatio", URINE_OUTPUT: "urine", FIO2: "fio2",
};

export function mapSepsisJavaDataset(
  patientItems: unknown,
  observationsByPatient: Map<string, unknown>,
  options: MappingOptions = {},
): ClinicalDataset {
  const allRows = asArray(patientItems, "patients.items");
  const quality = emptyDataQuality();
  const reference = options.referenceTime ?? options.asOf ?? new Date();
  const asOf = options.asOf ?? reference;
  const rows = allRows.filter((p) => {
    if (isDirtyDeptCode(p.deptCode ?? p.departmentCode)) {
      quality.dirtyDeptRows++;
    }
    return keepAdmissionRow(p, validTime(p.dischargedAt), quality);
  });
  const mappings = buildIdentityMappings(rows.map((p) => ({
    externalPatientId: String(p.id ?? ""),
    externalStayId: str(p.encounterId),
    mrn: str(p.mrn),
    bed: str(p.bed),
    admitTime: validTime(p.admittedAt),
    dischargeTime: validTime(p.dischargedAt),
  })));

  const seen = new Set<string>();
  const patients: import("../types").Patient[] = [];
  const stays: StayShell[] = [];
  rows.forEach((p, i) => {
    const mapping = mappings[i];
    if (!seen.has(mapping.patientId)) {
      seen.add(mapping.patientId);
      const age = ageOf(p, reference);
      const sex = sexOf(p.sex ?? p.gender);
      if (age === null) quality.missingAge++;
      if (sex === "未知") quality.missingSex++;
      patients.push({
        id: mapping.patientId,
        name: str(p.label) ?? str(p.name),
        age, sex,
        diagnosis: str(p.diagnosis),
        mrn: str(p.mrn),
        bedDoctor: str(p.bedDoctor),
      });
    }
    const admitTime = admitTimeOf(p.admittedAt, asOf, quality);
    if (!admitTime) quality.missingAdmitTime++;
    stays.push({
      id: mapping.stayId, patientId: mapping.patientId,
      bed: str(p.bed), admitTime,
      dischargeTime: validTime(p.dischargedAt),
      externalStayId: mapping.externalStayId ?? null, archetype: "real",
    });
  });
  // 观测按外部患者 id 索引；多次入科时归入当前 stay（后端按患者返回时序，
  // 无法区分历史 stay 的观测不串入历史 stay，并在质量警告中说明）
  const currentStayByPatient = new Map<string, StayShell>();
  mappings.forEach((m, i) => {
    if (m.current || !currentStayByPatient.has(m.externalPatientId)) {
      currentStayByPatient.set(m.externalPatientId, stays[i]);
    }
  });
  const multiStay = new Set(
    mappings.filter((m, i) => mappings.findIndex(
      (x) => x.externalPatientId === m.externalPatientId,
    ) !== i).map((m) => m.externalPatientId),
  );
  if (multiStay.size) {
    quality.warnings.push(
      "存在多次入科患者：后端按患者返回的时序归入当前住院，历史住院不串数据",
    );
  }

  const rawObs: Observation[] = [];
  for (const [externalPatientId, body] of observationsByPatient) {
    const stay = currentStayByPatient.get(externalPatientId);
    if (!stay) { quality.linkageFailures++; continue; }
    const items = asArray((unwrapEnvelope(body) as Json)?.items ?? [], "clinical-data.items");
    for (const o of items) {
      pushObservation(rawObs, quality, {
        stay,
        code: PARAMETER_CODE_MAP[String(o.parameterCode ?? "").toUpperCase()] ?? null,
        timeRaw: o.eventTime ?? o.time ?? o.observedAt,
        valueRaw: o.value, unitRaw: o.unit, row: o, asOf,
      });
    }
  }

  return {
    patients, stays, observations: finalizeObservations(rawObs, quality),
    interventions: [],
    // Java 后端患者列表不带总床位：未知，不以在院人数充当
    totalBeds: null,
    anchorTime: null,
    vasoKnown: false, ventilationKnown: false,
    dataQuality: quality,
    externalIdByPatientId: new Map(
      mappings.map((m) => [m.patientId, m.externalPatientId]),
    ),
  };
}

export function mapSepsisJavaAlerts(body: unknown): Alert[] {
  const data = unwrapEnvelope(body) as Json;
  const rows = asArray(data?.items ?? [], "alerts.items");
  const statusMap: Record<string, Alert["status"]> = {
    pending: "pending", deferred: "pending", acknowledged: "acknowledged",
    confirmed: "resolved", rejected: "ignored", closed: "resolved",
  };
  return rows.map((a) => {
    const severity = String(a.severity ?? "").toLowerCase();
    const level = severity.includes("high") || severity.includes("critical")
      ? "high" as const : severity.includes("warn") || severity.includes("medium")
        ? "warn" as const : "watch" as const;
    const created = validTime(a.createdAt) ?? validTime(a.triggeredAt);
    const externalPatientId = String(a.patientId ?? "");
    const externalStayId = str(a.encounterId);
    return {
      id: String(a.id ?? ""),
      // 与患者/住院映射共用同一内部 id 生成规则，禁止三处不一致
      stayId: internalStayId(externalPatientId, externalStayId),
      patientId: internalPatientId(externalPatientId),
      bed: str(a.bed),
      patientName: String(a.patientLabel ?? a.patientName ?? ""),
      type: String(a.kind ?? a.type ?? "").toLowerCase().includes("qsofa")
        ? "qsofa" as const : "sepsis" as const,
      level,
      title: String(a.reason ?? a.title ?? a.kind ?? "预警"),
      hour: 0,
      time: created ?? "",
      status: statusMap[String(a.status ?? "pending").toLowerCase()] ?? "pending",
      handledBy: str(a.reviewedBy),
      handledAt: validTime(a.reviewedAt) ?? validTime(a.acknowledgedAt),
      version: num(a.version) ?? undefined,
      history: [],
      evidence: {
        reason: String(a.reason ?? ""),
        baselineSofa: num(a.baselineSofa), currentSofa: num(a.currentSofa ?? a.sofa),
        sofaDelta: num(a.sofaDelta),
        suspectedInfectionHour: null, lactate: num(a.lactate),
        map: num(a.map), urine: num(a.urine), qsofa: num(a.qsofa),
        window: "Java 后端预警（权威）",
        missing: created ? [] : ["触发时间未知"],
      },
    };
  });
}

/** 后端评估映射：按 Java sepsis-assessment 实际 DTO（见 docs/JAVA_API.md）。
 * 后端无 SOFA 自动评分、无感染确诊结论：sofa 保持 null，
 * sepsis 只在 screeningStatus=review_required 时为 true（需复核），
 * not_triggered 为 false，insufficient_data/unavailable 为 null。 */
export function mapBackendAssessment(
  body: unknown, externalPatientId: string, externalStayId?: string | null,
): BackendAssessment {
  const data = (unwrapEnvelope(body) ?? {}) as Json;
  const status = str(data.screeningStatus);
  const findings = Array.isArray(data.findings) ? data.findings as Json[] : [];
  const evidence = findings.map((f) => {
    const label = str(f.label) ?? str(f.code) ?? "证据";
    const reason = str(f.reason);
    const value = num(f.value);
    return [label, value !== null ? `${value}${str(f.unit) ?? ""}` : null, reason]
      .filter(Boolean).join(" ");
  });
  const missing = Array.isArray(data.missingFeatures)
    ? data.missingFeatures.map(String) : [];
  if (missing.length) evidence.push(`缺失：${missing.join("、")}`);
  if (str(data.message)) evidence.push(str(data.message)!);
  return {
    source: "sepsis-java",
    patientId: internalPatientId(externalPatientId),
    stayId: externalStayId
      ? internalStayId(externalPatientId, externalStayId) : null,
    sepsis: status === "review_required" ? true
      : status === "not_triggered" ? false : null,
    sofa: null,
    qsofa: num(data.qsofa),
    level: str(data.screeningLabel) ?? status,
    ruleVersion: str(data.engine) ?? str(data.ruleVersion),
    assessedAt: validTime(data.asOf) ?? validTime(data.assessedAt),
    evidence,
    bundle: null,
  };
}

export function mapModelStatus(body: unknown): ModelStatus {
  const data = (unwrapEnvelope(body) ?? {}) as Json;
  const ready = data.realModelRunning === true
    || data.ready === true || data.available === true
    || String(data.status ?? "").toLowerCase() === "ready";
  return {
    available: ready,
    label: ready ? "模型可用" : "模型不可用",
    detail: str(data.reason) ?? str(data.detail) ?? str(data.message)
      ?? (str(data.modelStatus) ? `模型状态：${str(data.modelStatus)}` : null),
    version: str(data.version) ?? str(data.modelVersion),
  };
}
