"use client";

/**
 * AI 嵌入块（去花哨后只留医生天天用的六项，入口在正在看的页面）：
 * 病情摘要（患者概览顶部）/ 交班草稿（患者页 + 科室交班清单）/
 * 查房要点（患者页）/ 预警解释（预警详情内）/ 检验解读（检验页异常项旁）/
 * 自然语言查询（顶栏搜索框）。
 * 科室日报周报、质控归因、家属沟通、转科小结、医嘱核查已下线界面
 * （后端代码保留，界面不显，见 docs/FEATURE_CHECKLIST.md）。
 * 统一走 POST /api/ai/features；返回一律是草稿，可编辑、待人工审核，
 * 不自动保存、不进病历。真实模式 AI 未开通显示「AI 未开通」；
 * 其余错误如实显示，不编造内容。切患者清状态，序号防旧响应回写。
 */
import { useEffect, useRef, useState } from "react";
import { useHostAuthorization } from "./HostBridge";
import { HOST_GRANT_HEADER } from "@/lib/host-bridge";
import { ALERT_STATUS_LABEL, RISK_LABEL } from "@/lib/types";
import EmptyState from "./EmptyState";
import { FilterBar, FilterSelect } from "./FilterBar";
import { useFilterParams } from "./useFilterParams";
import { humanizeErrorText } from "@/lib/empty-state";
import { authFingerprint } from "@/lib/host-data";

export interface AiFeatureAlert {
  id: string;
  title: string;
  level: string;
  status: string;
}

type FeatureCode =
  | "patient-summary"
  | "alert-explain"
  | "nl-query"
  | "handover-draft"
  | "rounds-points"
  | "lab-interpretation"
  | "antibiotic-timeliness"
  | "change-attribution"
  | "similar-cases"
  | "nutrition-summary"
  | "respiratory-summary"
  | "nutrition-gap" | "nutrition-intolerance" | "nutrition-refeeding"
  | "respiratory-weaning" | "respiratory-oxygenation" | "respiratory-vap"
  | "nutrition-comprehensive" | "nutrition-plan" | "nutrition-glucose"
  | "nutrition-special" | "nutrition-interruption" | "nutrition-transition"
  | "nutrition-rounds" | "nutrition-todo" | "nutrition-query"
  | "nutrition-patrol" | "nutrition-handover" | "nutrition-anomaly"
  | "respiratory-comprehensive" | "respiratory-vent-check"
  | "respiratory-extubation" | "respiratory-daily-screen"
  | "respiratory-sedation" | "respiratory-secretion" | "respiratory-todo"
  | "respiratory-query" | "respiratory-patrol" | "respiratory-handover"
  | "respiratory-anomaly";

interface FeatureResult {
  mode: "llm" | "template";
  model: string | null;
  label: string;
  draft: string;
  missing: string[];
  fallbackReason: string | null;
  demo: boolean;
  intent: { code: string; label: string } | null;
  rows: PatrolRow[] | null;
}

/** 结果行：巡查 rows 带结构化等级/达标状态供筛选，其他功能只有三字段 */
export interface PatrolRow {
  bed: string;
  name: string;
  detail: string;
  level?: "danger" | "warn" | "unknown" | "ok";
  hasUnknown?: boolean;
  attainment?: "not_started" | "unmet" | "met" | "unknown";
}

const ROW_LEVELS = ["danger", "warn", "unknown", "ok"] as const;
const ROW_ATTAINMENTS = ["not_started", "unmet", "met", "unknown"] as const;

/**
 * 巡查行组合筛选：风险（异常/待复核按最重等级；未知含另有未知项；
 * 无异常须等级无异常且无未知项，未知不冒充正常）× 营养达标状态。
 * 无结构化字段的行按未知处理，不猜。
 */
export function filterPatrolRows(
  rows: readonly PatrolRow[],
  level: string,
  attainment: string,
): PatrolRow[] {
  return rows.filter((row) => {
    if (level !== "all") {
      const rowLevel = row.level ?? "unknown";
      const unknown = rowLevel === "unknown" || row.hasUnknown === true;
      if (level === "unknown" ? !unknown
        : level === "ok" ? !(rowLevel === "ok" && !unknown)
        : rowLevel !== level) return false;
    }
    if (attainment !== "all" && (row.attainment ?? "unknown") !== attainment) {
      return false;
    }
    return true;
  });
}

type RunStatus = "idle" | "loading" | "done" | "error" | "unconfigured";

interface FeatureRun {
  status: RunStatus;
  result: FeatureResult | null;
  draft: string;
  setDraft: (text: string) => void;
  error: string | null;
  confirmed: boolean;
  setConfirmed: (value: boolean) => void;
  loading: boolean;
  run: (extra: Record<string, unknown>) => void;
  reset: () => void;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
}

function parseResult(body: Record<string, unknown>): FeatureResult {
  const intentRaw = body.intent as Record<string, unknown> | null | undefined;
  const rowsRaw = Array.isArray(body.rows) ? body.rows : null;
  return {
    mode: body.mode === "llm" ? "llm" : "template",
    model: typeof body.model === "string" && body.model ? body.model : null,
    label: typeof body.label === "string" && body.label
      ? body.label
      : body.mode === "llm" ? "大模型生成草稿" : "模板生成草稿",
    draft: typeof body.draft === "string" ? body.draft : "",
    missing: stringList(body.missing),
    fallbackReason: typeof body.fallbackReason === "string" && body.fallbackReason
      ? body.fallbackReason
      : null,
    demo: body.demo === true,
    intent: intentRaw && typeof intentRaw.label === "string"
      ? { code: typeof intentRaw.code === "string" ? intentRaw.code : "", label: intentRaw.label }
      : null,
    rows: rowsRaw
      ? rowsRaw
        .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
        .map((row) => ({
          bed: typeof row.bed === "string" ? row.bed : "",
          name: typeof row.name === "string" ? row.name : "",
          detail: typeof row.detail === "string" ? row.detail : "",
          // 结构化筛选字段只认白名单取值，非法值丢弃按未知处理
          ...(ROW_LEVELS.includes(row.level as typeof ROW_LEVELS[number])
            ? { level: row.level as PatrolRow["level"] } : {}),
          ...(typeof row.hasUnknown === "boolean"
            ? { hasUnknown: row.hasUnknown } : {}),
          ...(ROW_ATTAINMENTS.includes(
            row.attainment as typeof ROW_ATTAINMENTS[number])
            ? { attainment: row.attainment as PatrolRow["attainment"] } : {}),
        }))
      : null,
  };
}

async function fetchFeature(
  token: string | null,
  feature: FeatureCode,
  extra: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: true; result: FeatureResult } | { ok: false; unconfigured: boolean; error: string }> {
  const res = await fetch("/api/ai/features", {
    method: "POST",
    cache: "no-store",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(120_000)])
      : AbortSignal.timeout(120_000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { [HOST_GRANT_HEADER]: token } : {}),
    },
    body: JSON.stringify({ feature, ...extra }),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    return {
      ok: false,
      unconfigured: body?.code === "ai_unconfigured",
      error: humanizeErrorText(
        typeof body?.error === "string" ? body.error : null,
        "AI 服务请求失败"),
    };
  }
  if (!body || typeof body.draft !== "string") {
    return { ok: false, unconfigured: false, error: "AI 响应格式异常，请重试" };
  }
  return { ok: true, result: parseResult(body) };
}

/** 单项功能的请求状态机：loading 防连点、序号防竞态、切患者清状态。 */
function useFeatureRun(feature: FeatureCode, patientId: string): FeatureRun {
  const { context, grantToken } = useHostAuthorization();
  const fingerprint = authFingerprint(context, grantToken);
  const tokenRef = useRef<string | null>(grantToken);
  tokenRef.current = grantToken;
  const [status, setStatus] = useState<RunStatus>("idle");
  const [result, setResult] = useState<FeatureResult | null>(null);
  const [draft, setDraftState] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const seqRef = useRef(0);
  const loadingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  function reset() {
    seqRef.current += 1;
    abortRef.current?.abort();
    loadingRef.current = false;
    setStatus("idle");
    setResult(null);
    setDraftState("");
    setError(null);
    setConfirmed(false);
  }

  // 切患者/授权变化清状态并取消在途请求（顶栏查询常驻，授权失效清结果）
  useEffect(() => {
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId, fingerprint]);
  useEffect(() => () => abortRef.current?.abort(), []);

  function setDraft(text: string) {
    setDraftState(text);
    setConfirmed(false); // 改过草稿须重新人工确认
  }

  function run(extra: Record<string, unknown>) {
    if (loadingRef.current) return;
    loadingRef.current = true;
    const seq = ++seqRef.current;
    setStatus("loading");
    setError(null);
    setConfirmed(false);
    const controller = new AbortController();
    abortRef.current = controller;
    void (async () => {
      try {
        const outcome = await fetchFeature(
          tokenRef.current, feature, extra, controller.signal);
        if (seq !== seqRef.current) return; // 已切患者/已重置，丢弃旧响应
        if (!outcome.ok) {
          setError(outcome.error);
          if (outcome.unconfigured) {
            setResult(null);
            setDraftState("");
            setStatus("unconfigured");
          } else {
            setStatus("error");
          }
          return;
        }
        setResult(outcome.result);
        setDraftState(outcome.result.draft);
        setStatus("done");
      } catch (err) {
        if (seq !== seqRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(humanizeErrorText(err instanceof Error ? err.message : null, "AI 调用失败"));
        setStatus("error");
      } finally {
        if (seq === seqRef.current) loadingRef.current = false;
      }
    })();
  }

  return {
    status, result, draft, setDraft, error, confirmed, setConfirmed,
    loading: status === "loading", run, reset,
  };
}

function ResultMeta({ result }: { result: FeatureResult }) {
  return (
    <div className="pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`border px-1.5 py-px text-[12px] font-semibold ${
          result.mode === "llm"
            ? "border-[#bcd3f2] bg-[#e8f1fd] text-host-blue"
            : "border-[#d7e5f7] bg-[#f4f8ff] text-host-muted"
        }`}>
          {result.label}
        </span>
        {result.demo && (
          <span className="tag-demo">
            演示数据
          </span>
        )}
      </div>
      {result.fallbackReason && (
        <p className="pt-1.5 text-[12.5px] font-semibold text-risk-warn">已回退模板</p>
      )}
      {result.missing.length > 0 && (
        <p className="pt-1 text-[12.5px] font-semibold leading-5 text-risk-warn">
          缺失：{result.missing.join("；")}
        </p>
      )}
    </div>
  );
}

function RunFeedback({ runState }: { runState: FeatureRun }) {
  if (runState.status === "unconfigured") {
    return (
      <div className="mt-3 border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]">
        <strong>AI 未开通</strong>
        <span> · 本院尚未开通 AI 服务，暂无草稿可生成，请手工填写。</span>
      </div>
    );
  }
  if (runState.status === "error") {
    return (
      <div className="mt-3 border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]" role="alert">
        <strong>生成失败</strong>
        <span> · {humanizeErrorText(runState.error, "AI 调用失败")}，未生成草稿，可再次点击生成重试。</span>
      </div>
    );
  }
  return null;
}

const TEXTAREA_CLASS =
  "w-full border border-[#b9cde8] bg-white px-2 py-1.5 text-[13px] leading-6 focus:outline focus:outline-2 focus:outline-[#2f8bff]";

const PATROL_LEVEL_LABEL: Record<string, string> = {
  danger: "异常", warn: "待复核", unknown: "未知", ok: "无异常",
};
const PATROL_ATTAINMENT_LABEL: Record<string, string> = {
  not_started: "未启动", unmet: "未达标", met: "达标", unknown: "达标未知",
};

/**
 * 全科巡查表（仅营养/呼吸巡查）：风险 × 达标（营养）组合筛选，
 * URL 同步、计数、重置；草稿文本不受筛选影响。
 */
function PatrolRowsTable({
  rows, kind,
}: {
  rows: PatrolRow[];
  kind: "nutrition" | "respiratory";
}) {
  const { values, set, reset, activeCount } = useFilterParams(
    kind === "nutrition"
      ? {
        patrolLevel: { defaultValue: "all", allowed: ["all", ...ROW_LEVELS] },
        patrolAttainment: {
          defaultValue: "all", allowed: ["all", ...ROW_ATTAINMENTS],
        },
      }
      : { patrolLevel: { defaultValue: "all", allowed: ["all", ...ROW_LEVELS] } },
  );
  const shown = filterPatrolRows(
    rows, values.patrolLevel, values.patrolAttainment ?? "all");
  return (
    <div className="pt-2">
      <FilterBar shown={shown.length} total={rows.length} unit="人"
        activeCount={activeCount} onReset={reset}>
        <FilterSelect label="风险" value={values.patrolLevel}
          onChange={(v) => set("patrolLevel", v)}
          options={[
            { value: "all", label: "全部" },
            { value: "danger", label: "异常" },
            { value: "warn", label: "待复核" },
            { value: "unknown", label: "未知" },
            { value: "ok", label: "无异常" },
          ]} />
        {kind === "nutrition" && (
          <FilterSelect label="达标状态" value={values.patrolAttainment}
            onChange={(v) => set("patrolAttainment", v)}
            options={[
              { value: "all", label: "全部" },
              { value: "not_started", label: "未启动" },
              { value: "unmet", label: "未达标" },
              { value: "met", label: "达标" },
              { value: "unknown", label: "未知" },
            ]} />
        )}
      </FilterBar>
      {shown.length ? (
        <div className="overflow-x-auto" tabIndex={0} role="region"
          aria-label={`巡查清单，${shown.length} 人，可横向滚动`}>
          <table className="data-table" style={{ tableLayout: "fixed" }}>
            <thead>
              <tr>
                <th style={{ width: 150 }}>床位 / 患者</th>
                <th style={{ width: kind === "nutrition" ? 130 : 80 }}>状态</th>
                <th>巡查要点</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row, i) => {
                const level = row.level ?? "unknown";
                return (
                  <tr key={i}>
                    <td className="font-semibold">
                      {row.bed || "床位未知"} {row.name || "姓名未知"}
                    </td>
                    <td>
                      <span className={
                        level === "danger" ? "font-semibold text-risk-high"
                          : level === "warn" ? "font-semibold text-risk-warn"
                            : level === "unknown" ? "text-host-muted" : ""
                      }>
                        {PATROL_LEVEL_LABEL[level]}
                        {row.hasUnknown && level !== "unknown" ? "·含未知" : ""}
                      </span>
                      {kind === "nutrition" && (
                        <span className="text-host-muted">
                          {" "}· {PATROL_ATTAINMENT_LABEL[row.attainment ?? "unknown"]}
                        </span>
                      )}
                    </td>
                    <td>{row.detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState inline kind="empty" title="该筛选下暂无巡查患者"
          detail="切换风险/达标条件或重置筛选后再看" />
      )}
    </div>
  );
}

function DraftEditor({
  runState, rows, ariaLabel, withConfirm = true, patrolKind,
}: {
  runState: FeatureRun;
  rows: number;
  ariaLabel: string;
  withConfirm?: boolean;
  /** 仅全科巡查传：巡查表带风险/达标筛选，其他 rows 表格不变 */
  patrolKind?: "nutrition" | "respiratory";
}) {
  if (runState.status !== "done" || !runState.result) return null;
  return (
    <div className="pt-3">
      <textarea
        value={runState.draft}
        onChange={(e) => runState.setDraft(e.target.value)}
        rows={rows}
        className={TEXTAREA_CLASS}
        aria-label={ariaLabel}
        placeholder="服务未返回草稿内容，可在此手工填写"
      />
      {runState.result.rows && runState.result.rows.length > 0 && (
        patrolKind ? (
          <PatrolRowsTable rows={runState.result.rows} kind={patrolKind} />
        ) : (
          <div className="overflow-x-auto pt-2" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
            <table className="data-table" style={{ tableLayout: "fixed" }}>
              <thead><tr><th style={{ width: 150 }}>床位 / 患者</th><th>巡查要点</th></tr></thead>
              <tbody>
                {runState.result.rows.map((row, i) => (
                  <tr key={i}>
                    <td className="font-semibold">{row.bed || "床位未知"} {row.name || "姓名未知"}</td>
                    <td>{row.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      <ResultMeta result={runState.result} />
      {withConfirm && (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <button
            type="button"
            className={runState.confirmed ? "btn btn-ghost" : "btn"}
            disabled={!runState.draft.trim()}
            onClick={() => runState.setConfirmed(!runState.confirmed)}
          >
            {runState.confirmed ? "已人工确认（点击撤销）" : "人工确认"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 通用患者草稿块：标题 + 生成/刷新 + 可编辑草稿 + 人工确认。
 * 病情摘要 / 交班草稿 / 查房要点 / 检验解读共用，嵌在医生正在看的页面。
 */
export function AiDraftBlock({
  feature, title, patientId, stayId, demo, buttonLabel, rows = 7,
}: {
  feature: "patient-summary" | "handover-draft" | "rounds-points" | "lab-interpretation"
    | "antibiotic-timeliness" | "change-attribution" | "similar-cases"
    | "nutrition-summary" | "respiratory-summary"
    | "nutrition-gap" | "nutrition-intolerance" | "nutrition-refeeding"
    | "respiratory-weaning" | "respiratory-oxygenation" | "respiratory-vap"
  | "nutrition-comprehensive" | "nutrition-plan" | "nutrition-glucose"
    | "nutrition-special" | "nutrition-interruption" | "nutrition-transition"
    | "nutrition-rounds" | "nutrition-todo" | "nutrition-query"
    | "nutrition-patrol" | "nutrition-handover" | "nutrition-anomaly"
    | "respiratory-comprehensive" | "respiratory-vent-check"
    | "respiratory-extubation" | "respiratory-daily-screen"
    | "respiratory-sedation" | "respiratory-secretion" | "respiratory-todo"
    | "respiratory-query" | "respiratory-patrol" | "respiratory-handover"
    | "respiratory-anomaly";
  title: string;
  patientId?: string;
  stayId?: string;
  demo: boolean;
  buttonLabel: string;
  rows?: number;
}) {
  const runState = useFeatureRun(feature, patientId ?? "");
  return (
    <section className="panel">
      <h2 className="panel-title">
        {title}
        {demo && (
          <span className="tag-demo">
            演示
          </span>
        )}
        <span className="text-[12px] font-normal text-host-muted">草稿待人工审核</span>
        <button
          type="button"
          className="btn ml-auto"
          disabled={runState.loading}
          onClick={() => runState.run({ patientId, stayId })}
        >
          {runState.loading ? "生成中…" : runState.status === "done" ? "重新生成" : buttonLabel}
        </button>
      </h2>
      {(runState.status !== "idle") && (
        <div className="px-4 pb-3">
          <RunFeedback runState={runState} />
          <DraftEditor runState={runState} rows={rows} ariaLabel={`${title}草稿`}
            patrolKind={feature === "nutrition-patrol" ? "nutrition"
              : feature === "respiratory-patrol" ? "respiratory" : undefined} />
        </div>
      )}
    </section>
  );
}


/** 模块内自然语言提问：白名单只查本模块数据，只查不改。 */
export function AiQueryBlock({
  feature, title, patientId, stayId, demo, placeholder,
}: {
  feature: "nutrition-query" | "respiratory-query";
  title: string;
  patientId: string;
  stayId?: string;
  demo: boolean;
  placeholder: string;
}) {
  const runState = useFeatureRun(feature, patientId);
  const [question, setQuestion] = useState("");
  return (
    <section className="panel">
      <h2 className="panel-title">
        {title}
        {demo && <span className="tag-demo">演示</span>}
        <span className="text-[12px] font-normal text-host-muted">只查本模块数据</span>
      </h2>
      <div className="flex flex-wrap gap-2 px-4 pb-3 pt-1">
        <input
          type="search" maxLength={500} value={question} placeholder={placeholder}
          aria-label={title} className="min-w-[240px] flex-1"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && question.trim()) {
              runState.run({ patientId, stayId, question: question.trim() });
            }
          }}
        />
        <button type="button" className="btn"
          disabled={runState.loading || !question.trim()}
          onClick={() => runState.run({ patientId, stayId, question: question.trim() })}>
          {runState.loading ? "查询中…" : "提问"}
        </button>
      </div>
      {runState.status !== "idle" && (
        <div className="px-4 pb-3">
          <RunFeedback runState={runState} />
          <DraftEditor runState={runState} rows={6} ariaLabel={`${title}答复`} />
        </div>
      )}
    </section>
  );
}

/** 预警解释：嵌预警详情，点开才生成，不占主界面。 */
export function AlertExplainInline({
  patientId, stayId, alertId,
}: {
  patientId: string;
  stayId?: string;
  alertId: string;
}) {
  const runState = useFeatureRun("alert-explain", patientId);
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [alertId, patientId]);
  return (
    <div className="pt-2">
      <button
        type="button"
        className="btn btn-ghost"
        disabled={runState.loading}
        onClick={() => {
          if (!open && runState.status === "idle") {
            runState.run({ patientId, stayId, alertId });
          }
          setOpen(!open);
        }}
      >
        {runState.loading ? "生成中…" : open ? "收起 AI 解释" : "AI 解释"}
      </button>
      {open && (
        <>
          <RunFeedback runState={runState} />
          <DraftEditor runState={runState} rows={6} ariaLabel="预警解释草稿" withConfirm={false} />
          {runState.status === "done" && (
            <button
              type="button"
              className="btn btn-ghost mt-2"
              disabled={runState.loading}
              onClick={() => runState.run({ patientId, stayId, alertId })}
            >
              重新生成
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** 自然语言查询：顶栏搜索框入口，结果下拉展示，只查不改。 */
export function NlQuerySearch() {
  const runState = useFeatureRun("nl-query", "");
  const [question, setQuestion] = useState("");
  const [open, setOpen] = useState(false);

  function submit() {
    const trimmed = question.trim();
    if (!trimmed) return;
    setOpen(true);
    runState.run({ question: trimmed });
  }

  return (
    <div className="relative hidden items-center xl:flex">
      <input
        type="search"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
        onFocus={() => { if (runState.status !== "idle") setOpen(true); }}
        className="w-40"
        aria-label="自然语言查询"
        placeholder="查：今天谁 SOFA 涨了"
      />
      <button
        type="button"
        className="btn btn-ghost ml-1.5"
        disabled={runState.loading || !question.trim()}
        onClick={submit}
      >
        {runState.loading ? "查询中…" : "查询"}
      </button>
      {open && runState.status !== "idle" && (
        <div className="absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-[520px] max-w-[90vw] overflow-y-auto border border-[#b9cde8] bg-white px-4 py-3 shadow-lg">
          <div className="flex items-center">
            <span className="text-[13px] font-semibold">查询结果</span>
            {runState.result?.intent && (
              <span className="ml-2 border border-[#bcd3f2] bg-[#e8f1fd] px-1.5 py-px text-[12px] font-semibold text-host-blue">
                {runState.result.intent.label}
              </span>
            )}
            <button
              type="button"
              className="ml-auto text-[13px] font-semibold text-host-blue hover:underline"
              onClick={() => setOpen(false)}
            >
              关闭
            </button>
          </div>
          <RunFeedback runState={runState} />
          {runState.status === "done" && runState.result && (
            <>
              {runState.result.draft && (
                <p className="whitespace-pre-wrap pt-2 text-[13px] leading-6">
                  {runState.result.draft}
                </p>
              )}
              {runState.result.rows !== null && (
                runState.result.rows.length > 0 ? (
                  <div className="overflow-x-auto pt-2" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
                    <table className="data-table">
                      <thead>
                        <tr><th>床号</th><th>姓名</th><th>详情</th></tr>
                      </thead>
                      <tbody>
                        {runState.result.rows.map((row, idx) => (
                          <tr key={idx}>
                            <td>{row.bed || "—"}</td>
                            <td>{row.name || "—"}</td>
                            <td>{row.detail || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState inline kind="empty" title="无匹配记录" detail="换个问法再查，只查不改" />
                )
              )}
              {runState.result.rows && runState.result.rows.length > 0 && (
        <div className="overflow-x-auto pt-2" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
          <table className="data-table" style={{ tableLayout: "fixed" }}>
            <thead><tr><th style={{ width: 150 }}>床位 / 患者</th><th>巡查要点</th></tr></thead>
            <tbody>
              {runState.result.rows.map((row, i) => (
                <tr key={i}>
                  <td className="font-semibold">{row.bed || "床位未知"} {row.name || "姓名未知"}</td>
                  <td>{row.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ResultMeta result={runState.result} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface HandoverEntry {
  status: RunStatus;
  draft: string;
  result: FeatureResult | null;
  error: string | null;
  confirmed: boolean;
}

/**
 * 科室交班清单：全科患者逐个生成交班草稿（顺序生成，不并发打模型），
 * 每份可编辑、人工确认。默认折叠，交班时展开。
 */
export function DeptHandoverList({
  patients, demo, totalPatients,
}: {
  patients: { patientId: string; bed: string | null; name: string | null }[];
  demo: boolean;
  totalPatients?: number;
}) {
  const { grantToken } = useHostAuthorization();
  const tokenRef = useRef<string | null>(grantToken);
  tokenRef.current = grantToken;
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Record<string, HandoverEntry>>({});
  const [busyAll, setBusyAll] = useState(false);
  const busyRef = useRef<Set<string>>(new Set());
  const disposedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      abortRef.current?.abort();
    };
  }, []);

  // 患者清单变化（刷新/换科）清掉已不在清单内的草稿，防串人
  const idsKey = patients.map((p) => p.patientId).join(",");
  useEffect(() => {
    const ids = new Set(idsKey ? idsKey.split(",") : []);
    setEntries((prev) => Object.fromEntries(
      Object.entries(prev).filter(([id]) => ids.has(id)),
    ));
  }, [idsKey]);

  async function generate(patientId: string) {
    if (busyRef.current.has(patientId)) return;
    busyRef.current.add(patientId);
    setEntries((prev) => ({
      ...prev,
      [patientId]: {
        status: "loading", draft: prev[patientId]?.draft ?? "",
        result: prev[patientId]?.result ?? null, error: null, confirmed: false,
      },
    }));
    try {
      const controller = new AbortController();
      abortRef.current = controller;
      const outcome = await fetchFeature(
        tokenRef.current, "handover-draft", { patientId }, controller.signal);
      if (disposedRef.current) return;
      setEntries((prev) => ({
        ...prev,
        [patientId]: outcome.ok
          ? { status: "done", draft: outcome.result.draft, result: outcome.result, error: null, confirmed: false }
          : {
              status: outcome.unconfigured ? "unconfigured" : "error",
              draft: "", result: null, error: outcome.error, confirmed: false,
            },
      }));
    } catch (err) {
      setEntries((prev) => ({
        ...prev,
        [patientId]: {
          status: "error", draft: "", result: null,
          error: humanizeErrorText(err instanceof Error ? err.message : null, "AI 调用失败"), confirmed: false,
        },
      }));
    } finally {
      busyRef.current.delete(patientId);
    }
  }

  async function generateAll() {
    if (busyAll) return;
    setBusyAll(true);
    try {
      for (const patient of patients) {
        if (disposedRef.current) break;
        await generate(patient.patientId);
      }
    } finally {
      setBusyAll(false);
    }
  }

  return (
    <section className="panel mb-3">
      <h2 className="panel-title">
        科室交班清单
        {demo && (
          <span className="tag-demo">
            演示
          </span>
        )}
        <span className="text-[12px] font-normal text-host-muted">
          {totalPatients !== undefined && totalPatients > patients.length
            ? `已加载 ${patients.length} / 全科共 ${totalPatients} 人（仅生成已加载）`
            : `全科 ${patients.length} 人`} · 草稿待审核
        </span>
        <span className="ml-auto flex gap-1.5">
          {open && (
            <button
              type="button"
              className="btn"
              disabled={busyAll || patients.length === 0}
              onClick={() => void generateAll()}
            >
              {busyAll ? "逐个生成中…" : totalPatients !== undefined && totalPatients > patients.length
                ? "逐个生成已加载" : "逐个生成全部"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setOpen(!open)}
          >
            {open ? "收起" : "展开交班"}
          </button>
        </span>
      </h2>
      {open && (
        patients.length === 0
          ? <EmptyState inline kind="empty" title="暂无在院患者" detail="当前没有可生成交班草稿的患者" />
          : (
            <div className="divide-y divide-[#e3ecf8]">
              {patients.map((patient) => {
                const entry = entries[patient.patientId];
                return (
                  <div key={patient.patientId} className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-semibold tabular-nums">{patient.bed || "床位未知"}</span>
                      <span className="font-semibold">{patient.name || "未命名"}</span>
                      {entry?.confirmed && (
                        <span className="border border-[#c4e2d0] bg-[#e9f5ee] px-1.5 py-px text-[12px] font-semibold text-risk-stable">
                          已人工确认
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost ml-auto"
                        disabled={entry?.status === "loading" || busyAll}
                        onClick={() => void generate(patient.patientId)}
                      >
                        {entry?.status === "loading"
                          ? "生成中…"
                          : entry?.status === "done" ? "重新生成" : "生成交班草稿"}
                      </button>
                    </div>
                    {entry?.status === "unconfigured" && (
                      <div className="mt-2 border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]">
                        <strong>AI 未开通</strong>
                        <span> · 本院尚未开通 AI 服务，请手工填写交班。</span>
                      </div>
                    )}
                    {entry?.status === "error" && (
                      <div className="mt-2 border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]" role="alert">
                        <strong>生成失败</strong>
                        <span> · {humanizeErrorText(entry.error, "AI 调用失败")}，可点击右侧按钮重试。</span>
                      </div>
                    )}
                    {entry?.status === "done" && entry.result && (
                      <div className="pt-2">
                        <textarea
                          value={entry.draft}
                          onChange={(e) => setEntries((prev) => ({
                            ...prev,
                            [patient.patientId]: {
                              ...entry, draft: e.target.value, confirmed: false,
                            },
                          }))}
                          rows={6}
                          className={TEXTAREA_CLASS}
                          aria-label={`${patient.bed || ""}交班草稿`}
                        />
                        <ResultMeta result={entry.result} />
                        <div className="pt-2">
                          <button
                            type="button"
                            className={entry.confirmed ? "btn btn-ghost" : "btn"}
                            disabled={!entry.draft.trim()}
                            onClick={() => setEntries((prev) => ({
                              ...prev,
                              [patient.patientId]: { ...entry, confirmed: !entry.confirmed },
                            }))}
                          >
                            {entry.confirmed ? "已人工确认（点击撤销）" : "人工确认"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
      )}
    </section>
  );
}

/**
 * AI 页（次级入口，导航已移除）：只留保留的患者类四项 + 预警解释，
 * 与嵌入块同一组件，不再有日报/质控/家属/小结/医嘱核查。
 */
export default function AiFeaturesPanel({
  patientId, stayId, alerts, demo,
}: {
  patientId: string;
  stayId: string;
  alerts: AiFeatureAlert[];
  demo: boolean;
}) {
  const alertExplain = useFeatureRun("alert-explain", patientId);
  const [selectedAlertId, setSelectedAlertId] = useState("");
  const alertIdsKey = alerts.map((a) => a.id).join(",");
  useEffect(() => {
    setSelectedAlertId((prev) =>
      alerts.some((a) => a.id === prev) ? prev : (alerts[0]?.id ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertIdsKey]);

  return (
    <div className="space-y-3">
      <AiDraftBlock
        feature="patient-summary" title="患者病情摘要"
        patientId={patientId} stayId={stayId} demo={demo}
        buttonLabel="生成摘要" rows={8}
      />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <AiDraftBlock
          feature="handover-draft" title="交班草稿"
          patientId={patientId} stayId={stayId} demo={demo}
          buttonLabel="生成交班草稿" rows={8}
        />
        <AiDraftBlock
          feature="rounds-points" title="查房要点"
          patientId={patientId} stayId={stayId} demo={demo}
          buttonLabel="生成查房要点" rows={7}
        />
      </div>
      <AiDraftBlock
        feature="lab-interpretation" title="检验异常解读"
        patientId={patientId} stayId={stayId} demo={demo}
        buttonLabel="生成检验解读" rows={7}
      />
      <section className="panel">
        <h2 className="panel-title">预警解释</h2>
        <div className="px-4 pb-3">
          {alerts.length === 0 ? (
            <EmptyState inline kind="empty" title="暂无预警" detail="该患者当前没有可解释的预警" />
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-3">
              <select
                value={selectedAlertId}
                onChange={(e) => {
                  setSelectedAlertId(e.target.value);
                  alertExplain.reset();
                }}
                className="min-w-[min(280px,100%)] flex-1"
                aria-label="选择要解释的预警"
              >
                {alerts.map((alert) => (
                  <option key={alert.id} value={alert.id}>
                    {alert.title}（{RISK_LABEL[alert.level as keyof typeof RISK_LABEL] ?? "级别未知"} · {ALERT_STATUS_LABEL[alert.status as keyof typeof ALERT_STATUS_LABEL] ?? "状态未知"}）
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                disabled={!selectedAlertId || alertExplain.loading}
                onClick={() => alertExplain.run({ patientId, stayId, alertId: selectedAlertId })}
              >
                {alertExplain.loading ? "生成中…" : alertExplain.status === "done" ? "重新生成" : "生成解释"}
              </button>
            </div>
          )}
          <RunFeedback runState={alertExplain} />
          <DraftEditor runState={alertExplain} rows={7} ariaLabel="预警解释草稿" withConfirm={false} />
        </div>
      </section>
    </div>
  );
}
