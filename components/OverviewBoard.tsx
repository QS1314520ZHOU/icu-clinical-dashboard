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
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import type { FilterSpec } from "@/lib/filter-params";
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

/**
 * 多条件筛选（AND 组合）+ URL 同步。床号是自由字符串（演示 ICU-01、
 * 真实 hisBed 格式未定），无区间依据，只分有床位/床位未知。
 * 器官支持只认现有标签：通气/升压/CRRT 由干预记录派生（lib/repository.ts）；
 * ECMO/IABP 无干预类型与标签来源，数据未接入，不设选项、不编造。
 * 真实卡片路径无干预数据时标签缺失只代表未知，故不设「无支持」选项。
 */
export const OVERVIEW_FILTER_SPEC: FilterSpec = {
  risk: { defaultValue: "all", allowed: ["all", "high", "warn", "watch", "stable"] },
  group: { defaultValue: "all" },
  bed: { defaultValue: "all", allowed: ["all", "known", "unknown"] },
  support: { defaultValue: "all", allowed: ["all", "any", "vent", "vaso", "crrt"] },
  alert: { defaultValue: "all", allowed: ["all", "pending", "none"] },
  sort: { defaultValue: "risk", allowed: ["risk", "sofa", "bed", "los"] },
};

const SUPPORT_LABELS: Record<string, readonly string[]> = {
  vent: ["通气", "呼吸机", "机械通气", "有创通气"],
  vaso: ["升压", "升压药", "血管活性药"],
  crrt: ["CRRT", "连续肾脏替代"],
};
// ECMO/IABP 标签若上游将来真的给出，计入「任一支持」，但不单独设筛选
const SUPPORT_ANY_EXTRA = ["ECMO", "IABP"];

export function cardSupports(card: OverviewCard): Set<string> {
  const labels = new Set(card.tags.map((t) => t.label.trim()));
  const out = new Set<string>();
  for (const [key, aliases] of Object.entries(SUPPORT_LABELS)) {
    if (aliases.some((a) => labels.has(a))) out.add(key);
  }
  if (SUPPORT_ANY_EXTRA.some((a) => labels.has(a))) out.add("any-extra");
  return out;
}

export function filterOverviewCards(
  cards: OverviewCard[], values: Record<string, string>,
): OverviewCard[] {
  const q = (values.q ?? "").trim().toLowerCase();
  const filtered = cards.filter((c) => {
    if (values.risk && values.risk !== "all" && c.risk !== values.risk) return false;
    if (values.group && values.group !== "all"
      && (c.medicalGroup ?? "医疗组未知") !== values.group) return false;
    const hasBed = Boolean(c.bed?.trim());
    if (values.bed === "known" && !hasBed) return false;
    if (values.bed === "unknown" && hasBed) return false;
    if (values.support && values.support !== "all") {
      const supports = cardSupports(c);
      if (values.support === "any" ? supports.size === 0
        : !supports.has(values.support)) return false;
    }
    if (values.alert === "pending" && c.pendingAlertCount <= 0) return false;
    if (values.alert === "none" && c.pendingAlertCount > 0) return false;
    if (q && !(c.name ?? "").toLowerCase().includes(q)
      && !(c.admissionNo ?? "").toLowerCase().includes(q)
      && !(c.mrn ?? "").toLowerCase().includes(q)
      && !(c.bed ?? "").toLowerCase().includes(q)) return false;
    return true;
  });
  const sorted = [...filtered];
  if (values.sort === "sofa") sorted.sort((a, b) => b.sofa - a.sofa);
  else if (values.sort === "bed") {
    sorted.sort((a, b) => (a.bed ?? "").localeCompare(b.bed ?? ""));
  } else if (values.sort === "los") {
    sorted.sort((a, b) => (b.losDays ?? -1) - (a.losDays ?? -1));
  } else {
    sorted.sort((a, b) => RANK[b.risk] - RANK[a.risk] || b.sofa - a.sofa);
  }
  return sorted;
}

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
  const { values, set, reset, activeCount } = useFilterParams(OVERVIEW_FILTER_SPEC);
  // 检索词只存本地状态，永不入 URL（姓名/住院号不进分享链接）
  const [searchText, setSearchText] = useState("");
  const groups = useMemo(() => {
    const list = [...new Set(cards.map((c) => c.medicalGroup ?? "医疗组未知"))];
    // URL 里的医疗组当前数据中不存在时保留为选项，筛选结果为 0 可重置，不静默换组
    if (values.group !== "all" && !list.includes(values.group)) list.push(values.group);
    return list;
  }, [cards, values.group]);
  // 排序不是筛选：不计入筛选计数，重置筛选保留排序
  const filterActive = activeCount - (values.sort !== "risk" ? 1 : 0);
  const filtering = filterActive > 0;
  const resetFilters = () => {
    const sort = values.sort;
    reset();
    setSearchText("");
    if (sort !== "risk") set("sort", sort);
  };

  const visible = useMemo(
    () => filterOverviewCards(cards, { ...values, q: searchText }),
    [cards, values, searchText]);

  return (
    <div>
      <FilterBar shown={visible.length} total={cards.length} unit="床"
        activeCount={filterActive} onReset={resetFilters}>
        <FilterSelect label="风险" value={values.risk}
          onChange={(v) => set("risk", v)}
          options={[
            { value: "all", label: "全部" },
            ...(Object.keys(RISK_LABEL) as RiskLevel[])
              .map((level) => ({ value: level, label: RISK_LABEL[level] })),
          ]} />
        <FilterSelect label="医疗组" value={values.group}
          onChange={(v) => set("group", v)}
          options={[
            { value: "all", label: "全部" },
            ...groups.map((group) => ({ value: group, label: group })),
          ]} />
        <FilterSelect label="床位" value={values.bed}
          onChange={(v) => set("bed", v)}
          options={[
            { value: "all", label: "全部" },
            { value: "known", label: "有床位" },
            { value: "unknown", label: "床位未知" },
          ]} />
        <FilterSelect label="器官支持" value={values.support}
          onChange={(v) => set("support", v)}
          options={[
            { value: "all", label: "全部" },
            { value: "any", label: "任一支持" },
            { value: "vent", label: "有创通气" },
            { value: "vaso", label: "升压药" },
            { value: "crrt", label: "CRRT" },
          ]} />
        <span className="text-[12px] text-host-muted">ECMO/IABP 数据未接入</span>
        <FilterSelect label="预警" value={values.alert}
          onChange={(v) => set("alert", v)}
          options={[
            { value: "all", label: "全部" },
            { value: "pending", label: "有待处理预警" },
            { value: "none", label: "无待处理预警" },
          ]} />
        <input
          type="search" className="w-44" placeholder="姓名 / 住院号 / 床号"
          aria-label="检索患者"
          maxLength={100} value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
        <FilterSelect label="排序" value={values.sort}
          onChange={(v) => set("sort", v)}
          options={[
            { value: "risk", label: "按风险" },
            { value: "sofa", label: "按 SOFA" },
            { value: "bed", label: "按床号" },
            { value: "los", label: "按入科天数" },
          ]} />
        <button
          type="button"
          onClick={() => (onRefresh ? onRefresh() : router.refresh())}
          className="btn btn-quiet"
        >
          刷新
        </button>
        {totalPatients !== undefined && totalPatients > cards.length && (
          <span className="text-[12px] text-host-muted">
            在院共 {totalPatients} 人，列表已截断，筛选仅限已加载
          </span>
        )}
      </FilterBar>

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
          detail="当前筛选条件下没有患者，调整或重置筛选后再看。"
          action={(
            <button type="button" className="btn btn-ghost" onClick={resetFilters}>
              重置筛选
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
