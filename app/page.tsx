import OverviewBoard, { type OverviewCard } from "@/components/OverviewBoard";
import { getOverview } from "@/lib/repository";

export const dynamic = "force-dynamic";

export default function OverviewPage() {
  const overview = getOverview();
  const cards: OverviewCard[] = overview.items.map((item) => ({
    patientId: item.patient.id,
    bed: item.stay.bed,
    name: item.patient.name,
    age: item.patient.age,
    sex: item.patient.sex,
    diagnosis: item.patient.diagnosis,
    losDays: item.losDays,
    risk: item.snapshot.risk,
    sofa: item.snapshot.sofa.total,
    sofaComplete: item.snapshot.sofa.complete,
    qsofa: item.snapshot.qsofa.total,
    vitals: item.snapshot.latest,
    alertReason: item.latestAlert
      ? `${item.latestAlert.title}（第 ${item.latestAlert.hour} 小时触发）`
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
          数据截至入科后第 {overview.hour} 小时 · 按风险排序，先看最危险的患者
        </div>
      </div>
      <OverviewBoard cards={cards} />
    </div>
  );
}
