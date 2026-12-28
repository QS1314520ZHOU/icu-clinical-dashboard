"use client";

/**
 * AI 功能：病情摘要 / 交班 / 查房 / 医嘱核查 / 检验解读 / 转科小结 / 家属沟通 /
 * 预警解释 / 科室日报周报 / 自然语言查询 / 质控归因。
 * 统一走 POST /api/ai/features；返回一律是草稿（requiresReview），可编辑、待人工审核，
 * 不自动保存、不进病历、不自动医嘱。真实模式 AI 未开通（503 ai_unconfigured）
 * 显示「AI 未开通」提示而非报错；其余错误如实显示，不编造内容。
 * 切患者清全部状态，请求序号防旧响应回写到新患者。
 */
import { useEffect, useRef, useState } from "react";
import { useHostAuthorization } from "./HostBridge";
import { HOST_GRANT_HEADER } from "@/lib/host-bridge";
import { ALERT_STATUS_LABEL, RISK_LABEL } from "@/lib/types";

export interface AiFeatureAlert {
  id: string;
  title: string;
  level: string;
  status: string;
}

type FeatureCode =
  | "patient-summary"
  | "alert-explain"
  | "dept-report"
  | "nl-query"
  | "quality-attribution"
  | "handover-draft"
  | "rounds-points"
  | "order-check"
  | "lab-interpretation"
  | "transfer-summary"
  | "family-communication";

interface FeatureResult {
  mode: "llm" | "template";
  model: string | null;
  label: string;
  draft: string;
  citations: string[];
  missing: string[];
  fallbackReason: string | null;
  demo: boolean;
  intent: { code: string; label: string } | null;
  rows: { bed: string; name: string; detail: string }[] | null;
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

const LEVEL_LABEL: Record<string, string> = RISK_LABEL;
const STATUS_LABEL: Record<string, string> = ALERT_STATUS_LABEL;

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
    citations: stringList(body.citations),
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
        }))
      : null,
  };
}

/** 单项功能的请求状态机：loading 防连点、序号防竞态、切患者清状态。 */
function useFeatureRun(feature: FeatureCode, patientId: string): FeatureRun {
  const { grantToken } = useHostAuthorization();
  const tokenRef = useRef<string | null>(grantToken);
  tokenRef.current = grantToken;
  const [status, setStatus] = useState<RunStatus>("idle");
  const [result, setResult] = useState<FeatureResult | null>(null);
  const [draft, setDraftState] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const seqRef = useRef(0);
  const loadingRef = useRef(false);

  function reset() {
    seqRef.current += 1;
    loadingRef.current = false;
    setStatus("idle");
    setResult(null);
    setDraftState("");
    setError(null);
    setConfirmed(false);
  }

  // 切患者清状态（含科室级块），防上一位患者/上一截面草稿残留误读
  useEffect(() => {
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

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
    void (async () => {
      try {
        const token = tokenRef.current;
        const res = await fetch("/api/ai/features", {
          method: "POST",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { [HOST_GRANT_HEADER]: token } : {}),
          },
          body: JSON.stringify({ feature, ...extra }),
        });
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (seq !== seqRef.current) return; // 已切患者/已重置，丢弃旧响应
        if (!res.ok) {
          const message = typeof body?.error === "string" && body.error
            ? body.error
            : `AI 服务请求失败（${res.status}）`;
          if (body?.code === "ai_unconfigured") {
            setResult(null);
            setDraftState("");
            setError(message);
            setStatus("unconfigured");
          } else {
            setError(message);
            setStatus("error");
          }
          return;
        }
        const parsed = parseResult(body ?? {});
        setResult(parsed);
        setDraftState(parsed.draft);
        setStatus("done");
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : "AI 调用失败");
        setStatus("error");
      } finally {
        if (seq === seqRef.current) loadingRef.current = false;
      }
    })();
  }

  return {
    status,
    result,
    draft,
    setDraft,
    error,
    confirmed,
    setConfirmed,
    loading: status === "loading",
    run,
    reset,
  };
}

/** 结果元信息：只留生成方式标签、回退与缺失状态。 */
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
          <span className="border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px text-[12px] font-semibold text-risk-warn">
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

/** 未开通（琥珀提示）与真实错误（红框如实显示）分开呈现。 */
function RunFeedback({ runState }: { runState: FeatureRun }) {
  if (runState.status === "unconfigured") {
    return (
      <div className="mt-3 border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]">
        <strong>AI 未开通</strong>
      </div>
    );
  }
  if (runState.status === "error") {
    return (
      <div className="mt-3 border border-[#f3c2c2] bg-[#fdecec] px-3 py-2 text-[13px] font-semibold leading-6 text-risk-high">
        生成失败：{runState.error ?? "AI 调用失败"}
      </div>
    );
  }
  return null;
}

const TEXTAREA_CLASS =
  "w-full border border-[#b9cde8] bg-white px-2 py-1.5 text-[13px] leading-6 focus:outline focus:outline-2 focus:outline-[#2f8bff]";

/** 可编辑草稿区（生成完成后出现），含元信息与可选人工确认。 */
function DraftEditor({
  runState,
  rows,
  ariaLabel,
  withConfirm = false,
}: {
  runState: FeatureRun;
  rows: number;
  ariaLabel: string;
  withConfirm?: boolean;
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

function BlockShell({
  title,
  children,
  wide = false,
}: {
  title: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <section className={`border border-[#d3e0f0] bg-white px-4 py-3 ${wide ? "xl:col-span-2" : ""}`}>
      <h3 className="flex items-center gap-2 text-[14px] font-semibold"><span className="h-[15px] w-[3px] bg-host-blue" />{title}</h3>
      {children}
    </section>
  );
}

function GenerateButton({
  runState,
  label,
  regenerateLabel,
  disabled = false,
  onClick,
}: {
  runState: FeatureRun;
  label: string;
  regenerateLabel?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn"
      disabled={disabled || runState.loading}
      onClick={onClick}
    >
      {runState.loading
        ? "生成中…"
        : runState.status === "done" && regenerateLabel
          ? regenerateLabel
          : label}
    </button>
  );
}

const NL_EXAMPLES = ["今天谁 SOFA 涨了", "Bundle 未完成的有哪些", "待处理预警有哪些"];

export default function AiFeaturesPanel({
  patientId,
  stayId,
  alerts,
  demo,
  scope = "full",
}: {
  patientId: string;
  stayId: string;
  alerts: AiFeatureAlert[];
  demo: boolean;
  /** patient=患者工作台内嵌，只显患者类；full=AI 工作台全部 */
  scope?: "full" | "patient";
}) {
  const summary = useFeatureRun("patient-summary", patientId);
  const alertExplain = useFeatureRun("alert-explain", patientId);
  const deptReport = useFeatureRun("dept-report", patientId);
  const nlQuery = useFeatureRun("nl-query", patientId);
  const quality = useFeatureRun("quality-attribution", patientId);
  const handover = useFeatureRun("handover-draft", patientId);
  const rounds = useFeatureRun("rounds-points", patientId);
  const orderCheck = useFeatureRun("order-check", patientId);
  const lab = useFeatureRun("lab-interpretation", patientId);
  const transfer = useFeatureRun("transfer-summary", patientId);
  const family = useFeatureRun("family-communication", patientId);

  const [selectedAlertId, setSelectedAlertId] = useState("");
  const [reportType, setReportType] = useState<"daily" | "weekly">("daily");
  const [nlQuestion, setNlQuestion] = useState("");

  // 预警清单变化（切患者/数据刷新）时校正选择，默认选第一条
  const alertIdsKey = alerts.map((a) => a.id).join(",");
  useEffect(() => {
    setSelectedAlertId((prev) =>
      alerts.some((a) => a.id === prev) ? prev : (alerts[0]?.id ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertIdsKey]);

  // 切患者清输入（各块结果已在 useFeatureRun 内清）
  useEffect(() => {
    setNlQuestion("");
    setReportType("daily");
  }, [patientId]);

  function submitNl(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;
    nlQuery.run({ question: trimmed });
  }

  return (
    <section className="panel">
      <h2 className="panel-title">
        AI 功能
        {demo && (
          <span className="border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px text-[12px] font-semibold text-risk-warn">
            演示
          </span>
        )}
        <span className="text-[12.5px] font-normal text-host-muted">草稿待人工审核</span>
      </h2>
      <div className="grid grid-cols-1 gap-3 px-4 py-3 xl:grid-cols-2">
        {/* 1. 患者病情摘要 */}
        <BlockShell title="患者病情摘要">
          <div className="pt-2">
            <GenerateButton
              runState={summary}
              label="生成摘要"
              regenerateLabel="重新生成"
              onClick={() => summary.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={summary} />
          <DraftEditor runState={summary} rows={8} ariaLabel="患者病情摘要草稿" withConfirm />
        </BlockShell>

        {/* 2. 预警解释 */}
        <BlockShell title="预警解释">
          {alerts.length === 0 ? (
            <p className="pt-2 text-[13px] text-host-muted">暂无预警</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-2">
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
                    {alert.title}（{LEVEL_LABEL[alert.level] ?? "级别未知"} · {STATUS_LABEL[alert.status] ?? "状态未知"}）
                  </option>
                ))}
              </select>
              <GenerateButton
                runState={alertExplain}
                label="生成解释"
                regenerateLabel="重新生成"
                disabled={!selectedAlertId}
                onClick={() => alertExplain.run({ patientId, stayId, alertId: selectedAlertId })}
              />
            </div>
          )}
          <RunFeedback runState={alertExplain} />
          <DraftEditor runState={alertExplain} rows={7} ariaLabel="预警解释草稿" />
        </BlockShell>


        <BlockShell title="交班草稿">
          <div className="pt-2">
            <GenerateButton
              runState={handover}
              label="生成交班草稿"
              regenerateLabel="重新生成"
              onClick={() => handover.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={handover} />
          <DraftEditor runState={handover} rows={8} ariaLabel="交班草稿草稿" withConfirm />
        </BlockShell>

        <BlockShell title="查房要点">
          <div className="pt-2">
            <GenerateButton
              runState={rounds}
              label="生成查房要点"
              regenerateLabel="重新生成"
              onClick={() => rounds.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={rounds} />
          <DraftEditor runState={rounds} rows={7} ariaLabel="查房要点草稿" withConfirm />
        </BlockShell>

        <BlockShell title="医嘱核查提示">
          <div className="pt-2">
            <GenerateButton
              runState={orderCheck}
              label="生成核查提示"
              regenerateLabel="重新生成"
              onClick={() => orderCheck.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={orderCheck} />
          <DraftEditor runState={orderCheck} rows={7} ariaLabel="医嘱核查提示草稿" withConfirm />
        </BlockShell>

        <BlockShell title="检验异常解读">
          <div className="pt-2">
            <GenerateButton
              runState={lab}
              label="生成检验解读"
              regenerateLabel="重新生成"
              onClick={() => lab.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={lab} />
          <DraftEditor runState={lab} rows={7} ariaLabel="检验异常解读草稿" withConfirm />
        </BlockShell>

        <BlockShell title="转科 / 出院小结">
          <div className="pt-2">
            <GenerateButton
              runState={transfer}
              label="生成小结草稿"
              regenerateLabel="重新生成"
              onClick={() => transfer.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={transfer} />
          <DraftEditor runState={transfer} rows={8} ariaLabel="转科 / 出院小结草稿" withConfirm />
        </BlockShell>

        <BlockShell title="家属沟通要点">
          <div className="pt-2">
            <GenerateButton
              runState={family}
              label="生成沟通要点"
              regenerateLabel="重新生成"
              onClick={() => family.run({ patientId, stayId })}
            />
          </div>
          <RunFeedback runState={family} />
          <DraftEditor runState={family} rows={7} ariaLabel="家属沟通要点草稿" withConfirm />
        </BlockShell>

        {scope === "full" && (<>
        {/* 3. 科室日报/周报 */}
        <BlockShell title="科室日报 / 周报">
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <div className="flex gap-1.5" role="group" aria-label="报告周期">
              <button
                type="button"
                className={`chip-btn ${reportType === "daily" ? "active" : ""}`}
                onClick={() => {
                  if (reportType !== "daily") {
                    setReportType("daily");
                    deptReport.reset();
                  }
                }}
              >
                日报
              </button>
              <button
                type="button"
                className={`chip-btn ${reportType === "weekly" ? "active" : ""}`}
                onClick={() => {
                  if (reportType !== "weekly") {
                    setReportType("weekly");
                    deptReport.reset();
                  }
                }}
              >
                周报
              </button>
            </div>
            <GenerateButton
              runState={deptReport}
              label={reportType === "daily" ? "生成日报" : "生成周报"}
              regenerateLabel="重新生成"
              onClick={() => deptReport.run({ reportType })}
            />
          </div>
          <RunFeedback runState={deptReport} />
          <DraftEditor runState={deptReport} rows={8} ariaLabel="科室报告草稿" />
        </BlockShell>

        {/* 5. 质控归因（与日报同行，查询块整行在下） */}
        <BlockShell title="质控归因">
          <div className="pt-2">
            <GenerateButton
              runState={quality}
              label="生成归因分析"
              regenerateLabel="重新生成"
              onClick={() => quality.run({})}
            />
          </div>
          <RunFeedback runState={quality} />
          <DraftEditor runState={quality} rows={8} ariaLabel="质控归因草稿" />
        </BlockShell>

        {/* 4. 自然语言查询 */}
        <BlockShell title="自然语言查询" wide>
          <div className="flex flex-wrap gap-1.5 pt-2">
            {NL_EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="chip-btn"
                disabled={nlQuery.loading}
                onClick={() => {
                  setNlQuestion(example);
                  submitNl(example);
                }}
              >
                {example}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <input
              type="text"
              value={nlQuestion}
              onChange={(e) => setNlQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitNl(nlQuestion);
              }}
              className="min-w-[min(320px,100%)] flex-1"
              aria-label="自然语言查询问题"
              placeholder="例如：今天谁 SOFA 涨了"
            />
            <button
              type="button"
              className="btn"
              disabled={nlQuery.loading || !nlQuestion.trim()}
              onClick={() => submitNl(nlQuestion)}
            >
              {nlQuery.loading ? "查询中…" : "查询"}
            </button>
          </div>
          <RunFeedback runState={nlQuery} />
          {nlQuery.status === "done" && nlQuery.result && (
            <div className="pt-3">
              {nlQuery.result.intent && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="border border-[#bcd3f2] bg-[#e8f1fd] px-1.5 py-px text-[12px] font-semibold text-host-blue">
                    {nlQuery.result.intent.label}
                  </span>
                </div>
              )}
              {nlQuery.result.draft && (
                <p className="whitespace-pre-wrap pt-2 text-[13px] leading-6">
                  {nlQuery.result.draft}
                </p>
              )}
              {nlQuery.result.rows !== null && (
                nlQuery.result.rows.length > 0 ? (
                  <div className="overflow-x-auto pt-2">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>床号</th>
                          <th>姓名</th>
                          <th>详情</th>
                        </tr>
                      </thead>
                      <tbody>
                        {nlQuery.result.rows.map((row, idx) => (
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
                  <p className="pt-2 text-[13px] text-host-muted">无匹配记录。</p>
                )
              )}
              <ResultMeta result={nlQuery.result} />
            </div>
          )}
        </BlockShell>
        </>)}
      </div>
    </section>
  );
}
