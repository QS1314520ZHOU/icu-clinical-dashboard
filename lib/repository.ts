/**
 * 仓储层：演示模式读确定性种子数据（内存），预警处置状态保存在内存（重启重置）。
 * 接 PostgreSQL 时以 Prisma 实现同一接口替换本文件实现，页面与 API 不变
 * （见 prisma/schema.prisma 与 README「接 PostgreSQL」）。
 */
import { generateSeed, hourToTime, TOTAL_BEDS, WINDOW_HOURS, type SeedData } from "./seed";
import { computeQsofa, computeSofa, type QsofaResult, type SofaResult } from "./sofa";
import { evaluateSepsis, overallRisk, type SepsisEvaluation } from "./sepsis";
import {
  METRICS,
  type Alert, type AlertStatus, type IcuStay, type Intervention,
  type MetricCode, type Observation, type Patient, type RiskLevel,
} from "./types";

export const LATEST_HOUR = WINDOW_HOURS - 1;

interface Store {
  data: SeedData;
  alerts: Alert[];
  byStay: Map<string, Observation[]>;
}

declare global {
  // eslint-disable-next-line no-var
  var __icuStore: Store | undefined;
}

function getStore(): Store {
  if (!globalThis.__icuStore) {
    const data = generateSeed();
    const byStay = new Map<string, Observation[]>();
    for (const obs of data.observations) {
      const list = byStay.get(obs.stayId) ?? [];
      list.push(obs);
      byStay.set(obs.stayId, list);
    }
    const store: Store = { data, alerts: [], byStay };
    store.alerts = buildAlerts(store);
    globalThis.__icuStore = store;
  }
  return globalThis.__icuStore;
}

function obsOf(store: Store, stayId: string, code: MetricCode, upToHour: number): Observation[] {
  return (store.byStay.get(stayId) ?? []).filter((o) => o.code === code && o.hour <= upToHour);
}

function latest(store: Store, stayId: string, code: MetricCode, hour: number): number | null {
  const list = obsOf(store, stayId, code, hour);
  return list.length ? list[list.length - 1].value : null;
}

function worst(
  store: Store, stayId: string, code: MetricCode, hour: number,
  mode: "min" | "max", windowHours = 24,
): number | null {
  const list = obsOf(store, stayId, code, hour).filter((o) => o.hour > hour - windowHours);
  if (!list.length) return null;
  const values = list.map((o) => o.value);
  return mode === "min" ? Math.min(...values) : Math.max(...values);
}

function interventionsOf(store: Store, stayId: string): Intervention[] {
  return store.data.interventions.filter((i) => i.stayId === stayId);
}

function activeInWindow(item: Intervention, hour: number, windowHours = 24): boolean {
  const end = item.endHour ?? Number.POSITIVE_INFINITY;
  return item.startHour <= hour && end > hour - windowHours;
}

export interface Snapshot {
  hour: number;
  time: string;
  window: string;
  latest: Partial<Record<MetricCode, number | null>>;
  sofa: SofaResult;
  qsofa: QsofaResult;
  sepsis: SepsisEvaluation;
  baselineSofa: number | null;
  suspectedInfectionHour: number | null;
  risk: RiskLevel;
  urine24h: number | null;
}

export function snapshotAt(store: Store, stay: IcuStay, hour: number): Snapshot {
  const h = Math.max(0, Math.min(LATEST_HOUR, Math.round(hour)));
  const ivs = interventionsOf(store, stay.id);

  const urineList = obsOf(store, stay.id, "urine", h).filter((o) => o.hour > h - 24);
  const urine24h = urineList.length
    ? urineList.reduce((sum, o) => sum + o.value, 0) * (24 / Math.min(24, urineList.length))
    : null;

  const vasopressor = ivs
    .filter((i) => i.type === "norepinephrine" && activeInWindow(i, h))
    .reduce((max, i) => Math.max(max, i.dose ?? 0), 0);

  const sofa = computeSofa({
    pfRatio: worst(store, stay.id, "pfRatio", h, "min"),
    respiratorySupport: ivs.some((i) => i.type === "ventilation" && activeInWindow(i, h)),
    platelets: worst(store, stay.id, "platelets", h, "min"),
    bilirubin: worst(store, stay.id, "bilirubin", h, "max"),
    map: worst(store, stay.id, "map", h, "min"),
    vasopressorDose: vasopressor,
    dopamineDose: 0,
    gcs: worst(store, stay.id, "gcs", h, "min"),
    creatinine: worst(store, stay.id, "creatinine", h, "max"),
    urine24h,
  });

  const latestValues: Partial<Record<MetricCode, number | null>> = {};
  (Object.keys(METRICS) as MetricCode[]).forEach((code) => {
    latestValues[code] = latest(store, stay.id, code, h);
  });

  const qsofa = computeQsofa({
    rr: latestValues.rr ?? null,
    sbp: latestValues.sbp ?? null,
    gcs: latestValues.gcs ?? null,
  });

  // 疑似感染：最近一次抗生素/血培养事件；基线 SOFA 取事件时刻的评分
  const infectionEvents = ivs
    .filter((i) => (i.type === "antibiotic" || i.type === "culture") && i.startHour <= h)
    .sort((a, b) => a.startHour - b.startHour);
  const suspectedInfectionHour = infectionEvents.length
    ? infectionEvents[0].startHour
    : null;

  let baselineSofa: number | null = null;
  if (suspectedInfectionHour !== null && suspectedInfectionHour < h) {
    baselineSofa = snapshotSofaOnly(store, stay, suspectedInfectionHour).total;
  } else if (suspectedInfectionHour !== null) {
    baselineSofa = sofa.total;
  }

  const sepsis = evaluateSepsis({
    hoursSinceSuspectedInfection:
      suspectedInfectionHour === null ? null : h - suspectedInfectionHour,
    baselineSofa,
    currentSofa: sofa.total,
    lactate: latestValues.lactate ?? null,
    map: latestValues.map ?? null,
    urineMlPerHour: latestValues.urine ?? null,
    onVasopressor: vasopressor > 0,
  });

  const risk = overallRisk({
    sepsisLevel: sepsis.level,
    sepsisTriggered: sepsis.triggered,
    sofaTotal: sofa.total,
    qsofaTotal: qsofa.total,
    map: latestValues.map ?? null,
    spo2: latestValues.spo2 ?? null,
  });

  return {
    hour: h,
    time: hourToTime(h),
    window: `入科后第 ${Math.max(0, h - 23)}–${h} 小时（24 小时窗最差值）`,
    latest: latestValues,
    sofa, qsofa, sepsis, baselineSofa, suspectedInfectionHour,
    risk, urine24h,
  };
}

function snapshotSofaOnly(store: Store, stay: IcuStay, hour: number): SofaResult {
  // 复用 snapshotAt 会递归求基线，这里只算 SOFA 本身
  const ivs = interventionsOf(store, stay.id);
  const urineList = obsOf(store, stay.id, "urine", hour).filter((o) => o.hour > hour - 24);
  const urine24h = urineList.length
    ? urineList.reduce((sum, o) => sum + o.value, 0) * (24 / Math.min(24, urineList.length))
    : null;
  const vasopressor = ivs
    .filter((i) => i.type === "norepinephrine" && activeInWindow(i, hour))
    .reduce((max, i) => Math.max(max, i.dose ?? 0), 0);
  return computeSofa({
    pfRatio: worst(store, stay.id, "pfRatio", hour, "min"),
    respiratorySupport: ivs.some((i) => i.type === "ventilation" && activeInWindow(i, hour)),
    platelets: worst(store, stay.id, "platelets", hour, "min"),
    bilirubin: worst(store, stay.id, "bilirubin", hour, "max"),
    map: worst(store, stay.id, "map", hour, "min"),
    vasopressorDose: vasopressor,
    dopamineDose: 0,
    gcs: worst(store, stay.id, "gcs", hour, "min"),
    creatinine: worst(store, stay.id, "creatinine", hour, "max"),
    urine24h,
  });
}

const LEVEL_RANK: Record<RiskLevel, number> = { high: 3, warn: 2, watch: 1, stable: 0 };

function buildAlerts(store: Store): Alert[] {
  const alerts: Alert[] = [];
  for (const stay of store.data.stays) {
    const patient = store.data.patients.find((p) => p.id === stay.patientId)!;
    let sepsisAlert: Alert | null = null;
    let qsofaAlert: Alert | null = null;

    for (let hour = 4; hour <= LATEST_HOUR; hour++) {
      const snap = snapshotAt(store, stay, hour);
      if (snap.sepsis.triggered) {
        if (!sepsisAlert) {
          sepsisAlert = {
            id: `alert-${stay.id}-sepsis`,
            stayId: stay.id, patientId: patient.id, bed: stay.bed,
            patientName: patient.name, type: "sepsis",
            level: snap.sepsis.level,
            title: "脓毒症预警：疑似感染合并 SOFA 升高",
            hour, time: snap.time, status: "pending",
            handledBy: null, handledAt: null,
            evidence: {
              reason: snap.sepsis.reasons.join("；"),
              baselineSofa: snap.baselineSofa,
              currentSofa: snap.sofa.total,
              sofaDelta: snap.sepsis.sofaDelta,
              suspectedInfectionHour: snap.suspectedInfectionHour,
              lactate: snap.latest.lactate ?? null,
              map: snap.latest.map ?? null,
              urine: snap.latest.urine ?? null,
              qsofa: snap.qsofa.total,
              window: snap.window,
              missing: [...snap.sepsis.missing, ...snap.sofa.missingOrgans],
            },
          };
          alerts.push(sepsisAlert);
        } else if (LEVEL_RANK[snap.sepsis.level] > LEVEL_RANK[sepsisAlert.level]) {
          // 等级升级时更新等级与证据，触发时刻保留首次
          sepsisAlert.level = snap.sepsis.level;
          sepsisAlert.evidence = {
            ...sepsisAlert.evidence,
            reason: snap.sepsis.reasons.join("；"),
            currentSofa: snap.sofa.total,
            sofaDelta: snap.sepsis.sofaDelta,
            lactate: snap.latest.lactate ?? null,
            map: snap.latest.map ?? null,
            urine: snap.latest.urine ?? null,
            qsofa: snap.qsofa.total,
            window: snap.window,
          };
        }
      }
      if (!qsofaAlert && snap.qsofa.highRisk && !snap.sepsis.triggered) {
        qsofaAlert = {
          id: `alert-${stay.id}-qsofa`,
          stayId: stay.id, patientId: patient.id, bed: stay.bed,
          patientName: patient.name, type: "qsofa",
          level: "warn",
          title: "qSOFA ≥2：床旁快速评估阳性",
          hour, time: snap.time, status: "pending",
          handledBy: null, handledAt: null,
          evidence: {
            reason: snap.qsofa.items.filter((i) => i.hit).map((i) => `${i.label}（${i.basis}）`).join("；"),
            baselineSofa: snap.baselineSofa,
            currentSofa: snap.sofa.total,
            sofaDelta: snap.sepsis.sofaDelta,
            suspectedInfectionHour: snap.suspectedInfectionHour,
            lactate: snap.latest.lactate ?? null,
            map: snap.latest.map ?? null,
            urine: snap.latest.urine ?? null,
            qsofa: snap.qsofa.total,
            window: snap.window,
            missing: snap.sofa.missingOrgans,
          },
        };
        alerts.push(qsofaAlert);
      }
    }
  }
  return alerts.sort(
    (a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || b.hour - a.hour,
  );
}

export interface OverviewItem {
  patient: Patient;
  stay: IcuStay;
  losDays: number;
  snapshot: Snapshot;
  latestAlert: Alert | null;
}

export function getOverview(hour: number = LATEST_HOUR): {
  hour: number; time: string; totalBeds: number; occupied: number;
  highRisk: number; pendingAlerts: number; items: OverviewItem[];
} {
  const store = getStore();
  const items = store.data.stays.map((stay) => {
    const patient = store.data.patients.find((p) => p.id === stay.patientId)!;
    const snapshot = snapshotAt(store, stay, hour);
    const stayAlerts = store.alerts
      .filter((a) => a.stayId === stay.id && a.hour <= hour)
      .sort((a, b) => b.hour - a.hour);
    const losDays = Math.max(
      1,
      Math.round((new Date(snapshot.time).getTime() - new Date(stay.admitTime).getTime()) / 86400_000),
    );
    return { patient, stay, losDays, snapshot, latestAlert: stayAlerts[0] ?? null };
  });
  items.sort(
    (a, b) =>
      LEVEL_RANK[b.snapshot.risk] - LEVEL_RANK[a.snapshot.risk] ||
      b.snapshot.sofa.total - a.snapshot.sofa.total ||
      a.stay.bed.localeCompare(b.stay.bed),
  );
  return {
    hour, time: hourToTime(hour), totalBeds: TOTAL_BEDS,
    occupied: items.length,
    highRisk: items.filter((i) => i.snapshot.risk === "high").length,
    pendingAlerts: store.alerts.filter((a) => a.status === "pending" && a.hour <= hour).length,
    items,
  };
}

export function getPatientDetail(patientId: string, hour: number = LATEST_HOUR) {
  const store = getStore();
  const patient = store.data.patients.find((p) => p.id === patientId);
  if (!patient) return null;
  const stay = store.data.stays.find((s) => s.patientId === patientId)!;
  const snapshot = snapshotAt(store, stay, hour);
  const series: Partial<Record<MetricCode, { hour: number; value: number }[]>> = {};
  (Object.keys(METRICS) as MetricCode[]).forEach((code) => {
    series[code] = obsOf(store, stay.id, code, hour).map((o) => ({ hour: o.hour, value: o.value }));
  });
  // SOFA/qSOFA 逐小时历史（每 2 小时一个点）
  const scoreHistory = [];
  for (let h = 0; h <= hour; h += 2) {
    const snap = snapshotAt(store, stay, h);
    scoreHistory.push({ hour: h, sofa: snap.sofa.total, qsofa: snap.qsofa.total, risk: snap.risk });
  }
  return {
    patient, stay, snapshot, series, scoreHistory,
    interventions: interventionsOf(store, stay.id),
    alerts: store.alerts.filter((a) => a.stayId === stay.id),
  };
}

export function getObservations(patientId: string, code?: string, from = 0, to = LATEST_HOUR) {
  const store = getStore();
  const stay = store.data.stays.find((s) => s.patientId === patientId);
  if (!stay) return null;
  return (store.byStay.get(stay.id) ?? [])
    .filter((o) => o.hour >= from && o.hour <= to && (!code || o.code === code))
    .map((o) => ({ ...o, label: METRICS[o.code].label }));
}

export function getScores(patientId: string, hour: number = LATEST_HOUR) {
  const detail = getPatientDetail(patientId, hour);
  if (!detail) return null;
  return {
    patientId, hour, time: detail.snapshot.time, window: detail.snapshot.window,
    sofa: detail.snapshot.sofa, qsofa: detail.snapshot.qsofa,
    sepsis: detail.snapshot.sepsis,
    baselineSofa: detail.snapshot.baselineSofa,
    history: detail.scoreHistory,
  };
}

export function getAlerts(status?: string, level?: string): Alert[] {
  const store = getStore();
  return store.alerts.filter(
    (a) => (!status || a.status === status) && (!level || a.level === level),
  );
}

export function updateAlertStatus(id: string, status: AlertStatus, handledBy = "演示用户"): Alert | null {
  const store = getStore();
  const alert = store.alerts.find((a) => a.id === id);
  if (!alert) return null;
  alert.status = status;
  alert.handledBy = status === "pending" ? null : handledBy;
  alert.handledAt = status === "pending" ? null : new Date().toISOString();
  return alert;
}
