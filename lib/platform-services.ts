/**
 * 第二批页面服务端装配（质控/科室）：复用适配层与质控适配层，
 * 演示/真实严格隔离，真实未配置明确未接通不回退种子。
 */
import { getAdapter } from "./adapters";
import { dataMode, DatasourceUnavailableError, datasourceStatus } from "./datasource";
import {
  buildDemoQuality, getQualityAdapter, QualityUnavailableError,
  type QualitySummary,
} from "./quality-adapter";
import { buildDepartmentStats, type DepartmentStats } from "./department-stats";
import type { QualityTrendPoint } from "./quality-adapter";
import { humanizeClinicalText, ruleVersionText } from "./display-text";

export interface QualityLoadResult {
  mode: "demo" | "real";
  summary: QualitySummary | null;
  unavailableReason: string | null;
  /** 上游状态码透传：鉴权失败与未配置可区分 */
  unavailableStatus?: number;
}

async function demoQualitySummary(): Promise<QualitySummary> {
  const adapter = getAdapter();
  const overview = await adapter.getOverview();
  const inputs = await Promise.all(overview.items.map(async (item) => {
    const detail = await adapter.getPatientDetail(item.patient.id);
    return {
      patientId: item.patient.id,
      bed: item.stay.bed,
      name: item.patient.name,
      medicalGroup: item.patient.medicalGroup ?? null,
      diagnosis: item.patient.diagnosis,
      sepsisTriggered: item.snapshot.sepsis.triggered,
      infectionPaired: item.snapshot.infectionPaired,
      hasInfectionEpisode: item.snapshot.suspectedInfectionHour !== null,
      lactate: item.snapshot.latest.lactate ?? null,
      map: item.snapshot.latest.map ?? null,
      interventions: detail?.interventions ?? [],
      snapshotHour: item.snapshot.hour,
      episodeHour: item.snapshot.suspectedInfectionHour,
      episodeMonth: item.snapshot.suspectedInfectionHour === null ? null
        : new Intl.DateTimeFormat("zh-CN", {
            timeZone: "Asia/Shanghai", year: "numeric", month: "long",
          }).format(new Date(
            new Date(item.snapshot.time).getTime()
            - (item.snapshot.hour - item.snapshot.suspectedInfectionHour) * 3600_000,
          )),
      lactatePoints: detail?.series.lactate ?? [],
    };
  }));
  return buildDemoQuality(inputs);
}

/**
 * 质控汇总装配：
 * - demo：DEMO 派生（标非正式统计）；
 * - real：只走 quality 规则源服务端转发，未配置/失败明确未接通；
 * - invalid：抛数据源配置错误。
 */
export async function loadQuality(period?: string): Promise<QualityLoadResult> {
  const mode = dataMode();
  if (mode === "invalid") {
    throw new DatasourceUnavailableError(datasourceStatus());
  }
  if (mode === "demo") {
    return { mode, summary: await demoQualitySummary(), unavailableReason: null };
  }
  if (period && !process.env.QUALITY_API_BASE_URL?.trim()) {
    // Java 内算按近 N 天汇总，不支持月份 period；明示不静默忽略。
    return { mode, summary: null,
      unavailableReason: "Java 后端 ICU-05 按近天数汇总，不支持月份周期查询。" };
  }
  const adapter = getQualityAdapter(period);
  if (!adapter) {
    return {
      mode,
      summary: null,
      unavailableReason: "真实模式未配置临床后端地址，ICU-05 汇总未接通。",
    };
  }
  try {
    return { mode, summary: await adapter.getIcu05Summary(), unavailableReason: null };
  } catch (error) {
    if (error instanceof QualityUnavailableError) {
      return { mode, summary: null, unavailableReason: error.message, unavailableStatus: error.httpStatus };
    }
    throw error;
  }
}

export interface DepartmentLoadResult {
  stats: DepartmentStats;
  qualityTrend: QualityTrendPoint[];
  qualityTrendLabel: string;
}

export async function loadDepartment(): Promise<DepartmentLoadResult> {
  const adapter = getAdapter();
  const overview = await adapter.getOverview();
  const mode = overview.datasource.mode === "real" ? "real" as const : "demo" as const;
  const alerts = await adapter.getAlerts({});

  let qualityTrend: QualityTrendPoint[] = [];
  let qualityTrendLabel: string;
  let qualityNote: string;
  if (mode === "demo") {
    const summary = await demoQualitySummary();
    qualityTrend = summary.trend;
    qualityTrendLabel = "演示数据，非正式统计（DEMO 模拟趋势）";
    qualityNote = `演示 ICU-05 完成率 ${summary.rate ?? "未知"}%（演示，非正式）；`
      + "正式统计按严格口径（待人工审核不进分母；完成状态未知进分母、不计完成、单列），见质控页。";
  } else {
    const quality = await loadQuality();
    if (quality.summary) {
      qualityTrend = quality.summary.trend;
      qualityTrendLabel = "Java 后端内算计数（严格口径分项不足时不展示比率）";
      qualityNote = (quality.summary.rateSuppressed
        ? "ICU-05 完成率因严格口径分项不足暂不展示；"
        : `ICU-05 严格口径完成率 ${quality.summary.rate ?? "不可评估"}%；`)
        + `${ruleVersionText(quality.summary.ruleVersion)}，详见质控页。`;
    } else {
      qualityTrendLabel = "质控规则源未接通";
      qualityNote = `${humanizeClinicalText(
        quality.unavailableReason, "质控规则源未接通")}，不回退演示数据。`;
    }
  }

  const stats = buildDepartmentStats({
    mode,
    totalBeds: overview.totalBeds,
    patients: overview.items.map((item) => ({
      patientId: item.patient.id,
      bed: item.stay.bed,
      medicalGroup: item.patient.medicalGroup ?? null,
      losDays: item.losDays,
      risk: item.snapshot.risk,
      sepsisTriggered: item.snapshot.sepsis.triggered,
      tags: item.tags,
      pendingAlertCount: item.pendingAlertCount,
    })),
    alerts,
    qualityNote,
    supportKnown: overview.supportKnown,
  });
  return { stats, qualityTrend, qualityTrendLabel };
}
