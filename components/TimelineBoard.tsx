"use client";

/**
 * 时间轴回放增强：统一事件时间轴 + 回放控制与截面联动。
 * 演示用相对小时，真实用绝对时间（asOf）；事件保留原始时间与来源。
 * 全科回放保留在 /replay，本页为单患者统一时间轴。
 */
import Link from "next/link";
import EmptyState, { PatientEmptyState } from "./EmptyState";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import RiskBadge from "./RiskBadge";
import {
  PatientPicker, formatDateTime, hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  TIMELINE_CATEGORY_LABEL, buildTimelineEvents, filterTimelineEvents,
  type TimelineCategory,
} from "@/lib/timeline-events";
import { METRICS, type MetricCode, type RiskLevel } from "@/lib/types";
import { localDateTimeInputValue } from "@/lib/display-text";
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import type { FilterSpec } from "@/lib/filter-params";

const ALL_CATEGORIES = Object.keys(TIMELINE_CATEGORY_LABEL) as TimelineCategory[];

/**
 * 多条件筛选（事件类型多选 + 时间窗，URL 同步）：
 * - 事件类型沿用既有多选 chips，选中集以逗号串存 tlCat（空=全部）；
 *   非法类别丢弃，不猜。
 * - 时间窗为截面前近 6/24 小时（event.hour 与截面同轴，演示/真实
 *   一致），与既有起止范围叠加生效（取交集）；回放游标不受筛选影响。
 */
export const TIMELINE_FILTER_SPEC: FilterSpec = {
  tlCat: { defaultValue: "" },
  tlWin: { defaultValue: "all", allowed: ["all", "6", "24"] },
};

export function parseTimelineCategories(raw: string): TimelineCategory[] {
  return raw.split(",").filter(
    (c): c is TimelineCategory =>
      (ALL_CATEGORIES as string[]).includes(c));
}

export function serializeTimelineCategories(
  categories: TimelineCategory[],
): string {
  return ALL_CATEGORIES.filter((c) => categories.includes(c)).join(",");
}

/** 时间窗换算为 hour 下界；全部时间返回 null（不设下界） */
export function timelineWindowFromHour(
  windowValue: string, snapshotHour: number,
): number | null {
  if (windowValue === "all") return null;
  const hours = Number(windowValue);
  return Number.isFinite(hours) ? snapshotHour - hours : null;
}

export default function TimelineBoard({
  bundle, initialFromHour, initialToHour,
}: {
  bundle: SelectedBundle;
  initialFromHour: number | null;
  initialToHour: number | null;
}) {
  const { overview, detail, workspace, mode } = bundle;
  const router = useRouter();
  const demo = mode === "demo";
  const maxHour = detail?.snapshot.hour ?? 0;
  const [cursor, setCursor] = useState(maxHour);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const filters = useFilterParams(TIMELINE_FILTER_SPEC);
  const categories = parseTimelineCategories(filters.values.tlCat);
  const setCategories = (next: TimelineCategory[]) =>
    filters.set("tlCat", serializeTimelineCategories(next));
  const [showAllEvents, setShowAllEvents] = useState(false);
  const [fromHour, setFromHour] = useState<string>(
    initialFromHour === null ? "" : String(initialFromHour));
  const [toHour, setToHour] = useState<string>(
    initialToHour === null ? "" : String(initialToHour));
  // 真实模式深链范围：initialFrom/ToHour 已由页面按绝对时间换算，
  // 过滤统一走 hour 口径（与 series 同轴），控件回填绝对时间文本
  const [fromTime, setFromTime] = useState("");
  const [toTime, setToTime] = useState("");
  useEffect(() => {
    if (demo || !detail) return;
    const snapMs = new Date(detail.snapshot.time).getTime();
    if (!Number.isFinite(snapMs)) return;
    // datetime-local 须本地时间分量：toISOString 切片是 UTC，会差一个时区
    const toLocal = (h: number | null) => h === null ? ""
      : localDateTimeInputValue(
        new Date(snapMs - (detail.snapshot.hour - h) * 3600_000));
    setFromTime(toLocal(initialFromHour));
    setToTime(toLocal(initialToHour));
    // 仅深链初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => { setCursor(maxHour); setPlaying(false); }, [maxHour, detail?.patient.id]);

  useEffect(() => {
    if (!playing) return;
    timer.current = setInterval(() => {
      setCursor((h) => {
        if (h >= maxHour) {
          setPlaying(false);
          return h;
        }
        return Math.min(maxHour, h + 1);
      });
    }, 900 / speed);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [playing, speed, maxHour]);

  const events = useMemo(() => {
    if (!detail || !workspace) return [];
    const snapshotMs = new Date(detail.snapshot.time).getTime();
    return buildTimelineEvents({
      mode,
      admitTime: detail.stay.admitTime,
      bed: detail.stay.bed,
      diagnosis: detail.patient.diagnosis,
      snapshotHour: detail.snapshot.hour,
      snapshotTime: detail.snapshot.time,
      hourToTime: (hour) => Number.isFinite(snapshotMs)
        ? new Date(snapshotMs - (detail.snapshot.hour - hour) * 3600_000).toISOString()
        : null,
      series: detail.series,
      interventions: detail.interventions,
      medications: workspace.medications,
      exams: workspace.exams,
      alerts: detail.alerts,
      scoreHistory: detail.scoreHistory,
    });
  }, [detail, workspace, mode]);

  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const { patient, snapshot } = detail;
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);

  const rangeFrom = demo
    ? (fromHour.trim() === "" ? null : Number(fromHour))
    : null;
  const rangeTo = demo
    ? (toHour.trim() === "" ? null : Number(toHour))
    : null;
  // 时间窗下界与既有起止范围叠加（取交集）：hour 下界取较大者
  const windowFrom = timelineWindowFromHour(filters.values.tlWin, snapshot.hour);
  const hourFromCandidates = [
    rangeFrom !== null && Number.isFinite(rangeFrom) ? rangeFrom : null,
    windowFrom,
  ].filter((h): h is number => h !== null);
  const visible = filterTimelineEvents(events, {
    categories: categories.length ? categories : null,
    fromHour: hourFromCandidates.length ? Math.max(...hourFromCandidates) : null,
    toHour: rangeTo !== null && Number.isFinite(rangeTo) ? rangeTo : null,
    fromTime: !demo && fromTime ? new Date(fromTime) : null,
    toTime: !demo && toTime ? new Date(toTime) : null,
  });

  // 游标前无评分即缺失，禁止用未来评分冒充截面
  const scoreAtCursor = [...detail.scoreHistory]
    .filter((h) => h.hour <= cursor)
    .pop() ?? null;
  const vitalAt = (code: MetricCode): string => {
    const points = (detail.series[code] ?? []).filter((p) => p.hour <= cursor);
    const last = points[points.length - 1];
    if (!last || !Number.isFinite(last.value)) return "缺失";
    const ageH = cursor - last.hour;
    return `${last.value.toFixed(METRICS[code].decimals)} ${METRICS[code].unit}`
      + (ageH > 2 ? `（${Math.round(ageH)}h 前，已过期）` : `（${fmtHour(last.hour)}）`);
  };
  const eventsAtCursor = visible.filter((e) => e.hour <= cursor).length;

  const [rangeError, setRangeError] = useState<string | null>(null);
  function applyRange() {
    // 输入合理性：小时为 0..截面整数且起≤止；时间合法且起≤止
    if (demo) {
      const parse = (v: string) => v.trim() === "" ? null
        : /^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
      const from = parse(fromHour), to = parse(toHour);
      if ((from !== null && (!Number.isInteger(from) || from > maxHour))
        || (to !== null && (!Number.isInteger(to) || to > maxHour))
        || (from !== null && to !== null && from > to)) {
        setRangeError(`小时须为 0–${maxHour} 的整数且起始不大于结束`);
        return;
      }
    } else {
      const from = fromTime ? new Date(fromTime).getTime() : null;
      const to = toTime ? new Date(toTime).getTime() : null;
      if ((from !== null && !Number.isFinite(from))
        || (to !== null && !Number.isFinite(to))
        || (from !== null && to !== null && from > to)) {
        setRangeError("时间范围不合法：起始时间不得晚于结束时间");
        return;
      }
    }
    setRangeError(null);
    // 保留 patient/embed 与筛选参数（tlCat/tlWin），只改范围参数
    const params = new URLSearchParams(window.location.search);
    params.set("patient", patient.id);
    for (const key of ["fromHour", "toHour", "from", "to"]) params.delete(key);
    if (demo) {
      if (fromHour.trim()) params.set("fromHour", fromHour.trim());
      if (toHour.trim()) params.set("toHour", toHour.trim());
    } else {
      if (fromTime) params.set("from", new Date(fromTime).toISOString());
      if (toTime) params.set("to", new Date(toTime).toISOString());
    }
    router.push(`/timeline?${params.toString()}`);
  }

  const rangeActive = demo
    ? Boolean(fromHour.trim() || toHour.trim())
    : Boolean(fromTime || toTime);
  const resetFilters = () => {
    filters.reset();
    if (rangeActive) {
      setFromHour(""); setToHour(""); setFromTime(""); setToTime("");
      const params = new URLSearchParams(window.location.search);
      for (const key of ["fromHour", "toHour", "from", "to"]) params.delete(key);
      window.history.replaceState(null, "", `/timeline?${params.toString()}`);
    }
  };

  const toggleCategory = (category: TimelineCategory) =>
    setCategories(categories.includes(category)
      ? categories.filter((c) => c !== category)
      : [...categories, category]);

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[16px] font-semibold">时间轴回放{demo ? "（演示）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            截面 {formatDateTime(overview.asOf ?? overview.time)}
          </span>
          <Link prefetch={false} href="/replay" className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            全科时间回放 →
          </Link>
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/timeline"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
        <div className="flex flex-wrap items-end gap-2 pt-3 text-[13px]">
          {demo ? (
            <>
              <label className="text-host-muted">
                起始小时
                <input type="number" min={0} max={maxHour} step={1} value={fromHour}
                  onChange={(e) => setFromHour(e.target.value)}
                  className="ml-2 w-24 border border-[#b9cde8] bg-white px-2 py-1 tabular-nums"
                  aria-label="起始小时" />
              </label>
              <label className="text-host-muted">
                结束小时
                <input type="number" min={0} max={maxHour} step={1} value={toHour}
                  onChange={(e) => setToHour(e.target.value)}
                  className="ml-2 w-24 border border-[#b9cde8] bg-white px-2 py-1 tabular-nums"
                  aria-label="结束小时" />
              </label>
            </>
          ) : (
            <>
              <label className="text-host-muted">
                起始时间
                <input type="datetime-local" value={fromTime}
                  onChange={(e) => setFromTime(e.target.value)}
                  className="ml-2 border border-[#b9cde8] bg-white px-2 py-1"
                  aria-label="起始时间" />
              </label>
              <label className="text-host-muted">
                结束时间
                <input type="datetime-local" value={toTime}
                  onChange={(e) => setToTime(e.target.value)}
                  className="ml-2 border border-[#b9cde8] bg-white px-2 py-1"
                  aria-label="结束时间" />
              </label>
            </>
          )}
          <button type="button" className="btn btn-ghost" onClick={applyRange}>应用范围</button>
          {rangeError && (
            <span role="alert" className="text-risk-warn">{rangeError}</span>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => {
            setFromHour(""); setToHour(""); setFromTime(""); setToTime("");
            const params = new URLSearchParams(window.location.search);
            params.set("patient", patient.id);
            for (const key of ["fromHour", "toHour", "from", "to"]) {
              params.delete(key);
            }
            router.push(`/timeline?${params.toString()}`);
          }}>
            清除范围
          </button>
          <span className="text-host-muted">
            {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 pt-3">
          <button type="button" aria-pressed={categories.length === 0} className={`chip-btn ${categories.length === 0 ? "active" : ""}`}
            onClick={() => setCategories([])}>
            全部事件
          </button>
          {ALL_CATEGORIES.map((category) => {
            const count = events.filter((e) => e.category === category).length;
            return (
              <button key={category} type="button"
                aria-pressed={categories.includes(category)} className={`chip-btn ${categories.includes(category) ? "active" : ""}`}
                onClick={() => toggleCategory(category)}>
                {TIMELINE_CATEGORY_LABEL[category]} {count}
              </button>
            );
          })}
        </div>
        <div className="-mb-3 pt-3">
          <FilterBar shown={visible.length} total={events.length} unit="条"
            activeCount={filters.activeCount + (rangeActive ? 1 : 0)}
            onReset={resetFilters}>
            <FilterSelect label="时间窗" value={filters.values.tlWin}
              onChange={(v) => filters.set("tlWin", v)}
              options={[
                { value: "all", label: "全部时间" },
                { value: "6", label: "近 6 小时" },
                { value: "24", label: "近 24 小时" },
              ]} />
          </FilterBar>
        </div>
      </div>

      <section className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn" onClick={() => {
            if (cursor >= maxHour) setCursor(0);
            setPlaying((p) => !p);
          }}>
            {playing ? "暂停" : cursor >= maxHour ? "重新播放" : "播放"}
          </button>
          <button type="button" className="btn btn-ghost"
            onClick={() => { setPlaying(false); setCursor(0); }}>
            回到起点
          </button>
          <button type="button" className="btn btn-ghost"
            onClick={() => { setPlaying(false); setCursor((h) => Math.max(0, h - 1)); }}>
            上一小时
          </button>
          <button type="button" className="btn btn-ghost"
            onClick={() => { setPlaying(false); setCursor((h) => Math.min(maxHour, h + 1)); }}>
            下一小时
          </button>
          <label className="text-[13px] text-host-muted">
            倍速
            <select className="ml-2" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={2}>2×</option>
              <option value={4}>4×</option>
            </select>
          </label>
          <span className="text-[15px] font-semibold tabular-nums">
            游标 {fmtHour(cursor)}
          </span>
          <span className="text-[13px] text-host-muted">
            游标前事件 {eventsAtCursor} 条
          </span>
        </div>
        <input type="range" min={0} max={maxHour} step={1} value={cursor}
          className="mt-3 w-full" aria-label="回放游标"
          onChange={(e) => { setPlaying(false); setCursor(Number(e.target.value)); }} />
        <dl className="mt-3 grid grid-cols-3 gap-2 text-center md:grid-cols-6">
          {[
            {
              label: "SOFA",
              value: scoreAtCursor
                ? `${scoreAtCursor.sofaComplete ? "" : "≥"}${scoreAtCursor.sofa}` : "缺失",
              danger: (scoreAtCursor?.sofa ?? 0) >= 6,
            },
            {
              label: "qSOFA",
              value: scoreAtCursor ? String(scoreAtCursor.qsofa) : "缺失",
              danger: (scoreAtCursor?.qsofa ?? 0) >= 2,
            },
            { label: "MAP", value: vitalAt("map"), danger: false },
            { label: "心率", value: vitalAt("hr"), danger: false },
            { label: "SpO₂", value: vitalAt("spo2"), danger: false },
            { label: "乳酸", value: vitalAt("lactate"), danger: false },
          ].map((cell) => (
            <div key={cell.label} className="border border-[#d3e0f0] bg-[#f7fafd] px-2 py-2">
              <dt className="text-[12px] text-host-muted">{cell.label}</dt>
              <dd className={`text-[15px] font-semibold tabular-nums [overflow-wrap:anywhere] ${cell.danger ? "text-risk-high" : ""}`}>
                {cell.value}
              </dd>
            </div>
          ))}
        </dl>
        {scoreAtCursor && (
          <p className="pt-2 text-[13px] text-host-muted">
            游标风险等级 <RiskBadge level={scoreAtCursor.risk as RiskLevel} />
            {scoreAtCursor.sofaComplete ? "" : " · SOFA 不完整，总分为下限"}
          </p>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">
          事件时间轴
          <span className="ml-auto text-[13px] font-normal text-host-muted">
            共 {visible.length} 条 · 框内滚动看全
          </span>
        </h2>
        {visible.length === 0 ? (
          <EmptyState inline kind="empty" title="该范围/筛选下暂无事件"
            detail="调整时间范围或事件分类后再看；未接入的数据源事件不会出现在此" />
        ) : (
          <div className="scroll-box max-h-[560px]" tabIndex={0} role="region"
            aria-label={`事件时间轴，共 ${visible.length} 条，可滚动`}>
          <ol className="relative ml-4 border-l-2 border-[#c9dbfa] py-2">
            {(showAllEvents ? visible : visible.slice(0, 200)).map((event) => {
              const reached = event.hour <= cursor;
              return (
                <li key={event.id}
                  className={`relative px-4 py-2 text-[13px] ${reached ? "" : "opacity-45"}`}>
                  <span className={`absolute -left-[7px] top-3 h-3 w-3 rounded-full border-2 border-white ${
                    event.severity === "high" ? "bg-risk-high"
                      : event.severity === "warn" ? "bg-risk-warn" : "bg-host-blue"
                  }`} />
                  <button type="button" className="text-left"
                    onClick={() => { setPlaying(false); setCursor(Math.max(0, Math.min(maxHour, event.hour))); }}
                    title="将回放游标移到该事件">
                    <span className="tabular-nums text-host-muted">
                      {demo ? `第${Math.round(event.hour)}h` : fmtHour(event.hour)}
                      {event.time ? ` · ${formatDateTime(event.time)}` : " · 时间未知"}
                    </span>
                    <span className="ml-2 border border-[#d7e5f7] bg-[#f4f8ff] px-1.5 py-px text-[12px] font-semibold text-host-blue">
                      {TIMELINE_CATEGORY_LABEL[event.category]}
                    </span>
                    <span className="ml-2 font-semibold">{event.title}</span>
                  </button>
                  <div className="pt-0.5 leading-6">{event.detail}</div>
                </li>
              );
            })}
          </ol>
          </div>
        )}
        {visible.length > 200 && !showAllEvents && (
          <p className="px-4 py-2 text-[13px] text-host-muted">
            仅显示前 200 条事件，共 {visible.length} 条。
            <button type="button" className="ml-2 font-semibold text-host-blue hover:underline"
              onClick={() => setShowAllEvents(true)}>显示全部</button>
          </p>
        )}
      </section>
    </div>
  );
}
