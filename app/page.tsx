import OverviewBoard, { type OverviewCard } from "@/components/OverviewBoard";
import DataUnavailable from "@/components/DataUnavailable";
import { getAdapter } from "@/lib/adapters";
import { DatasourceUnavailableError } from "@/lib/datasource";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  let overview;
  try {
    overview = await getAdapter().getOverview();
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
    bedDoctor: item.patient.bedDoctor ?? null,
    tags: item.tags,
    risk: item.snapshot.risk,
    riskUncertain: item.snapshot.riskDetail.uncertain,
    sofa: item.snapshot.sofa.total,
    sofaComplete: item.snapshot.sofa.complete,
    qsofa: item.snapshot.qsofa.total,
    vitals: item.snapshot.latest,
    alertReason: item.latestAlert
      ? item.latestAlert.title
      : null,
    alertLevel: item.latestAlert?.level ?? null,
  }));

  const stats = [
    { label: "总床位", value: overview.totalBeds, danger: false },
    { label: "占用", value: overview.occupied, danger: false },
    { label: "高风险患者", value: overview.highRisk, danger: overview.highRisk > 0 },
    { label: "未处理预警", value: overview.pendingAlerts, danger: overview.pendingAlerts > 0 },
  ];

  return (
    <div>
      <div className="panel mb-3 flex flex-wrap items-center">
        {stats.map((stat, i) => (
          <div
            key={stat.label}
            className={`flex items-baseline gap-2 px-5 py-3 ${i > 0 ? "border-l border-[#e3ecf8]" : ""}`}
          >
            <span className="text-[13px] text-host-muted">{stat.label}</span>
            <span className={`text-[24px] font-bold leading-none tabular-nums ${stat.danger ? "text-risk-high" : "text-host-text"}`}>
              {stat.value}
            </span>
          </div>
        ))}
        <div className="ml-auto px-5 py-3 text-[13px] text-host-muted">
          {overview.datasource.label}
          {overview.asOf
            ? ` · 数据截面 ${new Date(overview.asOf).toLocaleString("zh-CN", { hour12: false })}`
            : ` · 数据截至入科后第 ${overview.hour} 小时`}
          {" · 按风险排序"}
          {overview.modelStatus && !overview.modelStatus.available
            ? " · 模型不可用" : ""}
        </div>
      </div>
      <OverviewBoard cards={cards} emptyBeds={Math.max(0, overview.totalBeds - overview.occupied)} />
    </div>
  );
}
