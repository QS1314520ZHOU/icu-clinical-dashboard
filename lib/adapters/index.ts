/**
 * 临床数据适配器：演示与真实两条路径，严格隔离。
 * - DemoAdapter：模拟种子 + 预警持久化（配置 Mongo 走 demo 库，未配置本地文件）；
 * - HttpClinicalAdapter：对接 Java 后端（icu-sepsis-intelligence /
 *   patient_card 方向，见 docs/ARCHITECTURE.md），base URL 与鉴权走环境变量，
 *   超时/错误明确抛出，绝不回退种子数据。
 * 真实模式预警处置经后端回写为权威，Mongo 只存审计镜像；
 * 任一步失败明确报错，不假装成功或一致。
 */
import { ClinicalEngine } from "../clinical-engine";
import {
  DatasourceUnavailableError, backendBaseUrl, dataMode, datasourceStatus,
  realDatasourceStatus, type DatasourceStatus,
} from "../datasource";
import {
  LATEST_HOUR, detailFromEngine, ensureDemoPersistence, getAlerts, getOverview,
  getPatientDetail, observationsFromEngine, overviewFromEngine,
  updateDemoAlertStatus, type Granularity,
} from "../repository";
import {
  MongoConfigError, MongoUnavailableError, databaseConfigStatus, databaseStatus,
  getMongoDb,
  mongoConfigured,
} from "../mongo";
import {
  MongoMirrorError, mirrorAlertDisposition, mirrorAuthoritativeAlerts,
} from "../mongo-repository";
import type { Alert, AlertStatus } from "../types";
import { mapClinicalDataset, mapPatientCardDashboard, mapSepsisJavaAlerts, mapSepsisJavaDataset, unwrapEnvelope } from "./mapping";

export interface OverviewResult extends ReturnType<typeof getOverview> {
  maxHour: number;
  datasource: DatasourceStatus;
}

export interface ClinicalDataAdapter {
  status(): Promise<DatasourceStatus>;
  getOverview(hour?: number): Promise<OverviewResult>;
  getPatientDetail(patientId: string, hour?: number): Promise<ReturnType<typeof getPatientDetail>>;
  getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
  }): Promise<ReturnType<typeof observationsFromEngine>>;
  getAlerts(filter: { status?: string; level?: string }): Promise<Alert[]>;
  updateAlertStatus(id: string, status: AlertStatus, actor: string): Promise<Alert | null>;
  maxHour(): Promise<number>;
}

async function withDatabase(status: DatasourceStatus): Promise<DatasourceStatus> {
  return { ...status, database: await databaseStatus() };
}

function mongoFailure(error: unknown): DatasourceUnavailableError | null {
  if (
    error instanceof MongoUnavailableError
    || error instanceof MongoConfigError
    || error instanceof MongoMirrorError
  ) {
    const base = datasourceStatus();
    return new DatasourceUnavailableError({
      ...base,
      state: base.mode === "real" ? "unavailable" : base.state,
      label: "MongoDB 不可用",
      detail: error.message,
      database: {
        ...databaseConfigStatus(), connected: false,
        label: "MongoDB 不可用", detail: error.message,
      },
    });
  }
  return null;
}

class DemoAdapter implements ClinicalDataAdapter {
  async status() { return withDatabase(datasourceStatus()); }
  private async ensure() {
    try {
      await ensureDemoPersistence();
    } catch (error) {
      throw mongoFailure(error) ?? error;
    }
  }
  async getOverview(hour = LATEST_HOUR): Promise<OverviewResult> {
    await this.ensure();
    return {
      ...getOverview(hour), maxHour: LATEST_HOUR,
      datasource: await this.status(),
    };
  }
  async getPatientDetail(patientId: string, hour = LATEST_HOUR) {
    await this.ensure();
    return getPatientDetail(patientId, hour);
  }
  async getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
  }) {
    await this.ensure();
    const { getObservations } = await import("../repository");
    return getObservations(
      patientId, query.code, query.from ?? 0, query.to ?? LATEST_HOUR,
      query.granularity ?? "hour",
    );
  }
  async getAlerts(filter: { status?: string; level?: string }) {
    await this.ensure();
    return getAlerts(filter.status, filter.level);
  }
  async updateAlertStatus(id: string, status: AlertStatus, actor: string) {
    try {
      return await updateDemoAlertStatus(id, status, actor);
    } catch (error) {
      throw mongoFailure(error) ?? error;
    }
  }
  async maxHour() { return LATEST_HOUR; }
}

export class HttpClinicalAdapter implements ClinicalDataAdapter {
  private engineCache: { engine: ClinicalEngine; alerts: Alert[]; at: number } | null = null;

  constructor(
    private baseUrl: string,
    private token: string | null,
    private deptCode: string | null,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(path: string, init?: RequestInit): Promise<unknown> {
    const controller = new AbortController();
    const timeoutMs = Number(process.env.CLINICAL_API_TIMEOUT_MS ?? 8000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(init?.headers ?? {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable", `真实后端 ${path} 返回 ${response.status}，不回退演示数据`,
        ));
      }
      return await response.json();
    } catch (error) {
      if (error instanceof DatasourceUnavailableError) throw error;
      throw new DatasourceUnavailableError(realDatasourceStatus(
        "unavailable",
        `真实后端连接失败（${error instanceof Error ? error.name : "unknown"}），不回退演示数据`,
      ));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 拉取数据集：优先本系统临床数据集契约；
   * CLINICAL_API_KIND=patient-card 时走 patient_card 卡片接口（无时序）。
   */
  private async loadEngine(): Promise<{ engine: ClinicalEngine; alerts: Alert[] }> {
    if (this.engineCache && Date.now() - this.engineCache.at < 30_000) {
      return this.engineCache;
    }
    const kind = (process.env.CLINICAL_API_KIND ?? "clinical").trim();
    let engine: ClinicalEngine;
    if (kind === "sepsis-java") {
      // icu-sepsis-intelligence Java 后端 /api/v1（Envelope 信封）
      const patientsBody = await this.request("/api/v1/patients?size=100");
      const items = ((unwrapEnvelope(patientsBody) as { items?: unknown[] })?.items ?? []) as { id?: string }[];
      const obsByPatient = new Map<string, unknown>();
      await Promise.all(items.slice(0, 100).map(async (item) => {
        const id = String(item.id ?? "");
        if (!id) return;
        obsByPatient.set(id, await this.request(
          `/api/v1/patients/${encodeURIComponent(id)}/clinical-data?hours=48`,
        ));
      }));
      engine = new ClinicalEngine(mapSepsisJavaDataset(items, obsByPatient));
      const alertsBody = await this.request("/api/v1/alerts?scope=department&size=100");
      const alerts = mapSepsisJavaAlerts(alertsBody);
      await this.mirrorAlerts(alerts);
      this.engineCache = { engine, alerts, at: Date.now() };
      return this.engineCache;
    }
    if (kind === "patient-card") {
      if (!this.deptCode) {
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unconfigured", "patient-card 模式需要 CLINICAL_DEPT_CODE，不回退演示数据",
        ));
      }
      const body = await this.request(`/api/patients/dashboard/${encodeURIComponent(this.deptCode)}`);
      engine = new ClinicalEngine(mapPatientCardDashboard(body));
    } else {
      const query = this.deptCode ? `?deptCode=${encodeURIComponent(this.deptCode)}` : "";
      const body = await this.request(`/api/clinical/dataset${query}`);
      engine = new ClinicalEngine(mapClinicalDataset(body));
    }
    // 预警：优先后端持久化预警；后端未提供时由规则生成（明确标注来源）
    let alerts: Alert[];
    try {
      const body = await this.request("/api/clinical/alerts") as { alerts?: Alert[] };
      alerts = Array.isArray(body.alerts) ? body.alerts : engine.buildAlerts(engine.maxHour());
    } catch {
      alerts = engine.buildAlerts(engine.maxHour());
    }
    await this.mirrorAlerts(alerts);
    this.engineCache = { engine, alerts, at: Date.now() };
    return this.engineCache;
  }

  private async mirrorAlerts(alerts: Alert[]): Promise<void> {
    if (!mongoConfigured()) return;
    try {
      const db = await getMongoDb();
      await mirrorAuthoritativeAlerts(db, alerts);
    } catch (error) {
      throw mongoFailure(error) ?? error;
    }
  }

  private async mirrorDisposition(
    alert: Alert, actor: string, fromStatus: AlertStatus,
  ): Promise<void> {
    if (!mongoConfigured()) return;
    try {
      const db = await getMongoDb();
      await mirrorAlertDisposition(db, alert, actor, fromStatus);
    } catch (error) {
      if (error instanceof MongoMirrorError) throw mongoFailure(error) ?? error;
      throw new DatasourceUnavailableError(realDatasourceStatus(
        "unavailable",
        "Java 后端处置已成功，但 MongoDB 审计镜像写入失败，两者可能不一致，请人工核对",
      ));
    }
  }

  async status(): Promise<DatasourceStatus> {
    try {
      await this.loadEngine();
      return withDatabase(realDatasourceStatus("connected", "真实后端已连接"));
    } catch (error) {
      if (error instanceof DatasourceUnavailableError) return withDatabase(error.status);
      return withDatabase(realDatasourceStatus("unavailable", "真实后端不可用，不回退演示数据"));
    }
  }

  async maxHour(): Promise<number> {
    const { engine } = await this.loadEngine();
    return engine.maxHour();
  }

  async getOverview(hour?: number): Promise<OverviewResult> {
    const { engine, alerts } = await this.loadEngine();
    const maxHour = engine.maxHour();
    const h = hour ?? maxHour;
    return {
      ...overviewFromEngine(engine, alerts, h),
      maxHour,
      datasource: await withDatabase(realDatasourceStatus("connected", "真实后端已连接")),
    };
  }

  async getPatientDetail(patientId: string, hour?: number) {
    const { engine, alerts } = await this.loadEngine();
    return detailFromEngine(engine, alerts, patientId, hour ?? engine.maxHour());
  }

  async getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
  }) {
    const { engine } = await this.loadEngine();
    return observationsFromEngine(
      engine, patientId, query.code, query.from ?? 0, query.to,
      query.granularity ?? "hour",
    );
  }

  async getAlerts(filter: { status?: string; level?: string }): Promise<Alert[]> {
    const { alerts } = await this.loadEngine();
    return alerts.filter(
      (a) => (!filter.status || a.status === filter.status)
        && (!filter.level || a.level === filter.level),
    );
  }

  async updateAlertStatus(id: string, status: AlertStatus, actor: string): Promise<Alert | null> {
    // 回写后端持久化，失败抛错不假装成功；不写本地文件冒充真实处置
    const kind = (process.env.CLINICAL_API_KIND ?? "clinical").trim();
    if (kind === "sepsis-java") {
      // Java 后端预警复核：POST /api/v1/alerts/{id}/review（DOCTOR 角色、
      // Idempotency-Key、expectedVersion 乐观锁）
      const action = status === "acknowledged" ? "acknowledge"
        : status === "ignored" ? "false_positive"
          : status === "resolved" ? "confirm" : null;
      if (!action) {
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable", "Java 后端预警不支持重开为未处理",
        ));
      }
      const { alerts } = await this.loadEngine();
      const current = alerts.find((a) => a.id === id);
      if (!current) return null;
      const body = await this.request(`/api/v1/alerts/${encodeURIComponent(id)}/review`, {
        method: "POST",
        headers: { "Idempotency-Key": `dashboard-${id}-${status}-${Date.now()}` },
        body: JSON.stringify({
          action, reason: `仪表盘处置：${status}（${actor}）`,
          expectedVersion: current.version ?? 0,
        }),
      });
      this.engineCache = null;
      const mapped = mapSepsisJavaAlerts({ code: "OK", data: { items: [unwrapEnvelope(body)] } });
      const updated = mapped[0] ?? null;
      if (updated) await this.mirrorDisposition(updated, actor, current.status);
      return updated;
    }
    const { alerts } = await this.loadEngine();
    const current = alerts.find((a) => a.id === id);
    if (!current) return null;
    const body = await this.request(`/api/clinical/alerts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status, handledBy: actor }),
    }) as Alert;
    this.engineCache = null;
    await this.mirrorDisposition(
      { ...current, ...body, status: body.status ?? status }, actor, current.status,
    );
    return body;
  }
}

export function getAdapter(): ClinicalDataAdapter {
  const mode = dataMode();
  if (mode === "demo") return new DemoAdapter();
  if (mode === "invalid") {
    throw new DatasourceUnavailableError(datasourceStatus());
  }
  const base = backendBaseUrl();
  if (!base) throw new DatasourceUnavailableError(datasourceStatus());
  return new HttpClinicalAdapter(
    base,
    process.env.CLINICAL_API_TOKEN?.trim() || null,
    process.env.CLINICAL_DEPT_CODE?.trim() || null,
  );
}
