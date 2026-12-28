"use client";

/**
 * 总览患者卡片：只留床号、姓名、年龄性别、诊断一行、
 * 异常体征与风险标签；正常体征不显示，详情进患者工作台看。
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import RiskBadge, { RISK_BAR } from "./RiskBadge";
import EmptyState from "./EmptyState";
import { DeptHandoverList } from "./AiFeaturesPanel";
import {
  METRICS, RISK_LABEL,
  type CardTag, type MetricCode, type RiskLevel,
} from "@/lib/types";

export interface OverviewCard {
  patientId: string;
  bed: string | null;
  name: string | null;
  age: number | null;
  sex: string;
  diagnosis: string | null;
  losDays: number | null;
  admitTime: string | null;
  mrn: string | null;
  admissionNo: string | null;
  medicalGroup: string | null;
  bedDoctor: string | null;
  pendingAlertCount: number;
  alertId: string | null;
  tags: CardTag[];
  risk: RiskLevel;
  riskUncertain: boolean;
  sofa: number;
  sofaComplete: boolean;
  qsofa: number;
  vitals: Partial<Record<MetricCode, number | null>>;
  alertReason: string | null;
  alertLevel: RiskLevel | null;
}

const VITAL_CODES: MetricCode[] = ["hr", "map", "rr", "spo2", "temp", "lactate"];
const RANK: Record<RiskLevel, number> = { high: 3, warn: 2, watch: 1, stable: 0 };

function vitalSeverity(code: MetricCode, value: number | null | undefined): "normal" | "abnormal" | "critical" | "missing" {
  if (value === null || value === undefined) return "missing";
  if (code === "map" && value < 65) return "critical";
  if (code === "spo2" && value < 90) return "critical";
  if (code === "lactate" && value >= 4) return "critical";
  const ref = METRICS[code].ref;
  if (ref && (value < ref[0] || value > ref[1])) return "abnormal";
  return "normal";
}

const TAG_STYLE: Record<CardTag["level"], string> = {
  info: "border-[#b9dcf6] bg-[#e5f2fc] text-[#1558b0]",
  low: "border-[#d7e5f7] bg-[#f4f8ff] text-[#1558b0]",
  medium: "border-[#d7e5f7] bg-[#f4f8ff] text-[#1558b0]",
  high: "border-[#f3c2c2] bg-[#fdecec] text-risk-high",
  unknown: "border-[#d7d5d2] bg-[#f0efed] text-host-muted",
};

export default function OverviewBoard({
  cards, emptyBeds = 0, totalPatients, demo = false, onRefresh,
}: {
  cards: OverviewCard[];
  /** 空床未知为 null：不画空床卡、不按 0 处理 */
  emptyBeds?: number | null;
  /** 全量在院数（列表截断时 > cards.length） */
  totalPatients?: number;
  demo?: boolean;
  /** 真重拉授权数据（递增加载代次）；未传时退回路由刷新 */
  onRefresh?: () => void;
}) {
  const router = useRouter();
  const [riskFilter, setRiskFilter] = useState<string>("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [sort, setSort] = useState<string>("risk");
  const groups = useMemo(
    () => [...new Set(cards.map((c) => c.medicalGroup ?? "医疗组未知"))],
    [cards],
  );
  const filtering = riskFilter !== "all" || groupFilter !== "all" || query.trim() !== "";

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = cards.filter((c) =>
      (riskFilter === "all" || c.risk === riskFilter)
      && (groupFilter === "all" || (c.medicalGroup ?? "医疗组未知") === groupFilter)
      && (!q || (c.name ?? "").toLowerCase().includes(q)
        || (c.admissionNo ?? "").toLowerCase().includes(q)
        || (c.mrn ?? "").toLowerCase().includes(q)
        || (c.bed ?? "").toLowerCase().includes(q)));
    const sorted = [...filtered];
    if (sort === "risk") sorted.sort((a, b) => RANK[b.risk] - RANK[a.risk] || b.sofa - a.sofa);
    if (sort === "sofa") sorted.sort((a, b) => b.sofa - a.sofa);
    if (sort === "bed") sorted.sort((a, b) => (a.bed ?? "").localeCompare(b.bed ?? ""));
    if (sort === "los") sorted.sort((a, b) => (b.losDays ?? -1) - (a.losDays ?? -1));
    return sorted;
  }, [cards, riskFilter, groupFilter, query, sort]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="text-[13px] text-host-muted">
          风险
          <select className="ml-1.5" value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)}>
            <option value="all">全部</option>
            {(Object.keys(RISK_LABEL) as RiskLevel[]).map((level) => (
              <option key={level} value={level}>{RISK_LABEL[level]}</option>
            ))}
          </select>
        </label>
        <label className="text-[13px] text-host-muted">
          医疗组
          <select className="ml-1.5" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
            <option value="all">全部</option>
            {groups.map((group) => (
              <option key={group} value={group}>{group}</option>
            ))}
          </select>
        </label>
        <input
          type="search" className="w-44" placeholder="姓名 / 住院号 / 床号"
          aria-label="检索患者"
          value={query} onChange={(e) => setQuery(e.target.value)}
        />
        <label className="text-[13px] text-host-muted">
          排序
          <select className="ml-1.5" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="risk">按风险</option>
            <option value="sofa">按 SOFA</option>
            <option value="bed">按床号</option>
            <option value="los">按入科天数</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => (onRefresh ? onRefresh() : router.refresh())}
          className="btn btn-quiet"
        >
          刷新
        </button>
        <span className="ml-auto text-[12px] text-host-muted">
          显示 {visible.length} / {cards.length} 床
          {totalPatients !== undefined && totalPatients > cards.length
            ? `（在院共 ${totalPatients} 人，列表已截断）` : ""}
        </span>
      </div>

      <DeptHandoverList
        demo={demo}
        totalPatients={totalPatients}
        patients={[...cards]
          .sort((a, b) => (a.bed ?? "").localeCompare(b.bed ?? ""))
          .map((c) => ({ patientId: c.patientId, bed: c.bed, name: c.name }))}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 min-[1400px]:grid-cols-4">
        {visible.map((card) => {
          const abnormalVitals = VITAL_CODES
            .map((code) => ({ code, value: card.vitals[code], severity: vitalSeverity(code, card.vitals[code]) }))
            .filter((v) => v.severity === "abnormal" || v.severity === "critical");
          const missingVitals = VITAL_CODES.filter((code) => vitalSeverity(code, card.vitals[code]) === "missing").length;
          return (
          <article
            key={card.patientId}
            className="panel flex min-h-[132px] flex-col border-l-4 px-3.5 py-3"
            style={{ borderLeftColor: RISK_BAR[card.risk] }}
          >
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 text-[13px] font-semibold tabular-nums text-host-blue">{card.bed ?? "床位未知"}</span>
              <Link
                prefetch={false}
                href={`/patients/${encodeURIComponent(card.patientId)}`}
                className="min-w-0 truncate text-[18px] font-semibold leading-6 hover:text-host-blue hover:underline"
              >
                {card.name ?? "姓名未知"}
              </Link>
              <span className="ml-auto shrink-0 text-[12px] text-host-muted tabular-nums">
                {card.sex || "性别未知"}{card.age === null ? " · 年龄未知" : ` · ${card.age}岁`}
              </span>
            </div>

            <div className="mt-1 truncate text-[13px] leading-5 text-host-muted" title={card.diagnosis ?? "诊断未知"}>
              {card.diagnosis || "诊断未知"}
            </div>

            <div className="mt-2 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 tabular-nums">
              {abnormalVitals.map(({ code, value, severity }) => (
                <span
                  key={code}
                  className={severity === "critical" ? "font-semibold text-risk-high" : "font-semibold text-risk-warn"}
                >
                  {METRICS[code].label} {value!.toFixed(METRICS[code].decimals)}
                </span>
              ))}
              {missingVitals > 0 && (
                <span className="text-[12px] text-host-muted">体征缺失 {missingVitals} 项</span>
              )}
            </div>

            <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2">
              <RiskBadge level={card.risk} />
              {card.tags.map((tag) => (
                <span
                  key={tag.label} title={tag.tooltip}
                  className={`inline-flex h-6 items-center rounded border px-1.5 text-[12px] ${TAG_STYLE[tag.level]}`}
                >
                  {tag.label}
                </span>
              ))}
            </div>
          </article>
          );
        })}

        {!filtering && emptyBeds !== null && emptyBeds !== undefined
          && Array.from({ length: emptyBeds }, (_, i) => (
          <article
            key={`empty-${i}`}
            className="flex min-h-[132px] items-center justify-center rounded-lg border border-dashed border-[#ccd9ea] bg-[#f7fafd] text-[14px] text-host-muted"
          >
            空床
          </article>
        ))}
      </div>
      {visible.length === 0 && (filtering || !emptyBeds) && (filtering ? (
        <EmptyState
          kind="empty"
          title="筛选后暂无患者"
          detail="当前风险、医疗组或检索条件下没有患者，调整或清除筛选后再看。"
          action={(
            <button type="button" className="btn btn-ghost"
              onClick={() => { setRiskFilter("all"); setGroupFilter("all"); setQuery(""); }}>
              清除筛选
            </button>
          )}
        />
      ) : (
        <EmptyState
          kind="empty"
          title="暂无在院患者"
          detail="当前科室没有在院患者数据。"
        />
      ))}
    </div>
  );
}
