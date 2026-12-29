/**
 * 临床数据适配器：演示与真实两条路径，严格隔离。
 * - DemoAdapter：模拟种子 + 预警持久化（配置 Mongo 走 demo 库，未配置本地文件）；
 * - HttpClinicalAdapter：对接 Java 后端（icu-sepsis-intelligence /
 *   patient_card 方向，见 docs/ARCHITECTURE.md），base URL 与鉴权走环境变量，
 *   超时/错误明确抛出，绝不回退种子数据。
 * 真实模式预警处置经后端回写为权威，Mongo 只存审计镜像；
 * 任一步失败明确报错，不假装成功或一致。
 */
import { isDirtyDeptCode } from "../dept-code";
import { ClinicalEngine } from "../clinical-engine";
import {
  DatasourceUnavailableError, backendBaseUrl, clinicalApiKind, dataMode,
  datasourceStatus, timeoutEnvMs,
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
import { createHash } from "node:crypto";
import { assertAlertTransition } from "../alert-lifecycle";
import { probeJavaBackend } from "../backend-probe";
import { internalPatientId, pickCurrentStay } from "../identity";
import type { Alert, AlertStatus, BackendAssessment, ModelStatus } from "../types";
import {
  buildDataQualityReport, type DataQualityReport,
} from "../data-quality";
import {
  mapBackendAssessment, mapClinicalDataset, mapModelStatus,
  mapPatientCardDashboard, mapSepsisJavaAlerts, mapSepsisJavaDataset,
  unwrapEnvelope,
} from "./mapping";

/** 时序/评估请求并发上限，避免一次刷新对每患者无控制并发 */
export const MAX_CONCURRENT_REQUESTS = 5;
export const PATIENT_PAGE_SIZE = 100;
export const MAX_PATIENT_PAGES = 20;

export async function mapWithConcurrency<T, R>(
  items: T[], limit: number, fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

/** 稳定幂等键：同一处置意图重试生成同一键，版本/动作变化才换键 */
export function stableIdempotencyKey(
  alertId: string, action: string, expectedVersion: number, actor: string,
): string {
  const digest = createHash("sha256")
    .update(`${alertId}|${action}|${expectedVersion}|${actor}`)
    .digest("hex").slice(0, 32);
  return `dashboard-${digest}`;
}

export interface OverviewResult extends ReturnType<typeof getOverview> {
  maxHour: number;
  datasource: DatasourceStatus;
}

export interface ClinicalDataAdapter {
  status(): Promise<DatasourceStatus>;
  getOverview(point?: number | { asOf: Date }): Promise<OverviewResult>;
  getPatientDetail(
    patientId: string,
    point?: number | { hour?: number; asOf?: Date; stayId?: string },
  ): Promise<ReturnType<typeof getPatientDetail>>;
  getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
    fromTime?: Date; toTime?: Date; stayId?: string;
  }): Promise<ReturnType<typeof observationsFromEngine>>;
  getAlerts(filter: { status?: string; level?: string; asOf?: Date }): Promise<Alert[]>;
  updateAlertStatus(id: string, status: AlertStatus, actor: string, reason?: string): Promise<Alert | null>;
  maxHour(): Promise<number>;
  /** 数据质量报告：演示标 DEMO 自检；真实无数据明确 no_data 不造数 */
  getDataQualityReport(): Promise<DataQualityReport>;
  getBackendAssessment?(patientId: string): Promise<BackendAssessment | null>;
  getModelStatus?(): Promise<ModelStatus | null>;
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
      detail: error instanceof MongoMirrorError
        ? "处置审计镜像写入失败，请人工核对"
        : "本系统 MongoDB 不可用（连接/配置问题），不降级冒充持久化成功",
      database: {
        ...databaseConfigStatus(), connected: false,
        label: "MongoDB 不可用",
        detail: "本系统 MongoDB 不可用（连接/配置问题）",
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
  async getOverview(point: number | { asOf: Date } = LATEST_HOUR): Promise<OverviewResult> {
    await this.ensure();
    const { overviewFromEngine, demoEngine, getAlerts: demoAlerts } =
      await import("../repository");
    return {
      ...overviewFromEngine(demoEngine(), demoAlerts(), point),
      maxHour: LATEST_HOUR,
      datasource: await this.status(),
    };
  }
  async getPatientDetail(
    patientId: string,
    point?: number | { hour?: number; asOf?: Date; stayId?: string },
  ) {
    await this.ensure();
    const { detailFromEngine, demoEngine, allDemoAlerts } =
      await import("../repository");
    // 指定 stay 且未给截面时由仓储取该 stay 末次观测小时，不套当前 LATEST
    const resolved = point ?? LATEST_HOUR;
    return detailFromEngine(
      demoEngine(), allDemoAlerts(), patientId, resolved,
      { historySupported: true },
    );
  }
  async getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
    fromTime?: Date; toTime?: Date; stayId?: string;
  }) {
    await this.ensure();
    const { observationsFromEngine, demoEngine } = await import("../repository");
    return observationsFromEngine(
      demoEngine(), patientId, query.code, query.from ?? 0,
      query.to ?? (query.stayId ? undefined : LATEST_HOUR),
      query.granularity ?? "hour",
      { fromTime: query.fromTime, toTime: query.toTime },
      query.stayId,
    );
  }
  async getAlerts(filter: { status?: string; level?: string; asOf?: Date }) {
    await this.ensure();
    const alerts = getAlerts(filter.status, filter.level);
    return filter.asOf
      ? alerts.filter((a) => a.time
        && new Date(a.time).getTime() <= filter.asOf!.getTime())
      : alerts;
  }
  async updateAlertStatus(id: string, status: AlertStatus, actor: string, reason?: string) {
    try {
      return await updateDemoAlertStatus(id, status, actor, reason);
    } catch (error) {
      throw mongoFailure(error) ?? error;
    }
  }
  async maxHour() { return LATEST_HOUR; }
  async getDataQualityReport(): Promise<DataQualityReport> {
    await this.ensure();
    const { demoEngine } = await import("../repository");
    const dataset = demoEngine().dataset;
    // 演示截面以种子最新观测时刻为 asOf，避免把演示数据误报陈旧
    const latest = dataset.observations.reduce(
      (max, o) => Math.max(max, new Date(o.time).getTime()), 0,
    );
    return buildDataQualityReport({
      mode: "demo",
      patients: dataset.patients, stays: dataset.stays,
      observations: dataset.observations,
      interventions: dataset.interventions,
      mapping: null,
      asOf: latest ? new Date(latest) : new Date(),
    });
  }
}

export class HttpClinicalAdapter implements ClinicalDataAdapter {
  private engineCache: { engine: ClinicalEngine; alerts: Alert[]; at: number } | null = null;
  private engineInFlight: {
    generation: number;
    promise: Promise<{ engine: ClinicalEngine; alerts: Alert[] }>;
  } | null = null;
  /** 缓存代次：处置失效后递增，失效前已在飞的旧加载不得回填缓存 */
  private generation = 0;

  private invalidateCache(): void {
    this.generation += 1;
    this.engineCache = null;
  }

  constructor(
    private baseUrl: string,
    private token: string | null,
    private deptCode: string | null,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(path: string, init?: RequestInit): Promise<unknown> {
    const controller = new AbortController();
    const timeoutMs = timeoutEnvMs("CLINICAL_API_TIMEOUT_MS");
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(init?.headers ?? {}),
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = response.status === 401 || response.status === 403
          ? `真实后端鉴权失败（${response.status}），请核对令牌与角色权限，不回退演示数据`
          : response.status === 409
            ? "真实后端状态冲突（409）：版本已变化或幂等键冲突，请刷新后重试"
            : response.status === 404
              ? "真实后端资源不存在（404），不回退演示数据"
              : `真实后端返回 ${response.status}，不回退演示数据`;
        throw new DatasourceUnavailableError(
          realDatasourceStatus("unavailable", detail), response.status,
        );
      }
      const declared = Number(response.headers?.get?.("content-length"));
      if (Number.isFinite(declared) && declared > 32 * 1024 * 1024) {
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable", "真实后端响应过大，拒绝处理，不回退演示数据",
        ), 502);
      }
      if (typeof response.text === "function") {
        const text = await response.text();
        if (text.length > 32 * 1024 * 1024) {
          throw new DatasourceUnavailableError(realDatasourceStatus(
            "unavailable", "真实后端响应过大，拒绝处理，不回退演示数据",
          ), 502);
        }
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new DatasourceUnavailableError(realDatasourceStatus(
            "unavailable", "真实后端响应不是合法 JSON，不回退演示数据",
          ), 502);
        }
      }
      return await response.json();
    } catch (error) {
      if (error instanceof DatasourceUnavailableError) throw error;
      const timedOut = error instanceof Error && error.name === "AbortError";
      throw new DatasourceUnavailableError(realDatasourceStatus(
        "unavailable",
        timedOut
          ? `真实后端请求超时（${timeoutMs}ms），不回退演示数据`
          : `真实后端连接失败（${error instanceof Error ? error.name : "unknown"}），不回退演示数据`,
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
    // singleflight：缓存过期瞬间并发请求合并为一次全量拉取，
    // 防重复镜像写与旧截面覆盖新缓存；处置失效（代次变化）后
    // 不再加入旧代次的在飞加载，避免拿到处置前截面
    if (this.engineInFlight
      && this.engineInFlight.generation === this.generation) {
      return this.engineInFlight.promise;
    }
    const generation = this.generation;
    const promise = this.loadEngineFresh(generation)
      .finally(() => {
        if (this.engineInFlight?.promise === promise) this.engineInFlight = null;
      });
    this.engineInFlight = { generation, promise };
    return promise;
  }

  private async loadEngineFresh(
    generation: number,
  ): Promise<{ engine: ClinicalEngine; alerts: Alert[] }> {
    const kind = clinicalApiKind();
    let engine: ClinicalEngine;
    if (kind === "sepsis-java") {
      // icu-sepsis-intelligence Java 后端 /api/v1（Envelope 信封）。
      // 患者分页拉全（page 0 起、size≤100、无 totalPages，靠 total 判断），
      // 科室范围由令牌/部署决定，服务端无科室参数。
      const items: { id?: string }[] = [];
      // total 缺失/非法时以短页为结束信号继续翻页，禁止首屏满页即
      // 截断；total 合法时按 total 判断完整性
      let total: number | null = null;
      let exhausted = false;
      for (let page = 0; page < MAX_PATIENT_PAGES; page++) {
        const body = await this.request(
          `/api/v1/patients?page=${page}&size=${PATIENT_PAGE_SIZE}`,
        );
        const data = unwrapEnvelope(body) as { items?: unknown[]; total?: number };
        const pageItems = (data?.items ?? []) as { id?: string }[];
        if (typeof data?.total === "number" && Number.isInteger(data.total)
          && data.total >= 0) total = data.total;
        items.push(...pageItems);
        if (pageItems.length < PATIENT_PAGE_SIZE
          || (total !== null && items.length >= total)) {
          exhausted = true; break;
        }
      }
      if (!exhausted || (total !== null && items.length < total)) {
        total = total ?? items.length + 1;
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable",
          `全科患者数 ${total} 超出单次拉取上限 ${MAX_PATIENT_PAGES * PATIENT_PAGE_SIZE}，拒绝截断展示`,
        ));
      }
      const obsByPatient = new Map<string, unknown>();
      await mapWithConcurrency(items, MAX_CONCURRENT_REQUESTS, async (item) => {
        const id = String(item.id ?? "");
        if (!id) return;
        obsByPatient.set(id, await this.request(
          `/api/v1/patients/${encodeURIComponent(id)}/clinical-data?hours=72`,
        ));
      });
      const dataset = mapSepsisJavaDataset(items, obsByPatient);
      // 科室优先级与模型状态（后端权威）；失败明确暴露，不静默当无数据
      const [wardBody, modelBody] = await Promise.all([
        this.request("/api/v1/quality/ward-priority"),
        this.request("/api/v1/models/status"),
      ]);
      const ward = unwrapEnvelope(wardBody) as {
        asOf?: string; ruleVersion?: string;
        cases?: { patientId: string; category: string; rank: number;
          reasons?: string[]; needsReReview?: boolean }[];
      };
      dataset.wardPriority = {
        asOf: ward?.asOf ?? null, ruleVersion: ward?.ruleVersion ?? null,
        cases: (ward?.cases ?? []).map((c) => ({
          patientId: internalPatientId(String(c.patientId)),
          category: c.category, rank: c.rank,
          reasons: c.reasons ?? [], needsReReview: c.needsReReview === true,
        })),
      };
      dataset.modelStatus = mapModelStatus(modelBody);
      engine = new ClinicalEngine(dataset);
      // 预警分页拉全
      const alerts: Alert[] = [];
      let alertTotal: number | null = null;
      let alertsExhausted = false;
      for (let page = 0; page < MAX_PATIENT_PAGES; page++) {
        const body = await this.request(
          `/api/v1/alerts?scope=department&page=${page}&size=${PATIENT_PAGE_SIZE}`,
        );
        const data = unwrapEnvelope(body) as { items?: unknown[]; total?: number };
        if (typeof data?.total === "number" && Number.isInteger(data.total)
          && data.total >= 0) alertTotal = data.total;
        alerts.push(...mapSepsisJavaAlerts(body));
        if ((data?.items?.length ?? 0) < PATIENT_PAGE_SIZE
          || (alertTotal !== null && alerts.length >= alertTotal)) {
          alertsExhausted = true; break;
        }
      }
      if (!alertsExhausted || (alertTotal !== null && alerts.length < alertTotal)) {
        alertTotal = alertTotal ?? alerts.length + 1;
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable",
          `预警数 ${alertTotal} 超出单次拉取上限 ${MAX_PATIENT_PAGES * PATIENT_PAGE_SIZE}，拒绝截断展示`,
        ));
      }
      await this.mirrorAlerts(alerts);
      const loaded = { engine, alerts, at: Date.now() };
      if (generation === this.generation) this.engineCache = loaded;
      return loaded;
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
      const body = await this.request("/api/clinical/alerts") as { alerts?: unknown };
      if (!Array.isArray(body.alerts)) {
        throw new DatasourceUnavailableError(realDatasourceStatus(
          "unavailable", "真实后端预警响应缺少 alerts 数组，不以本地规则冒充后端预警",
        ), 502);
      }
      alerts = (body.alerts as Alert[]).map((a) => ({ ...a, origin: "backend" as const }));
    } catch (error) {
      // 仅后端明确未提供预警接口（404）时降级本地规则并标注来源；
      // 鉴权/超时/5xx 必须暴露，禁止 Mock/规则掩盖真实错误
      if (error instanceof DatasourceUnavailableError && error.httpStatus === 404) {
        alerts = engine.buildAlerts(Math.min(engine.maxHour(), 24 * 30))
          .map((a) => ({ ...a, origin: "local-rule" as const }));
      } else {
        throw error;
      }
    }
    await this.mirrorAlerts(alerts);
    const loaded = { engine, alerts, at: Date.now() };
    if (generation === this.generation) this.engineCache = loaded;
    return loaded;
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
    // 轻量探活：只验后端身份/鉴权，不全量加载患者与预警、
    // 不触发镜像写。数据接口本身的可用性由各接口错误暴露。
    const probe = await probeJavaBackend({
      CLINICAL_API_BASE_URL: this.baseUrl,
      CLINICAL_API_KIND: clinicalApiKind(),
      CLINICAL_API_TOKEN: this.token ?? undefined,
    }, this.fetchImpl);
    if (probe.state === "reachable") {
      return withDatabase(realDatasourceStatus("connected", probe.detail));
    }
    return withDatabase(realDatasourceStatus("unavailable", probe.detail));
  }

  async maxHour(): Promise<number> {
    const { engine } = await this.loadEngine();
    return engine.maxHour();
  }

  async getOverview(point?: number | { asOf: Date }): Promise<OverviewResult> {
    const { engine, alerts } = await this.loadEngine();
    const maxHour = engine.maxHour();
    // 真实模式统一绝对时间截面：未传 asOf 用当前时刻，全科同一截面
    const resolved = point ?? { asOf: new Date() };
    return {
      ...overviewFromEngine(engine, alerts, resolved),
      maxHour,
      datasource: await withDatabase(realDatasourceStatus("connected", "真实后端已连接")),
    };
  }

  async getPatientDetail(
    patientId: string,
    point?: number | { hour?: number; asOf?: Date; stayId?: string },
  ) {
    const { engine, alerts } = await this.loadEngine();
    const stayId = typeof point === "object" ? point.stayId : undefined;
    // 上游 dataset 无任何已出科 stay 时明确标记不支持历史住院，不伪造；
    // 指定历史 stay 且未给截面时取该 stay 末次观测，不套当前 asOf。
    const historySupported = engine.dataset.stays.some((s) => s.dischargeTime);
    const resolved = point === undefined
      ? { asOf: new Date() }
      : stayId && point !== undefined && typeof point === "object"
        && point.asOf === undefined && point.hour === undefined
        ? { stayId }
        : point;
    const detail = detailFromEngine(
      engine, alerts, patientId, resolved, { historySupported },
    );
    if (detail && clinicalApiKind() === "sepsis-java") {
      // 后端评估只对应当前 stay；历史 stay 不调用（接口有落盘副作用且会串数据）
      detail.backendAssessment = detail.isHistorical
        ? detail.backendAssessment
        : await this.getBackendAssessment(patientId);
      detail.modelStatus = engine.dataset.modelStatus ?? null;
    }
    return detail;
  }

  /**
   * Java 后端权威评估：sepsis-assessment + icu05-bundle。
   * 注意两接口 GET 带落盘预警副作用，只在详情页按需调用，不轮询。
   * 后端无 SOFA 自动评分，sofa 保持 null，不用本地规则冒充。
   */
  async getBackendAssessment(patientId: string): Promise<BackendAssessment | null> {
    const { engine } = await this.loadEngine();
    const stay = pickCurrentStay(
      engine.dataset.stays.filter((s) => s.patientId === patientId),
    );
    if (!stay) return null;
    // 内部 id 反查外部 id：由 stay.externalStayId 与患者映射还原
    const externalPatientId = this.externalIdOf(engine, patientId);
    if (!externalPatientId) return null;
    const [assessmentBody, bundleBody] = await Promise.all([
      this.request(`/api/v1/patients/${encodeURIComponent(externalPatientId)}/sepsis-assessment`),
      this.request(`/api/v1/patients/${encodeURIComponent(externalPatientId)}/icu05-bundle`),
    ]);
    const assessment = mapBackendAssessment(
      assessmentBody, externalPatientId, stay.externalStayId,
    );
    const bundle = unwrapEnvelope(bundleBody) as Record<string, unknown>;
    const windows = Array.isArray(bundle?.windows) ? bundle.windows as Record<string, unknown>[] : [];
    assessment.bundle = {
      status: typeof bundle?.statusLabel === "string" ? bundle.statusLabel
        : typeof bundle?.status === "string" ? bundle.status : null,
      completed: windows.filter((w) => w.state === "met").length,
      total: windows.length || null,
      detail: typeof bundle?.message === "string" && bundle.message
        ? bundle.message : null,
    };
    if (!assessment.ruleVersion && typeof bundle?.ruleVersion === "string") {
      assessment.ruleVersion = bundle.ruleVersion;
    }
    return assessment;
  }

  private externalIdOf(engine: ClinicalEngine, patientId: string): string | null {
    // 内部 id = ext-<清洗>-<hash>，无法逆向；从数据集患者与 stay 映射表查找
    return engine.dataset.externalIdByPatientId?.get(patientId) ?? null;
  }

  async getModelStatus(): Promise<ModelStatus | null> {
    const { engine } = await this.loadEngine();
    return engine.dataset.modelStatus ?? null;
  }

  async getDataQualityReport(): Promise<DataQualityReport> {
    const { engine } = await this.loadEngine();
    const dataset = engine.dataset;
    return buildDataQualityReport({
      mode: "real",
      patients: dataset.patients, stays: dataset.stays,
      observations: dataset.observations,
      interventions: dataset.interventions,
      mapping: dataset.dataQuality ?? null,
      asOf: new Date(),
    });
  }

  async getObservations(patientId: string, query: {
    code?: string; from?: number; to?: number; granularity?: Granularity;
    fromTime?: Date; toTime?: Date; stayId?: string;
  }) {
    const { engine } = await this.loadEngine();
    return observationsFromEngine(
      engine, patientId, query.code, query.from ?? 0, query.to,
      query.granularity ?? "hour",
      { fromTime: query.fromTime, toTime: query.toTime },
      query.stayId,
    );
  }

  async getAlerts(filter: {
    status?: string; level?: string; asOf?: Date;
  }): Promise<Alert[]> {
    const { engine, alerts } = await this.loadEngine();
    // 当前预警中心不混历史 stay；stay 不在 dataset 中的后端预警保留待核对
    const historicalStayIds = new Set(
      engine.dataset.stays.filter((s) => s.dischargeTime).map((s) => s.id),
    );
    return alerts.filter(
      (a) => !historicalStayIds.has(a.stayId)
        && (!filter.status || a.status === filter.status)
        && (!filter.level || a.level === filter.level)
        && (!filter.asOf || (a.time
          && new Date(a.time).getTime() <= filter.asOf.getTime())),
    );
  }

  async updateAlertStatus(id: string, status: AlertStatus, actor: string, reason?: string): Promise<Alert | null> {
    // 回写后端持久化，失败抛错不假装成功；不写本地文件冒充真实处置
    const kind = clinicalApiKind();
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
      assertAlertTransition(current.status, status);
      if (current.status === status) return current;
      const body = await this.request(`/api/v1/alerts/${encodeURIComponent(id)}/review`, {
        method: "POST",
        headers: { "Idempotency-Key": stableIdempotencyKey(id, action, current.version ?? 0, actor) },
        body: JSON.stringify({
          action, reason: reason?.trim() ? `仪表盘处置：${reason.trim()}（${actor}）` : `仪表盘处置：${status}（${actor}）`,
          expectedVersion: current.version ?? 0,
        }),
      });
      this.invalidateCache();
      const mapped = mapSepsisJavaAlerts({ code: "OK", data: { items: [unwrapEnvelope(body)] } });
      const updated = mapped[0] ?? null;
      if (updated) await this.mirrorDisposition(updated, actor, current.status);
      return updated;
    }
    const { alerts } = await this.loadEngine();
    const current = alerts.find((a) => a.id === id);
    if (!current) return null;
    assertAlertTransition(current.status, status);
    if (current.status === status) return current; // 同状态重复处置幂等
    const body = await this.request(`/api/clinical/alerts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status, handledBy: actor, reason: reason?.trim() || undefined }),
    }) as Alert;
    this.invalidateCache();
    await this.mirrorDisposition(
      { ...current, ...body, status: body.status ?? status }, actor, current.status,
    );
    return body;
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __icuAdapterCache: { key: string; adapter: ClinicalDataAdapter } | undefined;
}

/** 进程级单例：engineCache 跨请求命中，避免每请求全量拉取；配置变化自动换实例 */
export function getAdapter(): ClinicalDataAdapter {
  const mode = dataMode();
  if (mode === "invalid") {
    throw new DatasourceUnavailableError(datasourceStatus());
  }
  const base = mode === "real" ? backendBaseUrl() : null;
  if (mode === "real" && !base) {
    throw new DatasourceUnavailableError(datasourceStatus());
  }
  if (mode === "real" && isDirtyDeptCode(process.env.CLINICAL_DEPT_CODE)) {
    // 占位/脏科室串禁止作为科室范围查询上游（M4/M16），明确配置错误
    throw new DatasourceUnavailableError({
      mode: "real", state: "invalid", label: "数据源配置错误",
      detail: "CLINICAL_DEPT_CODE 为占位/脏科室串，禁止作为科室范围，不回退演示数据",
      backendConfigured: true, checkedAt: new Date().toISOString(),
    });
  }
  const key = [
    mode, base ?? "", mode === "real" ? clinicalApiKind() : "",
    process.env.CLINICAL_DEPT_CODE?.trim() ?? "",
    // 令牌指纹（哈希非原文）：令牌轮换必须换适配器实例
    process.env.CLINICAL_API_TOKEN?.trim()
      ? createHash("sha256").update(process.env.CLINICAL_API_TOKEN.trim())
        .digest("hex").slice(0, 16)
      : "notoken",
  ].join("|");
  if (globalThis.__icuAdapterCache?.key === key) {
    return globalThis.__icuAdapterCache.adapter;
  }
  const adapter: ClinicalDataAdapter = mode === "demo"
    ? new DemoAdapter()
    : new HttpClinicalAdapter(
      base!,
      process.env.CLINICAL_API_TOKEN?.trim() || null,
      process.env.CLINICAL_DEPT_CODE?.trim() || null,
    );
  globalThis.__icuAdapterCache = { key, adapter };
  return adapter;
}
