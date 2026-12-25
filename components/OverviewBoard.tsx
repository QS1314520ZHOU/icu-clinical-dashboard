"use client";

/**
 * 总览患者卡片：骨架适配自 patient_card（床号/姓名/入科天数、
 * 头像+性别+年龄、详情列表、底部标签行、空床形态）。
 * 生命体征只突出异常项，正常值退为一行灰字；先看到风险与原因。
 * 头像资源来源见 docs/REUSE_AUDIT.md（patient_card assets，本地缩放副本）。
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import RiskBadge, { RISK_BAR } from "./RiskBadge";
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

function avatarSrc(age: number | null, sex: string): string | null {
  // 性别未知不默认男/女头像，避免误导
  if (sex !== "男" && sex !== "女") return null;
  const suffix = sex === "男" ? "man" : "woman";
  const group = age === null ? "adult" : age <= 24 ? "young" : age < 60 ? "adult" : "elderly";
  return `/avatars/${group}-${suffix}.png`;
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
  low: "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable",
  medium: "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]",
  high: "border-[#f3c2c2] bg-[#fdecec] text-risk-high",
  unknown: "border-[#d7d5d2] bg-[#f0efed] text-host-muted",
};

function formatAdmit(iso: string | null): string {
  if (!iso) return "入科时间未知（数据异常）";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "入科时间未知（数据异常）";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function OverviewBoard({
  cards, emptyBeds = 0,
}: { cards: OverviewCard[]; emptyBeds?: number }) {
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
          医疗组
          <select className="ml-2" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
            <option value="all">全部</option>
            {groups.map((group) => (
              <option key={group} value={group}>{group}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => router.refresh()}
          className="border border-[#b9cde8] bg-white px-3 py-1 text-[13px] font-semibold text-host-blue">
          刷新
        </button>
        <label className="text-[13px] text-host-muted">
          检索
          <input
            type="search" className="ml-2 w-44" placeholder="姓名 / 住院号 / 床号"
            value={query} onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="text-[13px] text-host-muted">
          排序
          <select className="ml-2" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="risk">按风险</option>
            <option value="sofa">按 SOFA</option>
            <option value="bed">按床号</option>
            <option value="los">按入科天数</option>
          </select>
        </label>
        <span className="text-[13px] text-host-muted">显示 {visible.length} / {cards.length} 床</span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {visible.map((card) => (
          <article
            key={card.patientId}
            className="panel flex flex-col border-l-4"
            style={{ borderLeftColor: RISK_BAR[card.risk] }}
          >
            <div className="flex items-center gap-2 border-b border-[#e3ecf8] bg-[#f7fafd] px-3 py-2">
              <span className="text-[16px] font-bold tabular-nums">{card.bed ?? "床位未知"}</span>
              <span className="min-w-0 flex-1 truncate text-center text-[15px] font-bold">{card.name ?? "姓名未知"}</span>
              <span className="whitespace-nowrap text-[12px] text-host-muted tabular-nums">
                {card.losDays === null ? "入科天数未知" : `入科${card.losDays}天`}
              </span>
              <span title="床位状态" className="whitespace-nowrap border border-[#b9dcf6] bg-[#e5f2fc] px-1.5 text-[12px] font-semibold leading-5 text-[#1558b0]">
                占用
              </span>
              <span title="患者状态"><RiskBadge level={card.risk} /></span>
            </div>

            <div className="flex flex-1 gap-3 px-3 pt-3">
              <div className="flex w-[52px] shrink-0 flex-col items-center gap-1.5">
                {avatarSrc(card.age, card.sex) ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={avatarSrc(card.age, card.sex)!} alt="患者头像"
                    width={52} height={52} className="block h-[52px] w-[52px] object-cover"
                  />
                ) : (
                  <div className="flex h-[52px] w-[52px] items-center justify-center bg-[#f0efed] text-[12px] text-host-muted">
                    未知
                  </div>
                )}
                <span className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[12px] font-bold ${
                  card.sex === "男" ? "bg-[#e5f2fc] text-host-blue"
                    : card.sex === "女" ? "bg-[#fce8ed] text-[#c2435f]"
                      : "bg-[#f0efed] text-host-muted"
                }`}>
                  {card.sex || "未知"}
                </span>
                <span className="text-[13px] font-semibold tabular-nums">{card.age === null ? "未知" : `${card.age}岁`}</span>
              </div>

              <div className="min-w-0 flex-1 text-[13px] leading-6">
                <div className="line-clamp-2" title={card.diagnosis ?? "诊断未知"}>
                  <span className="font-semibold text-host-muted">诊断：</span>{card.diagnosis || "未知"}
                </div>
                <div className="tabular-nums">
                  <span className="font-semibold text-host-muted">入科：</span>{formatAdmit(card.admitTime)}
                  {card.mrn && (
                    <span className="ml-2">
                      <span className="font-semibold text-host-muted">诊疗号：</span>{card.mrn}
                    </span>
                  )}
                </div>
                <div className="tabular-nums">
                  <span className="font-semibold text-host-muted">住院号：</span>
                  {card.admissionNo ?? card.mrn ?? "未知"}
                  <span className="ml-2 font-semibold text-host-muted">医疗组：</span>
                  {card.medicalGroup ?? "未知"}
                </div>
                <div>
                  <span className="font-semibold text-host-muted">责任医生：</span>
                  {card.bedDoctor ?? "未知"}
                  {card.pendingAlertCount > 0 && (
                    <Link
                      href={`/alerts?patientId=${encodeURIComponent(card.patientId)}`}
                      className="ml-2 font-semibold text-risk-high hover:underline"
                    >
                      待处理预警 {card.pendingAlertCount}
                    </Link>
                  )}
                </div>
                <div className="tabular-nums">
                  <span className="font-semibold text-host-muted">SOFA</span>{" "}
                  <strong className={`text-[16px] ${card.sofa >= 10 ? "text-risk-high" : card.sofa >= 6 ? "text-risk-warn" : ""}`}>
                    {card.sofaComplete ? card.sofa : `≥${card.sofa}`}
                  </strong>
                  <span className="mx-1.5 text-host-muted">·</span>
                  <span className="font-semibold text-host-muted">qSOFA</span>{" "}
                  <strong className={`text-[16px] ${card.qsofa >= 2 ? "text-risk-warn" : ""}`}>{card.qsofa}</strong>
                  {card.riskUncertain && <span className="ml-1.5 text-[12px] text-risk-warn">数据不完整</span>}
                </div>
              </div>
            </div>

            <div className="mx-3 mt-2 flex flex-wrap gap-x-2.5 gap-y-0.5 border-t border-[#eef3fa] pt-2 text-[12.5px] tabular-nums">
              {VITAL_CODES.map((code) => {
                const value = card.vitals[code];
                const severity = vitalSeverity(code, value);
                return (
                  <span
                    key={code}
                    className={
                      severity === "critical" ? "font-bold text-risk-high"
                        : severity === "abnormal" ? "font-semibold text-risk-warn"
                          : "text-host-muted"
                    }
                  >
                    {METRICS[code].label}{" "}
                    {value === null || value === undefined
                      ? "缺失"
                      : value.toFixed(METRICS[code].decimals)}
                  </span>
                );
              })}
            </div>

            {card.alertReason && (
              <Link
                href={`/alerts?patientId=${encodeURIComponent(card.patientId)}${card.alertId ? `&alertId=${encodeURIComponent(card.alertId)}` : ""}`}
                className="block hover:underline"
              >
              <div
                className={`mx-3 mt-1.5 truncate border-l-2 pl-2 text-[12.5px] leading-5 ${
                  card.alertLevel === "high"
                    ? "border-risk-high text-risk-high"
                    : "border-risk-warn text-[#92580a]"
                }`}
                title={card.alertReason}
              >
                {card.alertReason}
              </div>
              </Link>
            )}

            <div className="mt-auto flex flex-wrap items-center gap-1.5 px-3 py-2.5">
              {card.tags.map((tag) => (
                <span
                  key={tag.label} title={tag.tooltip}
                  className={`inline-flex h-6 items-center border px-1.5 text-[12px] font-semibold ${TAG_STYLE[tag.level]}`}
                >
                  {tag.label}
                </span>
              ))}
              <Link
                href={`/patients/${encodeURIComponent(card.patientId)}`}
                className="ml-auto text-[13px] font-semibold text-host-blue hover:underline"
              >
                详情 →
              </Link>
            </div>
          </article>
        ))}

        {!filtering && Array.from({ length: emptyBeds }, (_, i) => (
          <article key={`empty-${i}`} className="panel flex min-h-[180px] flex-col bg-[#f4f6f9]">
            <div className="flex items-center justify-between border-b border-[#e3ecf8] px-3 py-2 text-[16px] font-bold text-host-muted">
              <span>空床</span>
              <span className="border border-[#d7d5d2] bg-[#f0efed] px-1.5 text-[12px] font-semibold leading-5">
                床位状态：空闲
              </span>
            </div>
            <div className="flex flex-1 items-center justify-center text-[22px] font-bold text-[#b6c2d4]">
              空床
            </div>
          </article>
        ))}
      </div>
      {visible.length === 0 && (
        <div className="panel px-4 py-10 text-center text-host-muted">当前筛选/检索条件下暂无患者；若未筛选仍为空，请核查数据源是否已接入在科患者</div>
      )}
    </div>
  );
}
