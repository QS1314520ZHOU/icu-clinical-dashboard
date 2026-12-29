/**
 * MongoDB 仓储：预警、审计、身份映射、评分快照与数据集 upsert。
 *
 * 口径：
 * - demo：预警生成/升级/处置/审计以 Mongo 为持久化权威（配置时）；
 * - real：Java 后端为处置权威，Mongo 只存审计镜像；镜像失败显式抛错，
 *   不把镜像写成功冒充后端处置成功，也不把后端成功冒充镜像一致。
 * - 处置使用 {_id, version} 条件更新防并发覆盖，成功后 version 递增。
 */
import type { IdentityMapping } from "./identity";
import { assertAlertTransition } from "./alert-lifecycle";
import {
  MONGO_COLLECTIONS,
  type AlertAuditDocument,
  type AlertDocument,
  type IdentityMappingDocument,
  type MongoCollectionName,
  type MongoSourceMode,
  type ScoreDocument,
} from "./mongo-schema";
import type {
  Alert, AlertHistoryEntry, AlertStatus, IcuStay, Intervention,
  Observation, Patient,
} from "./types";

export interface MongoUpdateResult {
  matchedCount: number;
  modifiedCount?: number;
  upsertedCount?: number;
}

export interface MongoCursorLike<T> {
  sort(spec: Record<string, 1 | -1>): MongoCursorLike<T>;
  toArray(): Promise<T[]>;
}

export interface MongoCollectionLike<T extends { _id: string }> {
  findOne(filter: Record<string, unknown>): Promise<T | null>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean },
  ): Promise<MongoUpdateResult>;
  insertOne(doc: T): Promise<unknown>;
  find(filter?: Record<string, unknown>): MongoCursorLike<T>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  bulkWrite(operations: any[]): Promise<unknown>;
  createIndex(
    keys: Record<string, 1 | -1>,
    options?: { name?: string; unique?: boolean; sparse?: boolean },
  ): Promise<string>;
}

export interface MongoDbLike {
  // 官方 driver 的 Db 与注入 fake 都满足此形状；具体文档类型在调用处标注。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  collection(name: MongoCollectionName): MongoCollectionLike<any>;
}

export class MongoConcurrencyError extends Error {
  constructor(alertId: string) {
    super(`预警 ${alertId} 已被其他操作更新（版本冲突），请刷新后重试`);
    this.name = "MongoConcurrencyError";
  }
}

export class MongoMirrorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MongoMirrorError";
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function mergeHistory(
  generated: AlertHistoryEntry[] | undefined,
  persisted: AlertHistoryEntry[] | undefined,
): AlertHistoryEntry[] {
  const seen = new Set<string>();
  return [...(generated ?? []), ...(persisted ?? [])]
    .filter((entry) => {
      const key = JSON.stringify(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.time.localeCompare(b.time));
}

function alertToDocument(
  alert: Alert,
  sourceMode: MongoSourceMode,
  existing?: AlertDocument | null,
  preservePersistedStatus = true,
): AlertDocument {
  const at = nowIso();
  const { id, version, ...rest } = alert;
  return {
    ...rest,
    _id: id,
    status: preservePersistedStatus && existing ? existing.status : alert.status,
    handledBy: preservePersistedStatus && existing ? existing.handledBy : alert.handledBy,
    handledAt: preservePersistedStatus && existing ? existing.handledAt : alert.handledAt,
    history: mergeHistory(alert.history, existing?.history),
    version: existing?.version ?? version ?? 1,
    backendVersion: sourceMode === "real"
      ? (version ?? existing?.backendVersion ?? null)
      : (existing?.backendVersion ?? null),
    sourceMode,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
}

function documentToAlert(doc: AlertDocument): Alert {
  const { _id, sourceMode: _sourceMode, createdAt: _createdAt, updatedAt: _updatedAt,
    backendVersion: _backendVersion, ...rest } = doc;
  return { id: _id, ...rest };
}

async function upsertAlertDocument(
  db: MongoDbLike,
  doc: AlertDocument,
  existing: AlertDocument | null,
): Promise<void> {
  const collection = db.collection(MONGO_COLLECTIONS.alerts);
  const filter: Record<string, unknown> = existing
    ? { _id: doc._id, version: existing.version }
    : { _id: doc._id };
  const result = await collection.updateOne(
    filter,
    { $set: doc },
    { upsert: !existing },
  );
  if (existing && result.matchedCount === 0) {
    throw new MongoConcurrencyError(doc._id);
  }
}

/**
 * 同步规则生成的预警到 Mongo，并叠加已持久化处置状态。
 * 生成/升级字段以本次计算为准，处置状态以 Mongo 已存为准。
 */
export async function syncGeneratedAlerts(
  db: MongoDbLike,
  alerts: Alert[],
  sourceMode: MongoSourceMode = "demo",
): Promise<Alert[]> {
  const collection = db.collection(MONGO_COLLECTIONS.alerts);
  const merged: Alert[] = [];
  for (const alert of alerts) {
    const existing = await collection.findOne({ _id: alert.id });
    const doc = alertToDocument(alert, sourceMode, existing, true);
    await upsertAlertDocument(db, doc, existing);
    merged.push(documentToAlert(doc));
  }
  return merged;
}

/** real 模式：后端预警快照镜像，状态以后端为准。 */
export async function mirrorAuthoritativeAlerts(
  db: MongoDbLike,
  alerts: Alert[],
): Promise<Alert[]> {
  const collection = db.collection(MONGO_COLLECTIONS.alerts);
  const mirrored: Alert[] = [];
  for (const alert of alerts) {
    const existing = await collection.findOne({ _id: alert.id });
    // 镜像 version 防回退：后端版本更旧的快照（并发加载/缓存）不得
    // 覆盖已镜像的更新处置；同版本同状态跳过写入，避免每次加载
    // 都递增镜像版本并与处置镜像互相冲突。
    if (existing && existing.backendVersion != null && alert.version != null) {
      if (alert.version < existing.backendVersion) {
        mirrored.push(documentToAlert(existing));
        continue;
      }
      if (alert.version === existing.backendVersion
        && existing.status === alert.status
        && existing.handledBy === alert.handledBy) {
        mirrored.push({ ...alert, version: alert.version });
        continue;
      }
    }
    const doc = alertToDocument(alert, "real", existing, false);
    // 镜像版本独立递增，避免与后端 version 混淆；后端版本存 backendVersion。
    doc.version = existing ? existing.version + 1 : 1;
    await upsertAlertDocument(db, doc, existing);
    mirrored.push({ ...alert, version: alert.version });
  }
  return mirrored;
}

export interface AlertStatusUpdateResult {
  alert: Alert;
  audit: AlertAuditDocument;
}

/** demo 处置：条件更新 + 审计写入；任一步失败都显式抛错。 */
export async function updateAlertStatusInMongo(
  db: MongoDbLike,
  current: Alert,
  status: AlertStatus,
  actor: string,
  reason?: string,
): Promise<AlertStatusUpdateResult> {
  const alerts = db.collection(MONGO_COLLECTIONS.alerts);
  let existing = await alerts.findOne({ _id: current.id });
  if (!existing) {
    const [synced] = await syncGeneratedAlerts(db, [current], "demo");
    existing = await alerts.findOne({ _id: current.id });
    if (!existing) throw new Error(`预警 ${current.id} 写入 MongoDB 后无法读回`);
    current = synced;
  }

  assertAlertTransition(existing.status, status);
  if (existing.status === status) {
    // 同状态幂等：不重复追加历史/审计（与本地文件存储同口径）
    const audit: AlertAuditDocument = {
      _id: `${existing._id}:idempotent:${existing.version}`,
      alertId: existing._id,
      actor: existing.handledBy ?? actor,
      at: existing.handledAt ?? existing.updatedAt,
      fromStatus: existing.status,
      toStatus: status,
      origin: "demo",
      sourceMode: "demo",
      createdAt: existing.updatedAt,
      updatedAt: existing.updatedAt,
    };
    return { alert: documentToAlert(existing), audit };
  }
  const at = nowIso();
  const historyEntry: AlertHistoryEntry = {
    hour: existing.hour,
    time: at,
    kind: "status",
    level: existing.level,
    reason: reason?.trim() || `处置状态 ${existing.status} → ${status}`,
    fromStatus: existing.status,
    toStatus: status,
    actor,
  };
  const result = await alerts.updateOne(
    { _id: existing._id, version: existing.version },
    {
      $set: {
        status,
        handledBy: status === "pending" ? null : actor,
        handledAt: status === "pending" ? null : at,
        updatedAt: at,
      },
      $inc: { version: 1 },
      $push: { history: historyEntry },
    },
  );
  if (result.matchedCount === 0) throw new MongoConcurrencyError(existing._id);

  const audit: AlertAuditDocument = {
    _id: `${existing._id}:${at}:${existing.version + 1}`,
    alertId: existing._id,
    actor,
    at,
    fromStatus: existing.status,
    toStatus: status,
    origin: "demo",
    sourceMode: "demo",
    createdAt: at,
    updatedAt: at,
  };
  try {
    await db.collection(MONGO_COLLECTIONS.alertAudit).insertOne(audit);
  } catch {
    throw new MongoMirrorError(
      `预警 ${existing._id} 状态已写入 MongoDB，但审计记录写入失败，请人工核对`,
    );
  }

  const updated = await alerts.findOne({ _id: existing._id });
  if (!updated) throw new Error(`预警 ${existing._id} 更新后无法读回`);
  return { alert: documentToAlert(updated), audit };
}

/**
 * real 处置镜像：只能在 Java 后端处置成功后调用。
 * 失败抛 MongoMirrorError，调用方必须把「后端已成功、镜像失败」暴露给用户。
 */
export async function mirrorAlertDisposition(
  db: MongoDbLike,
  alertAfterBackend: Alert,
  actor: string,
  fromStatus: AlertStatus,
): Promise<AlertAuditDocument> {
  try {
    await mirrorAuthoritativeAlerts(db, [alertAfterBackend]);
    const at = nowIso();
    const audit: AlertAuditDocument = {
      _id: `${alertAfterBackend.id}:${at}:real`,
      alertId: alertAfterBackend.id,
      actor,
      at,
      fromStatus,
      toStatus: alertAfterBackend.status,
      origin: "real-backend",
      sourceMode: "real",
      createdAt: at,
      updatedAt: at,
    };
    await db.collection(MONGO_COLLECTIONS.alertAudit).insertOne(audit);
    return audit;
  } catch (error) {
    if (error instanceof MongoMirrorError) throw error;
    throw new MongoMirrorError(
      "Java 后端处置已成功，但 MongoDB 审计镜像写入失败，两者可能不一致，请人工核对",
    );
  }
}

export async function saveIdentityMappings(
  db: MongoDbLike,
  mappings: IdentityMapping[],
  sourceMode: MongoSourceMode,
): Promise<number> {
  const collection = db.collection(
    MONGO_COLLECTIONS.identityMappings,
  );
  for (const mapping of mappings) {
    const existing = await collection.findOne({ _id: mapping.patientId });
    const at = nowIso();
    const doc: IdentityMappingDocument = {
      ...mapping,
      _id: mapping.patientId,
      sourceMode,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    await collection.updateOne({ _id: doc._id }, { $set: doc }, { upsert: true });
  }
  return mappings.length;
}

export async function findIdentityMapping(
  db: MongoDbLike,
  patientId: string,
): Promise<IdentityMapping | null> {
  const doc = await db.collection(
    MONGO_COLLECTIONS.identityMappings,
  ).findOne({ _id: patientId });
  if (!doc) return null;
  const { _id: _ignored, sourceMode: _mode, createdAt: _created, updatedAt: _updated, ...mapping } = doc;
  return mapping;
}

export interface ScoreSnapshotInput {
  stayId: string;
  patientId?: string;
  type: "sofa" | "qsofa";
  total: number;
  complete: boolean;
  subScores: unknown;
  window: string;
  computedAt: string;
}

export async function saveScoreSnapshot(
  db: MongoDbLike,
  input: ScoreSnapshotInput,
  sourceMode: MongoSourceMode,
): Promise<ScoreDocument> {
  const collection = db.collection(MONGO_COLLECTIONS.scores);
  const id = `${input.stayId}:${input.type}:${input.computedAt}`;
  const existing = await collection.findOne({ _id: id });
  const at = nowIso();
  const doc: ScoreDocument = {
    ...input,
    _id: id,
    sourceMode,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  await collection.updateOne({ _id: id }, { $set: doc }, { upsert: true });
  return doc;
}

export async function listScoreSnapshots(
  db: MongoDbLike,
  stayId: string,
  type?: "sofa" | "qsofa",
): Promise<ScoreDocument[]> {
  const filter: Record<string, unknown> = { stayId };
  if (type) filter.type = type;
  return db.collection(MONGO_COLLECTIONS.scores)
    .find(filter)
    .sort({ computedAt: -1 })
    .toArray();
}

export interface ClinicalDatasetDocuments {
  patients: Patient[];
  stays: IcuStay[];
  observations: Observation[];
  interventions: Intervention[];
}

function upsertOperation<T extends { _id: string }>(doc: T) {
  return {
    updateOne: {
      filter: { _id: doc._id },
      update: { $set: doc },
      upsert: true,
    },
  };
}

async function bulkUpsert<T extends { _id: string }>(
  db: MongoDbLike,
  collection: MongoCollectionName,
  docs: T[],
): Promise<number> {
  if (!docs.length) return 0;
  await db.collection(collection).bulkWrite(docs.map(upsertOperation));
  return docs.length;
}

/**
 * 数据集 upsert（演示种子显式脚本 / MIMIC 导入 --mongo 使用）。
 * 调用方必须先校验模式与目标库，禁止把模拟数据写进 real 库。
 */
export async function upsertClinicalDataset(
  db: MongoDbLike,
  dataset: ClinicalDatasetDocuments,
  sourceMode: MongoSourceMode,
): Promise<Record<string, number>> {
  const at = nowIso();
  const base = { sourceMode, createdAt: at, updatedAt: at };
  return {
    patients: await bulkUpsert(db, MONGO_COLLECTIONS.patients, dataset.patients.map(
      ({ id, ...patient }) => ({ ...patient, _id: id, ...base }),
    )),
    icu_stays: await bulkUpsert(db, MONGO_COLLECTIONS.icuStays, dataset.stays.map(
      ({ id, ...stay }) => ({ ...stay, _id: id, dischargeTime: null, ...base }),
    )),
    observations: await bulkUpsert(db, MONGO_COLLECTIONS.observations, dataset.observations.map(
      (obs) => ({
        ...obs,
        _id: `${obs.stayId}:${obs.code}:${obs.time}:${obs.source}`,
        ...base,
      }),
    )),
    interventions: await bulkUpsert(db, MONGO_COLLECTIONS.interventions, dataset.interventions.map(
      ({ id, ...intervention }) => ({ ...intervention, _id: id, ...base }),
    )),
  };
}
