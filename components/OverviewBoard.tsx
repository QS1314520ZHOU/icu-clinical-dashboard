"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import RiskBadge, { RISK_BAR } from "./RiskBadge";
import { METRICS, RISK_LABEL, type MetricCode, type RiskLevel } from "@/lib/types";

export interface OverviewCard {
  patientId: string;
  bed: string;
  name: string;
  age: number;
  sex: string;
  diagnosis: string;
  losDays: number;
  risk: RiskLevel;
  sofa: number;
  sofaComplete: boolean;
  qsofa: number;
  vitals: Partial<Record<MetricCode, number | null>>;
  alertReason: string | null;
  alertLevel: RiskLevel | null;
}

const VITAL_CODES: MetricCode[] = ["hr", "map", "rr", "spo2", "temp", "lactate"];
const RANK: Record<RiskLevel, number> = { high: 3, warn: 2, watch: 1, stable: 0 };

function vitalClass(code: MetricCode, value: number | null | undefined): string {
  if (value === null || value === undefined) return "text-host-muted";
  const ref = METRICS[code].ref;
  if (ref && (value < ref[0] || value > ref[1])) return "font-bold text-risk-warn";
  return "text-host-text";
}

export default function OverviewBoard({ cards }: { cards: OverviewCard[] }) {
  const [riskFilter, setRiskFilter] = useState<string>("all");
  const [sort, setSort] = useState<string>("risk");

  const visible = useMemo(() => {
    const filtered = cards.filter((c) => riskFilter === "all" || c.risk === riskFilter);
    const sorted = [...filtered];
    if (sort === "risk") sorted.sort((a, b) => RANK[b.risk] - RANK[a.risk] || b.sofa - a.sofa);
    if (sort === "sofa") sorted.sort((a, b) => b.sofa - a.sofa);
    if (sort === "bed") sorted.sort((a, b) => a.bed.localeCompare(b.bed));
    return sorted;
  }, [cards, riskFilter, sort]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <label className="text-[13px] text-host-muted">
          风险筛选
          <select className="ml-2" value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)}>
            <option value="all">全部</option>
            {(Object.keys(RISK_LABEL) as RiskLevel[]).map((level) => (
              <option key={level} value={level}>{RISK_LABEL[level]}</option>
            ))}
          </select>
        </label>
        <label className="text-[13px] text-host-muted">
          排序
          <select className="ml-2" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="risk">按风险</option>
            <option value="sofa">按 SOFA</option>
            <option value="bed">按床号</option>
          </select>
        </label>
        <span className="text-[13px] text-host-muted">显示 {visible.length} / {cards.length} 床</span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {visible.map((card) => (
          <article
            key={card.patientId}
            className="panel border-l-4"
            style={{ borderLeftColor: RISK_BAR[card.risk] }}
          >
            <div className="flex items-start justify-between px-3 pt-2.5">
              <div>
                <span className="text-[15px] font-bold tabular-nums">{card.bed}</span>
                <span className="ml-2 text-[14px] font-semibold">{card.name}</span>
                <span className="ml-1.5 text-[13px] text-host-muted tabular-nums">
                  {card.age}岁 · {card.sex} · 住院 {card.losDays} 天
                </span>
              </div>
              <RiskBadge level={card.risk} />
            </div>
            <div className="truncate px-3 pt-0.5 text-[13px] text-host-muted">{card.diagnosis}</div>

            <dl className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1.5 border-t border-[#e3ecf8] px-3 py-2.5">
              {VITAL_CODES.map((code) => {
                const value = card.vitals[code];
                return (
                  <div key={code}>
                    <dt className="text-[12px] text-host-muted">
                      {METRICS[code].label} <span className="text-[11px]">{METRICS[code].unit}</span>
                    </dt>
                    <dd className={`text-[17px] leading-6 tabular-nums ${vitalClass(code, value)}`}>
                      {value === null || value === undefined ? "缺失" : value.toFixed(METRICS[code].decimals)}
                    </dd>
                  </div>
                );
              })}
            </dl>

            <div className="flex items-baseline gap-4 border-t border-[#e3ecf8] px-3 py-2 text-[13px]">
              <span>
                SOFA{" "}
                <strong className={`text-[17px] tabular-nums ${card.sofa >= 6 ? "text-risk-high" : ""}`}>
                  {card.sofaComplete ? card.sofa : `≥${card.sofa}`}
                </strong>
                {!card.sofaComplete && <span className="text-host-muted">（有缺项）</span>}
              </span>
              <span>
                qSOFA{" "}
                <strong className={`text-[17px] tabular-nums ${card.qsofa >= 2 ? "text-risk-high" : ""}`}>
                  {card.qsofa}
                </strong>
              </span>
              <Link href={`/patients/${card.patientId}`} className="ml-auto font-semibold text-host-blue hover:underline">
                详情 →
              </Link>
            </div>

            {card.alertReason && (
              <div className={`border-t px-3 py-2 text-[12.5px] leading-5 ${
                card.alertLevel === "high"
                  ? "border-[#f3c2c2] bg-[#fdecec] text-risk-high"
                  : "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]"
              }`}>
                {card.alertReason}
              </div>
            )}
          </article>
        ))}
      </div>
      {visible.length === 0 && (
        <div className="panel px-4 py-10 text-center text-host-muted">该风险等级下暂无患者</div>
      )}
    </div>
  );
}
