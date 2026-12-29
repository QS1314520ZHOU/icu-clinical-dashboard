"use client";

/** 平台共用临床面板：检验表 / 器官卡 / 用药 / 出入量 / 检查 / 时间轴等。 */
import Link from "next/link";
import { useState } from "react";
import RiskBadge from "./RiskBadge";
import EmptyState from "./EmptyState";
import {
  isAbnormal, labLatest, SEPSIS_STATUS_LABEL,
  type ExamResult, type FluidBucket, type LabItem, type Medication,
  type PatientWorkspace, type SepsisStatus,
} from "@/lib/workspace-data";
import { RISK_LABEL, type Intervention, type RiskLevel } from "@/lib/types";
import type { SubScore } from "@/lib/sofa";
import { displaySource } from "@/lib/display-text";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { preservableFilterKeys, preservedHref } from "@/lib/filter-params";

export { displaySource };

export interface TimeCtx {
  mode: "demo" | "real";
  snapshotHour: number;
  snapshotTime: string;
}

export function hourFormatter(ctx: TimeCtx): (hour: number) => string {
  return (hour: number) => {
    if (ctx.mode === "demo") return `第${Math.round(hour)}h`;
    const time = new Date(
      new Date(ctx.snapshotTime).getTime() - (ctx.snapshotHour - hour) * 3600_000,
    );
    if (Number.isNaN(time.getTime())) return "时间未知";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${time.getMonth() + 1}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
  };
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "未知";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "未知";
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function UnavailableNote({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[12.5px] leading-5 text-[#92580a]">
      {items.map((item) => <div key={item}>{item}</div>)}
    </div>
  );
}

export interface PatientOption {
  id: string; bed: string | null; name: string | null; risk: RiskLevel;
}

function PatientPickerInner({
  basePath, patients, selectedId,
}: { basePath: string; patients: PatientOption[]; selectedId: string }) {
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const [query, setQuery] = useState("");
  const visible = patients.filter((p) => !query.trim()
    || `${p.bed ?? ""} ${p.name ?? ""}`.includes(query.trim())
    || p.id === selectedId);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-[13px] text-host-muted">患者</span>
      {patients.length > 8 && (
        <input type="search" maxLength={100} value={query} aria-label="检索患者"
          placeholder="检索床位/姓名"
          className="border border-[#b9cde8] px-2 py-1 text-[12.5px]"
          onChange={(e) => setQuery(e.target.value)} />
      )}
      {visible.map((p) => (
        <Link prefetch={false}
          key={p.id}
          aria-current={p.id === selectedId ? "page" : undefined}
          href={preservedHref(basePath, search, {
            preserve: preservableFilterKeys(search),
            overrides: { patient: p.id, stay: null, alertId: null },
          })}
          className={`border px-2 py-1 text-[12.5px] tabular-nums ${
            p.id === selectedId
              ? "border-host-blue bg-host-blue font-semibold text-white"
              : "border-[#b9cde8] bg-white text-host-text hover:border-host-blue hover:text-host-blue"
          }`}
        >
          <span aria-hidden="true" className={`mr-1 inline-block h-2 w-2 rounded-full ${
            p.risk === "high" ? "bg-risk-high" : p.risk === "warn" ? "bg-risk-warn"
              : p.risk === "watch" ? "bg-risk-watch" : "bg-risk-stable"}`} />
          <span className="sr-only">风险{RISK_LABEL[p.risk]} </span>
          {p.bed ?? "床位未知"} {p.name ?? "姓名未知"}
        </Link>
      ))}
    </div>
  );
}

export function PatientPicker(props: {
  basePath: string; patients: PatientOption[]; selectedId: string;
}) {
  return (
    <Suspense fallback={null}>
      <PatientPickerInner {...props} />
    </Suspense>
  );
}

const SEPSIS_STYLE: Record<SepsisStatus, string> = {
  triggered: "border-[#f3c2c2] bg-[#fdecec] text-risk-high",
  review: "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]",
  pending: "border-[#ece0b0] bg-[#fbf6e0] text-risk-watch",
  insufficient: "border-[#d7d5d2] bg-[#f0efed] text-host-muted",
  "not-triggered": "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable",
};

export function SepsisStatusBadge({ status }: { status: SepsisStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded border px-1.5 text-[12px] font-semibold leading-5 ${SEPSIS_STYLE[status]}`}>
      {SEPSIS_STATUS_LABEL[status]}
    </span>
  );
}

export function LabTable({
  items, ctx, selectedCode, onSelect, scrollClassName,
}: {
  items: LabItem[]; ctx: TimeCtx;
  selectedCode?: string; onSelect?: (code: string) => void;
  /** 长表限高内滚（如 max-h-[440px]），条目不删、表头粘性 */
  scrollClassName?: string;
}) {
  const fmtHour = hourFormatter(ctx);
  if (!items.length) {
    return (
      <EmptyState inline kind="missing" title="该分类暂无检验数据"
        detail="接口未接入或尚未回报，不按正常处理" />
    );
  }
  return (
    <div className={`overflow-x-auto ${scrollClassName ? `scroll-box ${scrollClassName}` : ""}`}
      tabIndex={0} role="region"
      aria-label={scrollClassName ? `检验表，共 ${items.length} 项，可滚动` : "数据表，可横向滚动"}>
      <table className="data-table">
        <thead>
          <tr>
            <th>指标</th><th>最新值</th><th>参考范围</th>
            <th>异常</th><th>检测时间</th><th>来源</th><th>关联</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const latest = labLatest(item);
            const abnormal = latest ? isAbnormal(latest.value, item.ref) : false;
            const prev = item.points.length > 1 ? item.points[item.points.length - 2] : null;
            const trend = latest && prev
              ? latest.value > prev.value ? "↑" : latest.value < prev.value ? "↓" : "→"
              : "";
            return (
              <tr
                key={item.code}
                onClick={onSelect ? () => onSelect(item.code) : undefined}
                className={`${onSelect ? "cursor-pointer hover:bg-[#e8f1fd]" : ""} ${
                  selectedCode === item.code ? "bg-[#e8f1fd]" : ""
                }`}
              >
                <td className="font-semibold">
                  {onSelect ? (
                    <button
                      type="button"
                      aria-pressed={selectedCode === item.code}
                      className="font-semibold hover:text-host-blue hover:underline"
                      onClick={(e) => { e.stopPropagation(); onSelect(item.code); }}
                    >
                      {item.label}
                    </button>
                  ) : item.label}
                </td>
                <td className={`tabular-nums ${abnormal ? "font-semibold text-risk-warn" : ""}`}>
                  {latest ? `${latest.value.toFixed(item.decimals)} ${item.unit} ${trend}` : "缺失"}
                </td>
                <td className="tabular-nums text-host-muted">
                  {item.ref ? `${item.ref[0]}–${item.ref[1]} ${item.unit}` : "参考范围未知"}
                </td>
                <td>
                  {!latest
                    ? <span className="text-host-muted">缺失</span>
                    : abnormal
                      ? <span className="font-semibold text-risk-warn">
                          {item.ref && latest.value > item.ref[1] ? "偏高" : "偏低"}
                        </span>
                      : !item.ref
                        ? <span className="text-host-muted">参考未知，不判定</span>
                        : <span className="text-risk-stable">正常</span>}
                </td>
                <td className="tabular-nums">{latest ? fmtHour(latest.hour) : "未知"}</td>
                <td className="text-host-muted">{displaySource(item.source)}</td>
                <td className="text-host-muted">{item.link ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ExamList({ exams, ctx }: { exams: ExamResult[]; ctx: TimeCtx }) {
  const fmtHour = hourFormatter(ctx);
  if (!exams.length) {
    return ctx.mode === "real" ? (
      <EmptyState inline kind="unavailable" title="暂无检查/培养记录"
        detail="接口未接入或尚未回报，不按无异常处理" />
    ) : (
      <EmptyState inline kind="empty" title="暂无检查/培养记录"
        detail="演示数据中该患者无此类记录" />
    );
  }
  return (
    <div className="divide-y divide-[#e3ecf8]">
      {exams.map((exam) => (
        <div key={exam.id} className="px-4 py-2.5 text-[13px]">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-semibold">{exam.title}</span>
            <span className={`border px-1.5 text-[12px] font-semibold ${
              exam.status === "待回报"
                ? "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]"
                : exam.status === "初步回报"
                  ? "border-[#ece0b0] bg-[#fbf6e0] text-risk-watch"
                  : exam.status === "已回报"
                    ? "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable"
                    : "border-[#d3e0f0] bg-[#f7fafd] text-host-muted"
            }`}>{exam.status}</span>
            <span className="ml-auto tabular-nums text-host-muted">
              {exam.hour === null ? "时间未知" : fmtHour(exam.hour)} · {displaySource(exam.source)}
            </span>
          </div>
          <div className="pt-1 leading-6">{exam.result}</div>
          <div className="text-host-muted">结论：{exam.conclusion}</div>
        </div>
      ))}
    </div>
  );
}

export function MedTable({
  medications, ctx, latestHour,
}: { medications: Medication[]; ctx: TimeCtx; latestHour: number }) {
  const fmtHour = hourFormatter(ctx);
  if (!medications.length) {
    return (
      <EmptyState inline kind="missing" title="暂无用药记录"
        detail="接口未接入或尚未记录，不按未用药处理" />
    );
  }
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
      <table className="data-table">
        <thead>
          <tr><th>药品</th><th>类别</th><th>剂量</th><th>途径/频次</th><th>起止</th><th>状态</th><th>目的/说明</th><th>来源</th></tr>
        </thead>
        <tbody>
          {medications.map((med) => {
            const active = med.endHour === null || med.endHour >= latestHour;
            return (
              <tr key={med.id}>
                <td className="font-semibold">{med.name}</td>
                <td>{med.category}</td>
                <td className="tabular-nums">{med.dose}</td>
                <td>{med.route} · {med.frequency}</td>
                <td className="whitespace-nowrap tabular-nums">
                  {fmtHour(med.startHour)}
                  {med.endHour !== null ? ` – ${fmtHour(med.endHour)}` : " 起"}
                </td>
                <td>
                  <span className={active ? "font-semibold text-host-blue" : "text-host-muted"}>
                    {active ? "使用中" : "已停用"}
                  </span>
                </td>
                <td>{med.purpose}</td>
                <td className="text-host-muted">{displaySource(med.source)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function FluidPanel({
  workspace, ctx,
}: { workspace: PatientWorkspace; ctx: TimeCtx }) {
  const fmtHour = hourFormatter(ctx);
  const totals = workspace.fluidTotals;
  const maxAbs = Math.max(
    1, ...workspace.fluids.map((f) => Math.abs(f.balance ?? f.urine ?? 0)),
  );
  const stat = (label: string, value: number | null) => (
    <div className="border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2">
      <div className="text-[12px] text-host-muted">{label}</div>
      <div className="text-[16px] font-semibold tabular-nums">
        {value === null ? "未接入" : `${value > 0 && label.includes("平衡") ? "+" : ""}${Math.round(value)} mL`}
      </div>
    </div>
  );
  return (
    <div>
      <div className="grid grid-cols-2 gap-2 px-4 pt-3 md:grid-cols-4">
        {stat("24h 入量", totals.intake24)}
        {stat("24h 出量", totals.output24)}
        {stat("24h 平衡", totals.balance24)}
        {stat(`24h 尿量（覆盖 ${totals.coverageHours}h）`, totals.urine24)}
      </div>
      <div className="overflow-x-auto px-4 py-3" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
        <table className="data-table">
          <thead>
            <tr><th>时段（4h）</th><th>入量</th><th>尿量</th><th>其他出量</th><th>出量合计</th><th>平衡</th><th>累计平衡</th><th className="w-[110px] lg:w-[180px]">平衡图</th></tr>
          </thead>
          <tbody>
            {workspace.fluids.map((bucket: FluidBucket) => (
              <tr key={bucket.hour}>
                <td className="tabular-nums">{fmtHour(bucket.hour)}</td>
                <td className="tabular-nums">{bucket.intake ?? "未接入"}</td>
                <td className="tabular-nums">{bucket.urine ?? "缺失"}</td>
                <td className="tabular-nums">{bucket.otherOutput ?? "未接入"}</td>
                <td className="tabular-nums">{bucket.output ?? "未接入"}</td>
                <td className={`tabular-nums font-semibold ${
                  bucket.balance !== null && bucket.balance > 500 ? "text-risk-warn" : ""
                }`}>
                  {bucket.balance === null ? "未接入" : `${bucket.balance > 0 ? "+" : ""}${bucket.balance}`}
                </td>
                <td className="tabular-nums">{bucket.cumulative ?? "未接入"}</td>
                <td>
                  {bucket.balance !== null && (
                    <div className="relative h-3 bg-[#eef3fa]">
                      <div
                        className={`absolute top-0 h-3 ${bucket.balance >= 0 ? "bg-host-blue" : "bg-risk-stable"}`}
                        style={{
                          left: bucket.balance >= 0 ? "50%" : `${50 - (Math.abs(bucket.balance) / maxAbs) * 50}%`,
                          width: `${(Math.abs(bucket.balance) / maxAbs) * 50}%`,
                        }}
                      />
                      <div className="absolute left-1/2 top-0 h-3 w-px bg-[#b9cde8]" />
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const ORGAN_SOURCE: Record<SubScore["organ"], string> = {
  respiratory: "PaO₂/FiO₂ + 呼吸支持",
  coagulation: "血小板",
  liver: "总胆红素",
  cardiovascular: "MAP + 血管活性药剂量",
  cns: "GCS",
  renal: "肌酐与 24h 尿量取较高分",
};

export function OrganCards({ subScores }: { subScores: SubScore[] }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {subScores.map((sub) => (
        <div
          key={sub.organ}
          className={`border px-3 py-2.5 ${
            sub.score === null
              ? "border-[#d7d5d2] bg-[#f7f6f5]"
              : sub.score >= 3
                ? "border-[#f3c2c2] bg-[#fdf3f3]"
                : sub.score >= 1
                  ? "border-[#f0dcbb] bg-[#fdfaf3]"
                  : "border-[#d3e0f0] bg-white"
          }`}
        >
          <div className="flex items-baseline justify-between">
            <span className="text-[14px] font-semibold">{sub.label}系统</span>
            <span className={`text-[22px] font-semibold tabular-nums ${
              sub.score === null ? "text-host-muted"
                : sub.score >= 3 ? "text-risk-high"
                  : sub.score >= 1 ? "text-risk-warn" : "text-risk-stable"
            }`}>
              {sub.score === null ? "缺失" : `${sub.partial ? "≥" : ""}${sub.score}`}
              <span className="text-[12px] font-normal text-host-muted"> / 4</span>
            </span>
          </div>
          <div className="pt-1 text-[12.5px] leading-5">{sub.basis}</div>
          <div className="text-[12px] leading-5 text-host-muted">
            构成：{ORGAN_SOURCE[sub.organ]} · 阈值：{sub.threshold}
          </div>
          {(sub.missing || sub.partial) && (
            <div className="text-[12px] font-semibold text-risk-warn">
              {sub.missing ? "数据缺失，未计分（不算正常）" : "数据不完整，得分为下限"}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function InterventionTimeline({
  interventions, ctx, types,
}: { interventions: Intervention[]; ctx: TimeCtx; types?: Intervention["type"][] }) {
  const fmtHour = hourFormatter(ctx);
  const list = [...interventions]
    .filter((i) => !types || types.includes(i.type))
    .sort((a, b) => a.startHour - b.startHour);
  if (!list.length) {
    return (
      <EmptyState inline kind="empty" title="该时段暂无记录事件"
        detail="未接入的数据源事件不会出现在此" />
    );
  }
  return (
    <ol className="relative ml-4 border-l-2 border-[#c9dbfa] py-1">
      {list.map((item) => (
        <li key={item.id} className="relative px-4 py-1.5 text-[13px]">
          <span className="absolute -left-[7px] top-2.5 h-3 w-3 rounded-full border-2 border-white bg-host-blue" />
          <span className="tabular-nums text-host-muted">
            {fmtHour(item.startHour)}
            {item.endHour !== null && item.endHour !== item.startHour
              ? ` – ${fmtHour(item.endHour)}` : item.endHour === null ? " 起" : ""}
          </span>
          <span className="ml-3 font-semibold">{item.label}</span>
          <span className="ml-2 text-host-muted">
            {item.dose !== null ? `${item.dose} ${item.doseUnit ?? ""}；` : ""}{item.note}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function RiskCell({ level }: { level: RiskLevel }) {
  return <RiskBadge level={level} />;
}
