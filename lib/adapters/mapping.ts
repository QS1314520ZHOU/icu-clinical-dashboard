/**
 * 真实后端响应 → 本系统数据集的字段映射（纯函数，契约测试覆盖）。
 * 支持两种形状：
 * A. 本系统临床数据集契约 GET /api/clinical/dataset（见 README 待医院接口清单）；
 * B. patient_card 患者卡片接口 GET /api/patients/dashboard/{deptCode}
 *    （SmartCare patient 集合映射，只有卡片字段、无时序观测，
 *     评分将明确显示不完整，不编造生命体征）。
 * 映射做字段校验：缺关键标识直接抛错，不静默生成假患者。
 */
import type { ClinicalDataset } from "../clinical-engine";
import { buildIdentityMappings } from "../identity";
import {
  METRICS, type CardTag, type Intervention, type InterventionType,
  type MetricCode, type Observation,
} from "../types";

type Json = Record<string, unknown>;

function asArray(value: unknown, field: string): Json[] {
  if (!Array.isArray(value)) throw new Error(`后端响应字段 ${field} 不是数组`);
  return value as Json[];
}
function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function sexOf(value: unknown): "男" | "女" {
  const v = String(value ?? "");
  return v === "女" || v.toLowerCase() === "female" ? "女" : "男";
}
function ageOf(row: Json): number {
  const age = num(row.age);
  if (age !== null) return Math.round(age);
  const birthday = str(row.birthday);
  if (birthday) {
    const years = (Date.now() - new Date(birthday).getTime()) / (365.25 * 86400_000);
    if (Number.isFinite(years) && years >= 0) return Math.floor(years);
  }
  return 0;
}

const INTERVENTION_TYPES: InterventionType[] = [
  "ventilation", "norepinephrine", "epinephrine", "dopamine",
  "dobutamine", "antibiotic", "culture", "fluid", "rrt",
];

export function mapClinicalDataset(body: unknown): ClinicalDataset {
  const root = body as Json;
  const patientRows = asArray(root.patients, "patients");
  const stayRows = asArray(root.stays, "stays");
  const obsRows = asArray(root.observations ?? [], "observations");
  const ivRows = asArray(root.interventions ?? [], "interventions");

  const mappings = buildIdentityMappings(stayRows.map((s) => ({
    externalPatientId: String(s.externalPatientId ?? ""),
    externalStayId: str(s.externalStayId),
    mrn: str(patientRows.find((p) => p.externalPatientId === s.externalPatientId)?.mrn),
    bed: String(s.bed ?? ""),
  })));
  const byExternalStay = new Map(mappings.map((m) => [m.externalStayId ?? m.externalPatientId, m]));
  const byExternalPatient = new Map(mappings.map((m) => [m.externalPatientId, m]));

  const patients = patientRows.map((p) => {
    const extId = String(p.externalPatientId ?? "");
    const mapping = byExternalPatient.get(extId);
    if (!mapping) throw new Error(`患者 ${extId} 无对应住院记录，拒绝映射`);
    return {
      id: mapping.patientId,
      name: str(p.name) ?? "未命名",
      age: ageOf(p),
      sex: sexOf(p.sex ?? p.gender),
      diagnosis: str(p.diagnosis) ?? "",
      mrn: str(p.mrn),
      bedDoctor: str(p.bedDoctor),
      cardTags: Array.isArray(p.cardTags) ? (p.cardTags as CardTag[]) : undefined,
    };
  });

  const stays = stayRows.map((s) => {
    const mapping = byExternalStay.get(str(s.externalStayId) ?? String(s.externalPatientId ?? ""))!;
    const admitTime = str(s.admitTime);
    if (!admitTime || Number.isNaN(new Date(admitTime).getTime())) {
      throw new Error(`住院 ${mapping.stayId} 入科时间缺失或非法`);
    }
    return {
      id: mapping.stayId, patientId: mapping.patientId,
      bed: String(s.bed ?? ""), admitTime, archetype: "real",
    };
  });
  const admitByStay = new Map(stays.map((s) => [s.id, new Date(s.admitTime).getTime()]));
  const hourOf = (stayId: string, time: string): number =>
    Math.max(0, Math.floor((new Date(time).getTime() - (admitByStay.get(stayId) ?? 0)) / 3600_000));

  const observations: Observation[] = [];
  for (const o of obsRows) {
    const mapping = byExternalStay.get(str(o.externalStayId) ?? "");
    const code = str(o.code) as MetricCode | null;
    const time = str(o.time);
    const value = num(o.value);
    if (!mapping || !code || !(code in METRICS) || !time || value === null) continue;
    observations.push({
      stayId: mapping.stayId, code, hour: hourOf(mapping.stayId, time),
      time: new Date(time).toISOString(), value,
      unit: str(o.unit) ?? METRICS[code].unit, source: "real",
    });
  }

  const interventions: Intervention[] = [];
  ivRows.forEach((iv, i) => {
    const mapping = byExternalStay.get(str(iv.externalStayId) ?? "");
    const type = str(iv.type) as InterventionType | null;
    const startTime = str(iv.startTime);
    if (!mapping || !type || !INTERVENTION_TYPES.includes(type) || !startTime) return;
    const endTime = str(iv.endTime);
    interventions.push({
      id: `${mapping.stayId}-iv${i + 1}`, stayId: mapping.stayId, type,
      label: str(iv.label) ?? type,
      startHour: hourOf(mapping.stayId, startTime),
      endHour: endTime ? hourOf(mapping.stayId, endTime) : null,
      dose: num(iv.dose), doseUnit: str(iv.doseUnit), note: str(iv.note) ?? "",
    });
  });

  return {
    patients, stays, observations, interventions,
    totalBeds: num(root.totalBeds) ?? stays.length,
    anchorTime: null,
    vasoKnown: root.vasoKnown === true,
    ventilationKnown: root.ventilationKnown === true,
  };
}

/** patient_card 卡片接口映射：只有卡片字段，时序为空，评分明确不完整。 */
export function mapPatientCardDashboard(body: unknown, totalBeds?: number): ClinicalDataset {
  const rows = asArray(body, "patients");
  const mappings = buildIdentityMappings(rows.map((p) => ({
    externalPatientId: String(p.id ?? p.patientId ?? ""),
    externalStayId: str(p.patientId) ?? str(p.id),
    mrn: str(p.mrn),
    bed: String(p.hisBed ?? p.bed ?? ""),
  })));
  const byExt = new Map(mappings.map((m) => [m.externalPatientId, m]));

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

  const patients = rows.map((p) => {
    const mapping = byExt.get(String(p.id ?? p.patientId ?? ""))!;
    const tags: CardTag[] = [];
    if (p.newAdmission) tags.push({ label: "新", level: "info", tooltip: "新入科" });
    if (p.surgeryAdmission) tags.push({ label: "术", level: "info", tooltip: "入科类型：手术" });
    const vte = tag("VTE", p.vteRisk); if (vte) tags.push(vte);
    const pipe = tag("管", p.pipeRisk); if (pipe) tags.push(pipe);
    const pressure = tag("疮", p.pressureDamageRisk); if (pressure) tags.push(pressure);
    const nutrition = tag("养", p.nutritionRisk); if (nutrition) tags.push(nutrition);
    if (p.transferIn) tags.push({ label: "转", level: "info", tooltip: "入科类型包含转入" });
    return {
      id: mapping.patientId,
      name: str(p.name) ?? "未命名",
      age: ageOf(p),
      sex: sexOf(p.gender),
      diagnosis: str(p.clinicalDiagnosis) ?? str(p.admissionDiagnosis) ?? "",
      mrn: str(p.mrn),
      bedDoctor: str(p.bedDoctor),
      cardTags: tags,
    };
  });

  const stays = rows.map((p) => {
    const mapping = byExt.get(String(p.id ?? p.patientId ?? ""))!;
    const admit = str(p.icuAdmissionTime) ?? str(p.admissionTime);
    return {
      id: mapping.stayId, patientId: mapping.patientId,
      bed: String(p.hisBed ?? p.bed ?? ""),
      admitTime: admit && !Number.isNaN(new Date(admit).getTime())
        ? new Date(admit).toISOString() : new Date(0).toISOString(),
      archetype: "real",
    };
  });

  return {
    patients, stays, observations: [], interventions: [],
    totalBeds: totalBeds ?? stays.length,
    anchorTime: null, vasoKnown: false, ventilationKnown: false,
  };
}

/**
 * icu-sepsis-intelligence Java 后端映射（/api/v1，Envelope 信封）。
 * 患者视图只有 label/bed/department/admittedAt（脱敏），年龄性别诊断
 * 不编造；观测 parameterCode 按后端 ClinicalRules/PatientContextBuilder
 * 的编码表映射，肌酐/胆红素做 μmol/L → mg/dL 单位换算。
 */
export function unwrapEnvelope(body: unknown): unknown {
  const root = body as Json;
  if (root && typeof root === "object" && "data" in root && "code" in root) {
    if (root.code !== "OK") throw new Error(`后端返回错误：${String(root.message ?? root.code)}`);
    return root.data;
  }
  return body;
}

const PARAMETER_CODE_MAP: Record<string, MetricCode> = {
  HR: "hr", SBP: "sbp", SBP_IBP: "sbp", SBP_NIBP: "sbp",
  MAP: "map", MAP_IBP: "map", MAP_NIBP: "map",
  RR: "rr", SPO2: "spo2", TEMP: "temp", GCS: "gcs",
  LACTATE: "lactate", CREA: "creatinine", TBIL: "bilirubin",
  PLT: "platelets", PF_RATIO: "pfRatio", URINE_OUTPUT: "urine", FIO2: "fio2",
};

export function mapSepsisJavaDataset(
  patientItems: unknown,
  observationsByPatient: Map<string, unknown>,
): ClinicalDataset {
  const rows = asArray(patientItems, "patients.items");
  const mappings = buildIdentityMappings(rows.map((p) => ({
    externalPatientId: String(p.id ?? ""),
    externalStayId: str(p.encounterId),
    bed: String(p.bed ?? ""),
  })));
  const byExt = new Map(mappings.map((m) => [m.externalPatientId, m]));

  const patients = rows.map((p) => {
    const mapping = byExt.get(String(p.id ?? ""))!;
    return {
      id: mapping.patientId,
      name: str(p.label) ?? "未命名",
      age: num(p.age) === null ? null : Math.round(num(p.age)!),
      sex: (str(p.sex) ?? str(p.gender)) ? sexOf(p.sex ?? p.gender) : "未知" as const,
      diagnosis: str(p.diagnosis) ?? "",
      mrn: str(p.mrn),
      bedDoctor: str(p.bedDoctor),
    };
  });
  const stays = rows.map((p) => {
    const mapping = byExt.get(String(p.id ?? ""))!;
    const admitted = str(p.admittedAt);
    return {
      id: mapping.stayId, patientId: mapping.patientId,
      bed: String(p.bed ?? ""),
      admitTime: admitted && !Number.isNaN(new Date(admitted).getTime())
        ? new Date(admitted).toISOString() : new Date(0).toISOString(),
      archetype: "real",
    };
  });
  const admitByStay = new Map(stays.map((s) => [s.id, new Date(s.admitTime).getTime()]));

  const observations: Observation[] = [];
  for (const [externalPatientId, body] of observationsByPatient) {
    const mapping = byExt.get(externalPatientId);
    if (!mapping) continue;
    const items = asArray((unwrapEnvelope(body) as Json)?.items ?? [], "clinical-data.items");
    for (const o of items) {
      const code = PARAMETER_CODE_MAP[String(o.parameterCode ?? "")];
      const time = str(o.eventTime);
      let value = num(o.value);
      if (!code || !time || value === null) continue;
      const unit = str(o.unit) ?? "";
      if (code === "creatinine" && /mol\/L/i.test(unit) && !/mmol/i.test(unit)) value = value / 88.4;
      if (code === "bilirubin" && /mol\/L/i.test(unit) && !/mmol/i.test(unit)) value = value / 17.1;
      observations.push({
        stayId: mapping.stayId, code,
        hour: Math.max(0, Math.floor(
          (new Date(time).getTime() - (admitByStay.get(mapping.stayId) ?? 0)) / 3600_000,
        )),
        time: new Date(time).toISOString(), value,
        unit: METRICS[code].unit, source: "real",
      });
    }
  }

  return {
    patients, stays, observations, interventions: [],
    totalBeds: stays.length, anchorTime: null,
    // Java 后端观测不含血管活性药剂量/呼吸支持干预记录，按未知处理
    vasoKnown: false, ventilationKnown: false,
  };
}

export function mapSepsisJavaAlerts(body: unknown): import("../types").Alert[] {
  const data = unwrapEnvelope(body) as Json;
  const rows = asArray(data?.items ?? [], "alerts.items");
  const statusMap: Record<string, import("../types").AlertStatus> = {
    pending: "pending", deferred: "pending", acknowledged: "acknowledged",
    confirmed: "resolved", rejected: "ignored", closed: "resolved",
  };
  return rows.map((a) => {
    const severity = String(a.severity ?? "").toLowerCase();
    const level = severity.includes("high") || severity.includes("critical")
      ? "high" as const : severity.includes("warn") || severity.includes("medium")
        ? "warn" as const : "watch" as const;
    const created = str(a.createdAt) ?? new Date(0).toISOString();
    return {
      id: String(a.id ?? ""),
      stayId: String(a.encounterId ?? ""),
      patientId: `ext-${String(a.patientId ?? "")}`,
      bed: String(a.bed ?? ""),
      patientName: String(a.patientLabel ?? ""),
      type: String(a.kind ?? "").toLowerCase().includes("qsofa") ? "qsofa" as const : "sepsis" as const,
      level,
      title: String(a.reason ?? a.kind ?? "预警"),
      hour: 0, time: created,
      status: statusMap[String(a.status ?? "pending")] ?? "pending",
      handledBy: str(a.reviewedBy),
      handledAt: str(a.reviewedAt) ?? str(a.acknowledgedAt),
      version: num(a.version) ?? undefined,
      history: [],
      evidence: {
        reason: String(a.reason ?? ""),
        baselineSofa: null, currentSofa: null, sofaDelta: null,
        suspectedInfectionHour: null, lactate: null, map: null, urine: null,
        qsofa: null, window: "Java 后端预警", missing: [],
      },
    };
  });
}
