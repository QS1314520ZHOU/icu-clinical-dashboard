/**
 * 演示模式仓储：确定性种子数据 + 临床计算引擎 + 预警持久化。
 * 配置 MONGODB_URI 时预警生成/升级/处置/审计走 MongoDB（demo 库）；
 * 未配置时保留本地文件。配置了但连不上时明确抛错，不降级。
 * 真实模式不走本文件（见 lib/datasource.ts 与 lib/adapters/），
 * 两条路径严格隔离，真实模式失败时禁止回退到这里的种子数据。
 */
import { applyPersistedAlertState, persistAlertStatus } from "./alert-store";
import { getMongoDb, mongoConfigured } from "./mongo";
import { syncGeneratedAlerts, updateAlertStatusInMongo } from "./mongo-repository";
import { ClinicalEngine, type Snapshot } from "./clinical-engine";
import { pickCurrentStay } from "./identity";
import { generateSeed, TOTAL_BEDS, WINDOW_HOURS } from "./seed";
import {
  METRICS,
  type Alert, type AlertStatus, type IcuStay, type MetricCode, type Patient,
} from "./types";

export type { Snapshot };
export const LATEST_HOUR = WINDOW_HOURS - 1;

interface DemoStore {
  engine: ClinicalEngine;
  alerts: Alert[];
}

declare global {
  // eslint-disable-next-line no-var
  var __icuDemoStore: DemoStore | undefined;
  // eslint-disable-next-line no-var
  var __icuDemoPersistence: Promise<void> | undefined;
}

function getStore(): DemoStore {
  if (!globalThis.__icuDemoStore) {
    const seed = generateSeed();
    const engine = new ClinicalEngine({
      patients: seed.patients,
      stays: seed.stays,
      observations: seed.observations,
      interventions: seed.interventions,
      totalBeds: TOTAL_BEDS,
      anchorTime: "2026-12-23T08:00:00+08:00",
      vasoKnown: true,
      ventilationKnown: true,
    });
    const generated = engine.buildAlerts(LATEST_HOUR);
    // 配置 Mongo 时不叠加本地文件状态，避免双权威；由 ensureDemoPersistence 同步。
    const alerts = mongoConfigured() ? generated : applyPersistedAlertState(generated);
    globalThis.__icuDemoStore = { engine, alerts };
  }
  return globalThis.__icuDemoStore;
}

export function demoEngine(): ClinicalEngine {
  return getStore().engine;
}

const LEVEL_RANK = { high: 3, warn: 2, watch: 1, stable: 0 } as const;

export interface OverviewItem {
  patient: Patient;
  stay: IcuStay;
  /** 住院天数；入科时间未知为 null，禁止伪造 */
  losDays: number | null;
  snapshot: Snapshot;
  latestAlert: Alert | null;
  /** 该 stay 未处理预警数（截面内） */
  pendingAlertCount: number;
  tags: import("./types").CardTag[];
}

export type SnapshotPoint = { hour: number } | { asOf: Date };

export function overviewFromEngine(
  engine: ClinicalEngine, alerts: Alert[], point: SnapshotPoint | number,
): {
  hour: number; time: string; asOf: string | null; totalBeds: number; occupied: number;
  highRisk: number; pendingAlerts: number; items: OverviewItem[];
  dataQuality: import("./types").DataQuality | null;
  modelStatus: import("./types").ModelStatus | null;
  wardPriority: ClinicalEngine["dataset"]["wardPriority"];
} {
  const asOf = typeof point === "object" && "asOf" in point ? point.asOf : null;
  const hour = typeof point === "number" ? point
    : "hour" in point ? point.hour : 0;
  // 总览只展示当前在科 stay；历史 stay 不占床、不串数据
  const currentStays = engine.dataset.stays.filter((s) => !s.dischargeTime);
  const items = currentStays.flatMap((stay) => {
    const patient = engine.dataset.patients.find((p) => p.id === stay.patientId);
    if (!patient) return []; // 孤儿 stay 跳过并由数据质量检查暴露，不崩溃
    const snapshot = asOf
      ? engine.snapshotAtAsOf(stay, asOf)
      : engine.snapshotAt(stay, hour);
    const stayHour = snapshot.hour;
    const stayAlerts = alerts
      .filter((a) => a.stayId === stay.id && (asOf
        ? a.time && new Date(a.time).getTime() <= asOf.getTime()
        : a.hour <= hour))
      .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
    const losDays = stay.admitTime
      ? Math.max(1, Math.round(
        (new Date(snapshot.time).getTime() - new Date(stay.admitTime).getTime()) / 86400_000,
      ))
      : null;
    const tags: import("./types").CardTag[] = [...(patient.cardTags ?? [])];
    const active = engine.interventionsOf(stay.id).filter(
      (i) => i.startHour <= stayHour && (i.endHour === null || stayHour <= i.endHour),
    );
    if (active.some((i) => i.type === "ventilation")) {
      tags.push({ label: "通气", level: "medium", tooltip: "有创机械通气中" });
    }
    if (active.some((i) => ["norepinephrine", "epinephrine", "dopamine", "dobutamine"].includes(i.type))) {
      tags.push({ label: "升压", level: "high", tooltip: "血管活性药使用中" });
    }
    if (active.some((i) => i.type === "rrt")) {
      tags.push({ label: "CRRT", level: "medium", tooltip: "连续肾脏替代治疗中" });
    }
    if (snapshot.sepsis.triggered) {
      tags.push({ label: "脓毒症", level: snapshot.sepsis.level === "high" ? "high" : "medium", tooltip: snapshot.sepsis.reasons.join("；") });
    } else if (snapshot.earlyWarning.signals.length) {
      tags.push({
        label: "趋势预警", level: "medium",
        tooltip: snapshot.earlyWarning.signals.map((x) => x.evidence).join("；"),
      });
    }
    if (!snapshot.sofa.complete) {
      tags.push({ label: "数据不完整", level: "unknown", tooltip: `SOFA 缺失/不完整：${[...snapshot.sofa.missingOrgans, ...snapshot.sofa.partialOrgans].join("、")}` });
    }
    return [{
      patient, stay, losDays, snapshot, latestAlert: stayAlerts[0] ?? null,
      pendingAlertCount: stayAlerts.filter((a) => a.status === "pending").length,
      tags,
    }];
  });
  items.sort(
    (a, b) =>
      LEVEL_RANK[b.snapshot.risk] - LEVEL_RANK[a.snapshot.risk] ||
      b.snapshot.sofa.total - a.snapshot.sofa.total ||
      (a.stay.bed ?? "").localeCompare(b.stay.bed ?? ""),
  );
  return {
    hour,
    time: asOf ? asOf.toISOString()
      : items[0]?.snapshot.time ?? new Date().toISOString(),
    asOf: asOf ? asOf.toISOString() : null,
    totalBeds: engine.dataset.totalBeds,
    occupied: items.length,
    highRisk: items.filter((i) => i.snapshot.risk === "high").length,
    // 待处理只统计当前在科 stay，与 items 口径一致
    pendingAlerts: items.reduce((sum, i) => sum + i.pendingAlertCount, 0),
    items,
    dataQuality: engine.dataset.dataQuality ?? null,
    modelStatus: engine.dataset.modelStatus ?? null,
    wardPriority: engine.dataset.wardPriority ?? null,
  };
}

export function getOverview(hour: number = LATEST_HOUR) {
  const store = getStore();
  return overviewFromEngine(store.engine, store.alerts, Math.max(0, Math.min(LATEST_HOUR, hour)));
}

export function detailFromEngine(
  engine: ClinicalEngine, alerts: Alert[], patientId: string,
  point: SnapshotPoint | number,
) {
  const patient = engine.dataset.patients.find((p) => p.id === patientId);
  if (!patient) return null;
  const stays = engine.dataset.stays.filter((s) => s.patientId === patientId);
  const stay = pickCurrentStay(stays);
  if (!stay) return null;
  const asOf = typeof point === "object" && "asOf" in point ? point.asOf : null;
  const hour = asOf ? engine.hourAtAsOf(stay, asOf)
    : typeof point === "number" ? point
      : "hour" in point ? point.hour : 0;
  const snapshot = asOf
    ? engine.snapshotAtAsOf(stay, asOf)
    : engine.snapshotAt(stay, hour);
  const series: Partial<Record<MetricCode, { hour: number; value: number }[]>> = {};
  (Object.keys(METRICS) as MetricCode[]).forEach((code) => {
    series[code] = engine.observationsOf(stay.id)
      .filter((o) => o.code === code && o.hour <= hour)
      .map((o) => ({ hour: o.hour, value: o.value }));
  });
  const scoreHistory = [];
  const historyFrom = Math.min(hour, Math.max(hour - 96, stay.admitTime || engine.dataset.anchorTime ? 0 : hour - 96));
  for (let h = historyFrom; h <= hour; h += 2) {
    const snap = engine.snapshotAt(stay, h);
    scoreHistory.push({
      hour: h, sofa: snap.sofa.total, qsofa: snap.qsofa.total, risk: snap.risk,
      sofaComplete: snap.sofa.complete,
      organs: Object.fromEntries(
        snap.sofa.subScores.map((s) => [s.organ, s.score]),
      ) as Record<string, number | null>,
    });
  }
  return {
    patient, stay, stays, snapshot, series, scoreHistory,
    asOf: asOf ? asOf.toISOString() : null,
    backendAssessment: engine.dataset.backendAssessments
      ?.find((a) => a.patientId === patientId) ?? null,
    modelStatus: engine.dataset.modelStatus ?? null,
    dataQuality: engine.dataset.dataQuality ?? null,
    // 历史截面不泄漏未来干预/预警
    interventions: engine.interventionsOf(stay.id)
      .filter((i) => i.startHour <= hour),
    alerts: alerts.filter((a) => a.stayId === stay.id && (asOf
      ? a.time && new Date(a.time).getTime() <= asOf.getTime()
      : a.hour <= hour)),
  };
}

export function getPatientDetail(patientId: string, hour: number = LATEST_HOUR) {
  const store = getStore();
  return detailFromEngine(store.engine, store.alerts, patientId, Math.max(0, Math.min(LATEST_HOUR, hour)));
}

export type Granularity = "hour" | "2h" | "6h";

export function observationsFromEngine(
  engine: ClinicalEngine, patientId: string,
  code?: string, from = 0, to?: number, granularity: Granularity = "hour",
  timeRange?: { fromTime?: Date; toTime?: Date },
) {
  const stay = pickCurrentStay(
    engine.dataset.stays.filter((s) => s.patientId === patientId),
  );
  if (!stay) return null;
  const toHour = to ?? engine.maxHour();
  let list = engine.observationsOf(stay.id)
    .filter((o) => o.hour >= from && o.hour <= toHour && (!code || o.code === code))
    .filter((o) => !timeRange?.fromTime
      || new Date(o.time).getTime() >= timeRange.fromTime.getTime())
    .filter((o) => !timeRange?.toTime
      || new Date(o.time).getTime() <= timeRange.toTime.getTime());
  if (granularity !== "hour") {
    const step = granularity === "2h" ? 2 : 6;
    const buckets = new Map<string, (typeof list)[number]>();
    for (const obs of list) {
      const bucket = Math.floor(obs.hour / step) * step;
      buckets.set(`${obs.code}-${bucket}`, obs); // 桶内取最后一条
    }
    list = [...buckets.values()].sort((a, b) => a.hour - b.hour);
  }
  return list.map((o) => ({ ...o, label: METRICS[o.code].label }));
}

export function getObservations(
  patientId: string, code?: string, from = 0, to = LATEST_HOUR,
  granularity: Granularity = "hour",
) {
  return observationsFromEngine(getStore().engine, patientId, code, from, to, granularity);
}

export function getScores(patientId: string, hour: number = LATEST_HOUR) {
  const detail = getPatientDetail(patientId, hour);
  if (!detail) return null;
  return {
    patientId, hour, time: detail.snapshot.time, window: detail.snapshot.window,
    sofa: detail.snapshot.sofa, qsofa: detail.snapshot.qsofa,
    sepsis: detail.snapshot.sepsis,
    earlyWarning: detail.snapshot.earlyWarning,
    baselineSofa: detail.snapshot.baselineSofa,
    baselineComplete: detail.snapshot.baselineComplete,
    peakSofa: detail.snapshot.peakSofa,
    staleMetrics: detail.snapshot.staleMetrics,
    urineCoverage: {
      totalMl: detail.snapshot.urine24h,
      coverageHours: detail.snapshot.urineCoverageHours,
      expectedHours: detail.snapshot.urineExpectedHours,
    },
    history: detail.scoreHistory,
  };
}

export function getAlerts(status?: string, level?: string): Alert[] {
  return getStore().alerts.filter(
    (a) => (!status || a.status === status) && (!level || a.level === level),
  );
}

export function updateAlertStatus(id: string, status: AlertStatus, handledBy = "演示用户", reason?: string): Alert | null {
  const alert = getStore().alerts.find((a) => a.id === id);
  if (!alert) return null;
  persistAlertStatus(alert, status, handledBy, undefined, reason);
  return alert;
}

/**
 * 演示预警持久化初始化：配置 Mongo 时同步生成/升级并叠加处置状态；
 * 未配置时本地文件状态已在 getStore 叠加。失败清除缓存以便重试并向上抛错。
 */
export async function ensureDemoPersistence(): Promise<void> {
  const store = getStore();
  if (!mongoConfigured()) return;
  if (!globalThis.__icuDemoPersistence) {
    globalThis.__icuDemoPersistence = (async () => {
      const db = await getMongoDb();
      store.alerts = await syncGeneratedAlerts(db, store.alerts, "demo");
    })();
  }
  try {
    await globalThis.__icuDemoPersistence;
  } catch (error) {
    globalThis.__icuDemoPersistence = undefined;
    throw error;
  }
}

export async function updateDemoAlertStatus(
  id: string, status: AlertStatus, handledBy = "演示用户", reason?: string,
): Promise<Alert | null> {
  await ensureDemoPersistence();
  const store = getStore();
  const alert = store.alerts.find((a) => a.id === id);
  if (!alert) return null;
  if (mongoConfigured()) {
    const db = await getMongoDb();
    const { alert: updated } = await updateAlertStatusInMongo(db, alert, status, handledBy, reason);
    const index = store.alerts.findIndex((a) => a.id === id);
    store.alerts[index] = updated;
    return updated;
  }
  persistAlertStatus(alert, status, handledBy, undefined, reason);
  return alert;
}
