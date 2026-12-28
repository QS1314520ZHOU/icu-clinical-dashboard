"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import RiskBadge, { RISK_BAR } from "./RiskBadge";
import { useHostAuthorization } from "./HostBridge";
import { HOST_GRANT_HEADER } from "@/lib/host-bridge";
import {
  authFingerprint, canLoadHostData, hostDataDeniedReason,
} from "@/lib/host-data";
import type { RiskLevel } from "@/lib/types";
import EmptyState from "./EmptyState";
import { humanizeErrorText } from "@/lib/empty-state";

interface ReplayItem {
  patientId: string; bed: string; name: string; risk: RiskLevel;
  sofa: number; sofaComplete: boolean; qsofa: number;
  hr: number | null; map: number | null; spo2: number | null; lactate: number | null;
  sepsisTriggered: boolean;
}
interface ReplayAlert { id: string; bed: string; patientName: string; hour: number; title: string; level: RiskLevel }
interface ReplayData {
  hour: number; maxHour: number; highRisk: number; pendingAlerts: number;
  items: ReplayItem[]; alerts: ReplayAlert[];
}

export default function ReplayBoard() {
  const { context, grantToken } = useHostAuthorization();
  const authorized = canLoadHostData(context, "page:read");
  const fingerprint = authFingerprint(context, grantToken);
  const [hour, setHour] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [data, setData] = useState<ReplayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [asOf, setAsOf] = useState("");
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async (h: number, asOfValue?: string) => {
    if (!authorized) return; // 未授权不请求患者数据
    const seq = ++requestSeq.current;
    abortRef.current?.abort(); // 播放/拖动时取消上一截面请求，防堆积
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const query = asOfValue
        ? `asOf=${encodeURIComponent(new Date(asOfValue).toISOString())}`
        : `hour=${h}`;
      const res = await fetch(`/api/replay?${query}`, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        headers: grantToken ? { [HOST_GRANT_HEADER]: grantToken } : undefined,
      });
      const body = await res.json().catch(() => null);
      if (seq !== requestSeq.current) return; // 旧响应不覆盖新截面
      if (res.ok) { setData(body); setError(null); }
      else {
        setError(humanizeErrorText(body?.error, "回放数据暂不可用"));
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (seq === requestSeq.current) setError("回放请求失败");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [grantToken, authorized]);

  // 授权过期/撤销/上下文变化：立即清空回放数据，旧请求作废不回写
  useEffect(() => {
    requestSeq.current += 1;
    setData(null);
    setError(null);
    setPlaying(false);
  }, [fingerprint]);

  useEffect(() => { void load(hour, asOf || undefined); }, [hour, asOf, load, fingerprint]);

  useEffect(() => {
    if (!playing) return;
    timer.current = setInterval(() => {
      setHour((h) => {
        if (h >= (data?.maxHour ?? 47)) {
          setPlaying(false);
          return h;
        }
        return h + 1;
      });
    }, 900 / speed);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [playing, speed]);

  const maxHour = data?.maxHour ?? 47;

  if (!authorized) {
    return (
      <EmptyState
        kind="unavailable"
        title="等待宿主授权"
        detail={humanizeErrorText(
          hostDataDeniedReason(context, "page:read"),
          "未授权不加载患者数据，请在宿主重新进入。")}
      />
    );
  }

  if (error && !data) {
    return (
      <div>
        <EmptyState
          kind="error"
          title="回放数据加载失败"
          detail={`${error}，暂无截面数据可显示，不按正常处理。`}
          onRetry={() => void load(hour, asOf || undefined)}
        />
        <div className="panel mt-3 px-4 py-3 text-center">
          <label className="text-[13px] text-host-muted">
            换一个绝对截面
            <input type="datetime-local" className="ml-2" value={asOf}
              onChange={(e) => setAsOf(e.target.value)} />
          </label>
        </div>
      </div>
    );
  }
  return (
    <div>
      <section className="panel mb-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn"
            onClick={() => {
              if (hour >= maxHour) setHour(0);
              setPlaying((p) => !p);
            }}
          >
            {playing ? "暂停" : hour >= maxHour ? "重新播放" : "播放"}
          </button>
          <button className="btn btn-ghost" onClick={() => { setPlaying(false); setHour(0); }}>
            回到起点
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
            {asOf ? `截面 ${asOf.replace("T", " ")}` : `入科后第 ${hour} 小时（演示）`}
            {loading ? " · 加载中…" : ""}
          </span>
          <label className="text-[13px] text-host-muted">
            绝对截面
            <input type="datetime-local" className="ml-2" value={asOf}
              onChange={(e) => { setPlaying(false); setAsOf(e.target.value); }} />
          </label>
          {asOf && (
            <button type="button" className="btn btn-ghost" onClick={() => setAsOf("")}>
              回到演示
            </button>
          )}
          {data && (
            <span className="text-[13px] text-host-muted">
              高风险 <strong className={data.highRisk ? "text-risk-high" : ""}>{data.highRisk}</strong> 人 ·
              已触发预警 {data.alerts.length} 条
            </span>
          )}
        </div>
        <input
          type="range" min={0} max={maxHour} step={1} value={hour}
          className="mt-3 w-full"
          onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }}
          aria-label="回放时间轴"
        />
        <div className="flex justify-between text-[12px] text-host-muted tabular-nums">
          <span>0h</span><span>12h</span><span>24h</span><span>36h</span><span>{maxHour}h</span>
        </div>
        {data && data.alerts.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-[#e3ecf8] pt-3">
            <span className="text-[13px] text-host-muted">预警时刻：</span>
            {data.alerts.map((alert) => (
              <button
                key={alert.id}
                className="btn btn-ghost"
                onClick={() => { setPlaying(false); setHour(alert.hour); }}
              >
                {alert.bed} {alert.patientName} · 第 {alert.hour}h
              </button>
            ))}
          </div>
        )}
      </section>

      {error && data && (
        <div className="panel mb-3 flex flex-wrap items-center gap-3 border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]" role="alert">
          <span><strong>{error}</strong>，下方仍为上一截面数据，请勿当作当前截面。</span>
          <button type="button" className="btn btn-ghost ml-auto"
            onClick={() => void load(hour, asOf || undefined)}>
            重新加载
          </button>
        </div>
      )}
      {!data ? (
        <EmptyState kind="loading" title="加载回放截面中…" detail="正在加载该截面患者数据。" />
      ) : data.items.length === 0 ? (
        <EmptyState kind="empty" title="该截面暂无在院患者"
          detail="换一个回放时刻或绝对截面再看。" />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {data.items.map((item) => (
            <article key={item.patientId} className="panel border-l-4 px-3 py-2.5" style={{ borderLeftColor: RISK_BAR[item.risk] }}>
              <div className="flex items-center justify-between">
                <span>
                  <span className="font-semibold tabular-nums">{item.bed}</span>
                  <Link prefetch={false} href={`/patients/${encodeURIComponent(item.patientId)}`} className="ml-2 font-semibold text-host-blue hover:underline">
                    {item.name}
                  </Link>
                </span>
                <RiskBadge level={item.risk} />
              </div>
              <dl className="mt-2 grid grid-cols-4 gap-2 text-center">
                {[
                  { label: "SOFA", value: item.sofaComplete ? String(item.sofa) : `≥${item.sofa}`, danger: item.sofa >= 6 },
                  { label: "qSOFA", value: String(item.qsofa), danger: item.qsofa >= 2 },
                  { label: "MAP", value: item.map === null || !Number.isFinite(item.map) ? "缺失" : String(Math.round(item.map)), danger: item.map !== null && item.map < 65 },
                  { label: "乳酸", value: item.lactate === null || !Number.isFinite(item.lactate) ? "缺失" : item.lactate.toFixed(1), danger: item.lactate !== null && item.lactate >= 2 },
                ].map((cell) => (
                  <div key={cell.label}>
                    <dt className="text-[12px] text-host-muted">{cell.label}</dt>
                    <dd className={`text-[16px] font-semibold tabular-nums ${cell.danger ? "text-risk-high" : ""}`}>{cell.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-1.5 flex justify-between text-[12.5px] text-host-muted tabular-nums">
                <span>心率 {item.hr === null ? "缺失" : Math.round(item.hr)} · SpO₂ {item.spo2 === null ? "缺失" : Math.round(item.spo2)}%</span>
                {item.sepsisTriggered && <span className="font-semibold text-risk-high">脓毒症预警</span>}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
