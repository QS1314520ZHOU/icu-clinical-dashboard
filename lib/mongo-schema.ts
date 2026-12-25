/**
 * MongoDB 集合设计（本系统自有持久化）。
 *
 * 演示与真实使用不同数据库（见 lib/mongo.ts），集合名相同、数据不混写：
 * - demo 默认库 icu_dashboard_demo
 * - real 默认库 icu_dashboard（仅存本系统审计/快照镜像，临床数据权威仍在 Java 后端）
 *
 * 文档以业务 id 作为 _id，便于 upsert 与跨系统追溯；证据、子项、历史等
 * 半结构化内容直接存子文档，不拆成关系表。
 */
import type { IdentityMapping } from "./identity";
import type {
  Alert, AlertStatus, IcuStay, Intervention, Observation, Patient,
} from "./types";

export const MONGO_COLLECTIONS = {
  patients: "patients",
  icuStays: "icu_stays",
  observations: "observations",
  interventions: "interventions",
  scores: "scores",
  alerts: "alerts",
  alertAudit: "alert_audit",
  identityMappings: "identity_mappings",
} as const;

export type MongoCollectionName =
  (typeof MONGO_COLLECTIONS)[keyof typeof MONGO_COLLECTIONS];

export type MongoSourceMode = "demo" | "real";

interface MongoDocumentBase {
  _id: string;
  sourceMode: MongoSourceMode;
  createdAt: string;
  updatedAt: string;
}

export interface PatientDocument extends Omit<Patient, "id">, MongoDocumentBase {}
export interface IcuStayDocument extends Omit<IcuStay, "id">, MongoDocumentBase {
  dischargeTime?: string | null;
}
export interface ObservationDocument extends Observation, MongoDocumentBase {}
export interface InterventionDocument extends Omit<Intervention, "id">, MongoDocumentBase {}

export interface ScoreDocument extends MongoDocumentBase {
  stayId: string;
  patientId?: string;
  type: "sofa" | "qsofa";
  total: number;
  complete: boolean;
  subScores: unknown;
  window: string;
  computedAt: string;
}

export interface AlertDocument extends Omit<Alert, "id" | "version">, MongoDocumentBase {
  /** 乐观锁版本：处置条件更新必须带当前版本，成功后递增 */
  version: number;
  /** real 模式镜像的后端版本（如有），与本系统 version 分开 */
  backendVersion?: number | null;
}

export interface AlertAuditDocument extends MongoDocumentBase {
  alertId: string;
  actor: string;
  at: string;
  fromStatus: AlertStatus;
  toStatus: AlertStatus;
  /** demo=本系统处置；real-backend=Java 后端处置成功后的审计镜像 */
  origin: "demo" | "real-backend";
}

export interface IdentityMappingDocument
  extends IdentityMapping, MongoDocumentBase {}

export interface MongoIndexDefinition {
  collection: MongoCollectionName;
  keys: Record<string, 1 | -1>;
  options?: {
    name?: string;
    unique?: boolean;
    sparse?: boolean;
  };
  purpose: string;
}

/** 唯一键与索引集中定义；npm run db:indexes 按此建索引。 */
export const MONGO_INDEXES: MongoIndexDefinition[] = [
  {
    collection: MONGO_COLLECTIONS.patients,
    keys: { mrn: 1 },
    options: { name: "patients_mrn", sparse: true },
    purpose: "按诊疗号查患者（历史重复不靠唯一索引拦截，由身份映射冲突检测处理）",
  },
  {
    collection: MONGO_COLLECTIONS.icuStays,
    keys: { patientId: 1, admitTime: -1 },
    options: { name: "icu_stays_patient_admit" },
    purpose: "患者住院列表",
  },
  {
    collection: MONGO_COLLECTIONS.icuStays,
    keys: { bed: 1, dischargeTime: 1 },
    options: { name: "icu_stays_bed_discharge" },
    purpose: "床位在科查询",
  },
  {
    collection: MONGO_COLLECTIONS.observations,
    keys: { stayId: 1, code: 1, time: 1 },
    options: { name: "observations_stay_code_time" },
    purpose: "单患者单指标时序查询",
  },
  {
    collection: MONGO_COLLECTIONS.observations,
    keys: { code: 1, time: -1 },
    options: { name: "observations_code_time" },
    purpose: "跨患者指标时间窗查询",
  },
  {
    collection: MONGO_COLLECTIONS.interventions,
    keys: { stayId: 1, startHour: 1 },
    options: { name: "interventions_stay_start" },
    purpose: "干预时间线",
  },
  {
    collection: MONGO_COLLECTIONS.scores,
    keys: { stayId: 1, type: 1, computedAt: -1 },
    options: { name: "scores_stay_type_computed" },
    purpose: "评分快照历史",
  },
  {
    collection: MONGO_COLLECTIONS.alerts,
    keys: { status: 1, level: 1, time: -1 },
    options: { name: "alerts_status_level_time" },
    purpose: "预警中心筛选排序",
  },
  {
    collection: MONGO_COLLECTIONS.alerts,
    keys: { stayId: 1, hour: -1 },
    options: { name: "alerts_stay_hour" },
    purpose: "患者预警历史",
  },
  {
    collection: MONGO_COLLECTIONS.alertAudit,
    keys: { alertId: 1, at: 1 },
    options: { name: "alert_audit_alert_at" },
    purpose: "预警处置审计追溯",
  },
  {
    collection: MONGO_COLLECTIONS.identityMappings,
    keys: { externalPatientId: 1 },
    options: { name: "identity_external_patient_unique", unique: true },
    purpose: "外部患者标识唯一",
  },
  {
    collection: MONGO_COLLECTIONS.identityMappings,
    keys: { stayId: 1 },
    options: { name: "identity_stay_unique", unique: true },
    purpose: "本系统住院标识唯一",
  },
  {
    collection: MONGO_COLLECTIONS.identityMappings,
    keys: { externalStayId: 1 },
    options: { name: "identity_external_stay_unique", unique: true, sparse: true },
    purpose: "外部住院标识唯一（可空）",
  },
  {
    collection: MONGO_COLLECTIONS.identityMappings,
    keys: { mrn: 1 },
    options: { name: "identity_mrn", sparse: true },
    purpose: "按诊疗号查映射",
  },
  {
    collection: MONGO_COLLECTIONS.identityMappings,
    keys: { bed: 1 },
    options: { name: "identity_bed" },
    purpose: "按床号查映射",
  },
];

export interface IndexableCollection {
  createIndex(
    keys: Record<string, 1 | -1>,
    options?: MongoIndexDefinition["options"],
  ): Promise<string>;
}

export interface IndexableDb {
  collection(name: MongoCollectionName): IndexableCollection;
}

export async function ensureMongoIndexes(
  db: IndexableDb,
): Promise<{ collection: MongoCollectionName; name: string }[]> {
  const created: { collection: MongoCollectionName; name: string }[] = [];
  for (const index of MONGO_INDEXES) {
    const name = await db.collection(index.collection).createIndex(index.keys, index.options);
    created.push({ collection: index.collection, name });
  }
  return created;
}
