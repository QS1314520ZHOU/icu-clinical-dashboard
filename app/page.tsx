import OverviewBoard, { type OverviewCard } from "@/components/OverviewBoard";
import DataUnavailable from "@/components/DataUnavailable";
import { getAdapter } from "@/lib/adapters";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { computeOverviewStats } from "@/lib/workspace-data";
import { backendBaseUrl, dataMode } from "@/lib/datasource";
import { buildIntegrationStatus } from "@/lib/integration-status";
import { qualityConfigured } from "@/lib/quality-adapter";
import type { DataQualityReport } from "@/lib/data-quality";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  let overview;
  let qualityReport: DataQualityReport | null = null;
  try {
    const adapter = getAdapter();
    overview = await adapter.getOverview();
    // 数据质量报告与总览同源（适配器缓存），失败不掩盖总览但明示未知
    qualityReport = await adapter.getDataQualityReport().catch(() => null);
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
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
  );

  const statItems = [
    { label: "总床位", value: String(stats.totalBeds), danger: false },
    { label: "在院", value: String(stats.occupied), danger: false },
    { label: "空床", value: String(stats.emptyBeds), danger: false },
    { label: "床位使用率", value: stats.usageRate === null ? "未知" : `${stats.usageRate}%`, danger: false },
    { label: "高风险", value: String(stats.highRisk), danger: stats.highRisk > 0 },
    { label: "脓毒症预警", value: String(stats.sepsisAlerts), danger: stats.sepsisAlerts > 0 },
    { label: "器官异常", value: String(stats.organAbnormal), danger: stats.organAbnormal > 0 },
    { label: "待处理预警", value: String(overview.pendingAlerts), danger: overview.pendingAlerts > 0 },
  ];

  return (
    <div>
      <div className="panel mb-3">
        <div className="flex flex-wrap items-center">
          {statItems.map((stat, i) => (
            <div
              key={stat.label}
              className={`flex items-baseline gap-2 px-4 py-3 ${i > 0 ? "border-l border-[#e3ecf8]" : ""}`}
            >
              <span className="text-[13px] text-host-muted">{stat.label}</span>
              <span className={`text-[24px] font-bold leading-none tabular-nums ${stat.danger ? "text-risk-high" : "text-host-text"}`}>
                {stat.value}
              </span>
            </div>
          ))}
          <div className="ml-auto px-4 py-3 text-right text-[13px] text-host-muted">
            <div>
              {overview.datasource.label}
              {overview.datasource.mode === "demo" ? "（DEMO）" : ""}
              {overview.asOf
                ? ` · 数据截面 ${new Date(overview.asOf).toLocaleString("zh-CN", { hour12: false })}`
                : ` · 数据截至入科后第 ${overview.hour} 小时`}
            </div>
            <div>
              器官异常 = 任一器官子分 ≥2
              {stats.sofaIncomplete > 0 ? ` · SOFA 不完整 ${stats.sofaIncomplete} 人（缺失不算正常）` : ""}
              {overview.modelStatus && !overview.modelStatus.available ? " · 模型未启用" : ""}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-[#e3ecf8] bg-[#f7fafd] px-4 py-2 text-[13px]">
          <span className="font-semibold text-host-muted">医疗组分布</span>
          {stats.groupDistribution.map((group) => (
            <span key={group.group} className="tabular-nums">
              {group.group} <strong>{group.count}</strong> 人
              {group.highRisk > 0 && (
                <span className="ml-1 font-semibold text-risk-high">高风险 {group.highRisk}</span>
              )}
            </span>
          ))}
          <span className="ml-auto text-host-muted">床位状态（占用/空闲）与患者状态（风险等级）在卡片上分开标注</span>
        </div>
      </div>
      <div className="panel mb-3 px-4 py-2 text-[13px] leading-6">
        <span className="font-semibold">
          数据质量{overview.datasource.mode === "demo" ? "（DEMO 自检）" : ""}：
        </span>
        {qualityReport
          ? <span>{qualityReport.label}
            {qualityReport.issues.length
              ? ` · ${qualityReport.issues.slice(0, 3).join("；")}`
              : " · 逐项检查无异常提示"}
            {qualityReport.state === "no_data" ? " · 无数据不造数" : ""}
          </span>
          : <span>数据质量报告暂不可用（未知，不按正常处理）</span>}
        <span className="ml-4 font-semibold">联调状态：</span>
        <span>
          {buildIntegrationStatus({
            mode: dataMode(),
            clinicalConfigured: backendBaseUrl() !== null,
            qualityConfigured: qualityConfigured(),
            clinicalProbe: overview.datasource.state === "connected" ? "ok" : "unknown",
            qualityProbe: "unknown",
          }).map((item) => `${item.label}=${item.stateLabel}`).join(" · ")}
        </span>
      </div>
      <OverviewBoard cards={cards} emptyBeds={stats.emptyBeds} />
    </div>
  );
}
