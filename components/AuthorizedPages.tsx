"use client";

/**
 * 各页面客户端数据装配：服务端只输出骨架，宿主授权成功后经现有受保护
 * API（/api/patients、/api/patients/[id]、/api/alerts、/api/quality、
 * /api/department、/api/data-quality）加载，装配口径与原服务端
 * platform-data/platform-services 一致；未授权不请求、过期/撤销清数据
 * （见 components/AuthorizedData.tsx）。DEMO 同样走授权后加载路径。
 */
import dynamic from "next/dynamic";
import type { OverviewCard } from "./OverviewBoard";
// 按页懒加载 Board：原静态 import 使每页背全部页面代码（约 +88KB gzip）
const OverviewBoard = dynamic(() => import("./OverviewBoard"));
const AlertsBoard = dynamic(() => import("./AlertsBoard"));
const QualityBoard = dynamic(() => import("./QualityBoard"));
const DepartmentBoard = dynamic(() => import("./DepartmentBoard"));
const PatientWorkspace = dynamic(() => import("./PatientWorkspace"));
const TimelineBoard = dynamic(() => import("./TimelineBoard"));
const MonitorBoard = dynamic(() => import("./MonitorBoard"));
const LabsBoard = dynamic(() => import("./LabsBoard"));
const OrganBoard = dynamic(() => import("./OrganBoard"));
const SepsisBoard = dynamic(() => import("./SepsisBoard"));
const NutritionBoard = dynamic(() =>
  import("./NutritionRespiratoryBoards").then((m) => m.NutritionBoard));
const RespiratoryBoard = dynamic(() =>
  import("./NutritionRespiratoryBoards").then((m) => m.RespiratoryBoard));
const RiskBoard = dynamic(() => import("./RiskBoard"));
const AiBoard = dynamic(() => import("./AiBoard"));
import { AuthorizedGate, useAuthorizedData } from "./AuthorizedData";
import EmptyState from "./EmptyState";
import { HostDataError, hostFetchJson } from "@/lib/host-data";
import {
  buildWorkspace, computeOverviewStats, type PatientWorkspace as Workspace,
} from "@/lib/workspace-data";
import {
  dataQualityStateText, type DataQualityReport,
} from "@/lib/data-quality";
import type { PatientBundle, SelectedBundle } from "@/lib/platform-data";
import type { OverviewResult } from "@/lib/adapters";
import type { Alert } from "@/lib/types";
import type { QualitySummary } from "@/lib/quality-adapter";
import type { DepartmentStats } from "@/lib/department-stats";
import type { QualityTrendPoint } from "@/lib/quality-adapter";

type Mode = "demo" | "real";

interface PatientsResponse {
  hour: number; maxHour: number; time: string; asOf: string | null;
  /** 总床位上游未给为 null（未知）；total 为全量在院数（列表可能截断） */
  totalBeds: number | null; pendingAlerts: number; total?: number;
  modelStatus: OverviewResult["modelStatus"];
  datasource: OverviewResult["datasource"];
  items: OverviewResult["items"];
}

type DetailResponse = PatientBundle["detail"] & {
  datasource: OverviewResult["datasource"];
  maxHour: number;
};

interface AgentStatus {
  configured: boolean; label: string;
  state: "unconfigured" | "demo" | "ready"; demo: boolean; detail: string;
}

const modeOf = (datasource: { mode: string }): Mode =>
  datasource.mode === "real" ? "real" : "demo";

async function fetchAgent(
  signal: AbortSignal, grantToken: string | null,
): Promise<AgentStatus> {
  return hostFetchJson<AgentStatus>("/api/agent", { signal, grantToken });
}

function workspaceOf(detail: DetailResponse, mode: Mode): Workspace {
  return buildWorkspace({
    mode,
    patient: detail.patient,
    stay: detail.stay,
    series: detail.series,
    interventions: detail.interventions,
    latestHour: detail.snapshot.hour,
    stays: detail.stays,
  });
}

// ------------------------------------------------------------------ 总览

interface OverviewData {
  overview: PatientsResponse;
  qualityReport: DataQualityReport | null;
}

export function OverviewPageClient() {
  const state = useAuthorizedData<OverviewData>(
    "page:read", "overview",
    async (signal, grantToken) => {
      // 总览与数据质量并行拉取（原串行瀑布）；数据质量为聚合接口，
      // 患者限定授权会被拒绝：失败明示未知，不掩盖总览
      const [overview, qualityReport] = await Promise.all([
        hostFetchJson<PatientsResponse>(
          "/api/patients?size=100", { signal, grantToken }),
        hostFetchJson<{ report: DataQualityReport }>(
          "/api/data-quality", { signal, grantToken })
          .then((r) => r.report)
          .catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            return null;
          }),
      ]);
      return { overview, qualityReport };
    },
  );
  return (
    <AuthorizedGate state={state}>
      {({ overview, qualityReport }) => {
        const cards: OverviewCard[] = overview.items.map((item) => ({
          patientId: item.patient.id,
          bed: item.stay.bed,
          name: item.patient.name,
          age: item.patient.age,
          sex: item.patient.sex,
          diagnosis: item.patient.diagnosis,
          losDays: item.losDays,
          admitTime: item.stay.admitTime,
          mrn: item.patient.mrn ?? null,
          admissionNo: item.patient.admissionNo ?? null,
          medicalGroup: item.patient.medicalGroup ?? null,
          bedDoctor: item.patient.bedDoctor ?? null,
          pendingAlertCount: item.pendingAlertCount,
          alertId: item.latestAlert?.id ?? null,
          tags: item.tags,
          risk: item.snapshot.risk,
          riskUncertain: item.snapshot.riskDetail.uncertain,
          sofa: item.snapshot.sofa.total,
          sofaComplete: item.snapshot.sofa.complete,
          qsofa: item.snapshot.qsofa.total,
          vitals: item.snapshot.latest,
          alertReason: item.latestAlert ? item.latestAlert.title : null,
          alertLevel: item.latestAlert?.level ?? null,
        }));
        const stats = computeOverviewStats(
          overview.items.map((item) => ({
            risk: item.snapshot.risk,
            medicalGroup: item.patient.medicalGroup ?? null,
            sepsisTriggered: item.snapshot.sepsis.triggered,
            organScores: item.snapshot.sofa.subScores.map((s) => s.score),
            sofaComplete: item.snapshot.sofa.complete,
            pendingAlertCount: item.pendingAlertCount,
          })),
          overview.totalBeds,
          overview.total ?? null,
        );
        const statItems = [
          { label: "总床位", value: stats.totalBeds === null ? "未知" : String(stats.totalBeds), tone: "" },
          { label: "在院", value: String(stats.occupied), tone: "" },
          { label: "空床", value: stats.emptyBeds === null ? "未知" : String(stats.emptyBeds), tone: "" },
          { label: "床位使用率", value: stats.usageRate === null ? "未知" : `${stats.usageRate}%`, tone: "" },
          { label: "高风险", value: String(stats.highRisk), tone: stats.highRisk > 0 ? "high" : "" },
          { label: "脓毒症预警", value: String(stats.sepsisAlerts), tone: stats.sepsisAlerts > 0 ? "warn" : "" },
          { label: "器官异常", value: String(stats.organAbnormal), tone: "" },
          { label: "待处理预警", value: String(overview.pendingAlerts), tone: overview.pendingAlerts > 0 ? "warn" : "" },
        ];
        const qualityText = qualityReport
          ? dataQualityStateText(qualityReport)
          : "未知（暂不可用，不按正常处理）";
        return (
          <div>
            <div className="panel mb-3">
              <div className="flex flex-wrap items-stretch px-2 py-2.5">
                {statItems.map((stat, i) => (
                  <div
                    key={stat.label}
                    className={`min-w-[72px] flex-1 px-3 ${i > 0 ? "border-l border-[#e3ecf8]" : ""}`}
                  >
                    <div className="text-[12px] leading-5 text-host-muted">{stat.label}</div>
                    <div className={`text-[26px] font-semibold leading-8 tabular-nums ${stat.tone === "high" ? "text-risk-high" : stat.tone === "warn" ? "text-risk-warn" : "text-host-text"}`}>
                      {stat.value}
                    </div>
                  </div>
                ))}
                <div className="flex w-full flex-col justify-center px-3 pt-1 text-left text-[12px] leading-5 text-host-muted lg:ml-auto lg:w-auto lg:pt-0 lg:text-right">
                  <div>
                    {overview.asOf
                      ? `数据截面 ${new Date(overview.asOf).toLocaleString("zh-CN", { hour12: false })}`
                      : `数据截至入科后第 ${overview.hour} 小时`}
                  </div>
                  {(stats.sofaIncomplete > 0 || (overview.modelStatus && !overview.modelStatus.available)) && (
                    <div>
                      {stats.sofaIncomplete > 0 ? `SOFA 不完整 ${stats.sofaIncomplete} 人（缺失不算正常）` : ""}
                      {stats.sofaIncomplete > 0 && overview.modelStatus && !overview.modelStatus.available ? " · " : ""}
                      {overview.modelStatus && !overview.modelStatus.available ? "模型未启用" : ""}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-b-lg border-t border-[#e3ecf8] bg-[#f7fafd] px-4 py-1.5 text-[13px] leading-6">
                <span className="text-host-muted">医疗组</span>
                {stats.groupDistribution.map((group) => (
                  <span key={group.group} className="tabular-nums">
                    {group.group} {group.count} 人
                    {group.highRisk > 0 && (
                      <span className="ml-1 text-risk-high">高风险 {group.highRisk}</span>
                    )}
                  </span>
                ))}
                <span
                  className="min-w-0 text-[12px] leading-5 text-host-muted xl:ml-auto xl:max-w-[52%] xl:truncate"
                  title={`数据质量：${qualityText}`}
                >
                  数据质量：{qualityText}
                </span>
              </div>
            </div>
            {stats.truncated && (
              <p className="mb-3 rounded-md border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-1.5 text-[13px] leading-6 text-[#92580a]">
                在院共 {stats.occupied} 人，本页仅加载前 {stats.loadedCount} 人；
                高风险、脓毒症预警、器官异常、SOFA 不完整与医疗组分布按已加载患者统计，
                未加载患者不在卡片中，请勿按全科结论处理。
              </p>
            )}
            <OverviewBoard
              cards={cards}
              emptyBeds={stats.emptyBeds}
              totalPatients={stats.occupied}
              demo={overview.datasource.mode === "demo"}
              onRefresh={() => state.retry()}
            />
          </div>
        );
      }}
    </AuthorizedGate>
  );
}

// ------------------------------------------------------- 选中患者类页面

async function loadSelectedBundle(
  patientIdParam: string | undefined,
  signal: AbortSignal, grantToken: string | null,
): Promise<SelectedBundle> {
  const overview = await hostFetchJson<PatientsResponse>(
    "/api/patients?size=100", { signal, grantToken });
  const mode = modeOf(overview.datasource);
  const inList = patientIdParam !== undefined
    ? overview.items.find((i) => i.patient.id === patientIdParam) ?? null
    : null;
  // 深链患者不在前 100 条可能是列表截断而非不存在：按 id 直查详情确认，
  // 只有直查 404 才报不存在；其他错误上抛，不误报、不静默换人。
  let patientNotFound: string | null = null;
  let detail: DetailResponse | null = null;
  const detailId = patientIdParam ?? overview.items[0]?.patient.id ?? null;
  const [loadedDetail, agent] = await Promise.all([
    detailId
      ? hostFetchJson<DetailResponse>(
        `/api/patients/${encodeURIComponent(detailId)}`,
        { signal, grantToken })
        .catch((error: unknown) => {
          if (patientIdParam !== undefined && !inList
            && error instanceof HostDataError && error.status === 404) {
            patientNotFound = patientIdParam;
            return null;
          }
          throw error;
        })
      : Promise.resolve(null),
    fetchAgent(signal, grantToken),
  ]);
  detail = loadedDetail;
  if (patientIdParam !== undefined && inList && !detail) {
    patientNotFound = patientIdParam;
  }
  const selectedItem = patientNotFound ? null : inList;
  const workspace = detail ? workspaceOf(detail, mode) : null;
  const listTotal = overview.total ?? overview.items.length;
  return {
    overview: overview as unknown as SelectedBundle["overview"],
    mode, selectedItem, detail, workspace, patientNotFound,
    agent, maxHour: overview.maxHour,
    listTotal,
    listTruncated: listTotal > overview.items.length,
  };
}

export type SelectedPageKind =
  | "monitor" | "labs" | "organ" | "sepsis" | "risk" | "ai" | "nutrition" | "respiratory";

const SELECTED_BOARDS = {
  monitor: MonitorBoard, labs: LabsBoard, organ: OrganBoard,
  sepsis: SepsisBoard, risk: RiskBoard, ai: AiBoard,
  nutrition: NutritionBoard, respiratory: RespiratoryBoard,
} as const;

function TruncationBanner({ bundle }: { bundle: SelectedBundle }) {
  if (!bundle.listTruncated) return null;
  return (
    <p className="mb-3 rounded-md border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-1.5 text-[13px] leading-6 text-[#92580a]">
      在院共 {bundle.listTotal} 人，本页患者列表仅加载前 {bundle.overview.items.length} 人；
      全科队列与计数按已加载患者统计，未加载患者不在列表中，请勿按全科结论处理。
    </p>
  );
}

export function SelectedPageClient({
  patient, kind,
}: {
  patient?: string;
  kind: SelectedPageKind;
}) {
  const Board = SELECTED_BOARDS[kind];
  const state = useAuthorizedData<SelectedBundle>(
    "page:read", `selected:${patient ?? ""}`,
    (signal, grantToken) => loadSelectedBundle(patient, signal, grantToken),
  );
  return (
    <AuthorizedGate state={state}>
      {(bundle) => (
        <div>
          <TruncationBanner bundle={bundle} />
          <Board bundle={bundle} />
        </div>
      )}
    </AuthorizedGate>
  );
}

export function TimelinePageClient({
  patient, fromHour, toHour, from, to,
}: {
  patient?: string;
  fromHour: number | null;
  toHour: number | null;
  from?: string;
  to?: string;
}) {
  const state = useAuthorizedData<SelectedBundle>(
    "page:read", `selected:${patient ?? ""}`,
    (signal, grantToken) => loadSelectedBundle(patient, signal, grantToken),
  );
  return (
    <AuthorizedGate state={state}>
      {(bundle) => {
        // 真实模式日期时间范围换算为 stay 内部小时（与 series 同口径）；
        // 演示模式直接用相对小时。非法时间忽略并由页面范围控件重新选择。
        let initialFromHour = fromHour;
        let initialToHour = toHour;
        if (bundle.mode === "real" && bundle.detail) {
          const snapshotMs = new Date(bundle.detail.snapshot.time).getTime();
          const detail = bundle.detail;
          const toInternal = (iso?: string): number | null => {
            if (!iso) return null;
            const ms = new Date(iso).getTime();
            if (!Number.isFinite(ms) || !Number.isFinite(snapshotMs)) return null;
            return detail.snapshot.hour - (snapshotMs - ms) / 3600_000;
          };
          initialFromHour = toInternal(from) ?? initialFromHour;
          initialToHour = toInternal(to) ?? initialToHour;
        }
        return (
          <div>
            <TruncationBanner bundle={bundle} />
            <TimelineBoard
              bundle={bundle}
              initialFromHour={initialFromHour}
              initialToHour={initialToHour}
            />
          </div>
        );
      }}
    </AuthorizedGate>
  );
}

// ------------------------------------------------------------- 患者工作台

type PatientData =
  | { notFound: true }
  | { notFound: false; bundle: PatientBundle };

export function PatientPageClient({
  id, tab, stay,
}: { id: string; tab?: string; stay?: string }) {
  const state = useAuthorizedData<PatientData>(
    "page:read", `patient:${id}:${stay ?? ""}`,
    async (signal, grantToken) => {
      try {
        const [detail, agent] = await Promise.all([
          hostFetchJson<DetailResponse>(
            `/api/patients/${encodeURIComponent(id)}`
            + (stay ? `?stay=${encodeURIComponent(stay)}` : ""),
            { signal, grantToken }),
          fetchAgent(signal, grantToken),
        ]);
        const mode = modeOf(detail.datasource);
        return {
          notFound: false as const,
          bundle: {
            detail, workspace: workspaceOf(detail, mode), mode,
            maxHour: detail.maxHour, agent,
          },
        };
      } catch (error) {
        // 患者/stay 不存在（或范围外隐藏）明确不存在，不换其他患者
        if (error instanceof HostDataError && error.status === 404) {
          return { notFound: true as const };
        }
        throw error;
      }
    },
  );
  return (
    <AuthorizedGate state={state}>
      {(data) => data.notFound ? (
        <EmptyState
          kind="not-found"
          title="页面或患者不存在"
          detail="该患者不存在、已出科或不在当前授权范围，未自动切换到其他患者，请返回总览重新选择。"
        />
      ) : (
        <PatientWorkspace bundle={data.bundle} initialTab={tab} />
      )}
    </AuthorizedGate>
  );
}

// ------------------------------------------------------------------ 预警

interface AlertsData {
  alerts: Alert[];
  /** 接口全量条数：初载 size=100 截断时明示 */
  total: number;
  mode: Mode;
  asOfTime: string | null;
}

export function AlertsPageClient({
  initialPatientId, initialAlertId,
}: { initialPatientId: string | null; initialAlertId: string | null }) {
  const state = useAuthorizedData<AlertsData>(
    "alert:read", "alerts",
    async (signal, grantToken) => {
      // 预警与截面时间并行；截面取总览（需 page:read），无权限时为未知
      // （不退回当前时间，超时档位不可统计由页面明示）
      const [result, asOfTime] = await Promise.all([
        (async () => {
          const page = await hostFetchJson<{
            alerts: Alert[]; total?: number;
            datasource: OverviewResult["datasource"];
          }>("/api/alerts?size=100", { signal, grantToken });
          // 深链 alertId 直查合并：不在首屏 100 条/筛选内也能定位高亮
          if (initialAlertId
            && !page.alerts.some((a) => a.id === initialAlertId)) {
            const direct = await hostFetchJson<{ alert: Alert }>(
              `/api/alerts/${encodeURIComponent(initialAlertId)}`,
              { signal, grantToken }).catch(() => null);
            if (direct?.alert) page.alerts = [direct.alert, ...page.alerts];
          }
          return page;
        })(),
        hostFetchJson<PatientsResponse>(
          "/api/patients?size=1", { signal, grantToken })
          .then((o) => o.asOf ?? o.time)
          .catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            return null;
          }),
      ]);
      return {
        alerts: result.alerts,
        total: result.total ?? result.alerts.length,
        mode: modeOf(result.datasource), asOfTime,
      };
    },
  );
  return (
    <div>
      <h1 className="page-title mb-3">预警中心</h1>
      <AuthorizedGate state={state}>
        {(data) => (
          <AlertsBoard
            key={`${initialPatientId ?? ""}|${initialAlertId ?? ""}`}
            initial={data.alerts}
            initialTotal={data.total}
            initialPatientId={initialPatientId}
            initialAlertId={initialAlertId}
            mode={data.mode}
            asOfTime={data.asOfTime}
          />
        )}
      </AuthorizedGate>
    </div>
  );
}

// ------------------------------------------------------------------ 质控

interface QualityData {
  mode: Mode;
  summary: QualitySummary | null;
  unavailableReason: string | null;
}

export function QualityPageClient() {
  const state = useAuthorizedData<QualityData>(
    "quality:read", "quality",
    async (signal, grantToken) => {
      try {
        const result = await hostFetchJson<{
          mode: Mode; summary: QualitySummary;
        }>("/api/quality", { signal, grantToken });
        return { mode: result.mode, summary: result.summary, unavailableReason: null };
      } catch (error) {
        // 规则源未接通（503）是明确状态而非加载失败；授权错误仍上抛
        if (error instanceof HostDataError && error.status === 503
          && error.body && typeof error.body.mode === "string") {
          return {
            mode: error.body.mode === "real" ? "real" as const : "demo" as const,
            summary: null,
            unavailableReason: error.message,
          };
        }
        throw error;
      }
    },
  );
  return (
    <AuthorizedGate state={state}>
      {(data) => (
        <QualityBoard
          mode={data.mode}
          summary={data.summary}
          unavailableReason={data.unavailableReason}
          onRetry={state.retry}
        />
      )}
    </AuthorizedGate>
  );
}

// ------------------------------------------------------------------ 科室

interface DepartmentData {
  stats: DepartmentStats;
  qualityTrend: QualityTrendPoint[];
  qualityTrendLabel: string;
}

export function DepartmentPageClient() {
  const state = useAuthorizedData<DepartmentData>(
    "page:read", "department",
    (signal, grantToken) => hostFetchJson<DepartmentData>(
      "/api/department", { signal, grantToken }),
  );
  return (
    <AuthorizedGate state={state}>
      {(data) => (
        <DepartmentBoard
          stats={data.stats}
          qualityTrend={data.qualityTrend}
          qualityTrendLabel={data.qualityTrendLabel}
        />
      )}
    </AuthorizedGate>
  );
}
