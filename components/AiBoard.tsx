"use client";

/**
 * AI 工作台：规则摘要（确定性生成，标注「规则生成，待人工审核」）
 * 与 LLM 问答（既有 AgentClient 适配层）严格分开。
 * LLM 未配置明确未配置；已配置调用失败明确报错，不编造、不自动医嘱。
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  PatientPicker, formatDateTime, hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  AI_QUERY_ENTRIES, buildAgentContext, buildAiSections,
  type AiWorkspaceInput,
} from "@/lib/ai-workspace";
import { useHostAuthorization } from "./HostBridge";
import { HOST_GRANT_HEADER } from "@/lib/host-bridge";
import AiFeaturesPanel from "./AiFeaturesPanel";

const PRESET_QUESTIONS = [
  "请结合当前数据概述该患者主要风险与待复核事项",
  "该患者近 24 小时有哪些值得关注的变化？",
  "脓毒症评估的证据与缺失项有哪些？",
];

interface AskState {
  status: "idle" | "loading" | "done" | "error";
  answer?: string;
  citations?: string[];
  model?: string;
  error?: string;
}

export default function AiBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode, agent } = bundle;
  const { grantToken } = useHostAuthorization();
  const [question, setQuestion] = useState(PRESET_QUESTIONS[0]);
  const [ask, setAsk] = useState<AskState>({ status: "idle" });
  // 切患者必须清掉上一位患者的问答，防跨患者残留误读
  const patientKey = detail?.patient.id ?? null;
  const askSeq = useRef(0);
  useEffect(() => {
    askSeq.current += 1;
    setAsk({ status: "idle" });
    setQuestion(PRESET_QUESTIONS[0]);
  }, [patientKey]);
  if (!detail || !workspace) {
    return <div className="panel px-4 py-10 text-center text-host-muted">{bundle.patientNotFound ? `患者不存在或已出科（${bundle.patientNotFound}），请从总览重新选择` : "暂无在院患者数据"}</div>;
  }
  const demo = mode === "demo";
  const { patient, snapshot } = detail;
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);

  const input: AiWorkspaceInput = {
    mode,
    patientName: patient.name,
    bed: detail.stay.bed,
    age: patient.age,
    sex: patient.sex,
    diagnosis: patient.diagnosis,
    medicalGroup: patient.medicalGroup ?? null,
    snapshotHour: snapshot.hour,
    snapshotTime: snapshot.time,
    formatHour: fmtHour,
    latest: snapshot.latest,
    series: detail.series,
    sofa: snapshot.sofa,
    qsofa: snapshot.qsofa,
    sepsis: snapshot.sepsis,
    infectionPaired: snapshot.infectionPaired,
    suspectedInfectionHour: snapshot.suspectedInfectionHour,
    earlyWarning: snapshot.earlyWarning,
    risk: snapshot.risk,
    riskReasons: snapshot.riskDetail.reasons,
    labs: workspace.labs,
    medications: workspace.medications,
    alerts: detail.alerts.map((a) => ({
      title: a.title, level: a.level, status: a.status,
      time: a.time, evidenceReason: a.evidence.reason,
    })),
    backendAssessment: detail.backendAssessment
      ? {
        sepsis: detail.backendAssessment.sepsis,
        ruleVersion: detail.backendAssessment.ruleVersion,
        assessedAt: detail.backendAssessment.assessedAt,
        evidence: detail.backendAssessment.evidence,
      }
      : null,
    unavailable: workspace.unavailable,
  };
  const sections = buildAiSections(input);

  async function submitAsk() {
    if (!question.trim() || !agent.configured) return;
    const seq = ++askSeq.current;
    setAsk({ status: "loading" });
    try {
      const res = await fetch("/api/agent", {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          ...(grantToken ? { [HOST_GRANT_HEADER]: grantToken } : {}),
        },
        body: JSON.stringify({
          patientId: patient.id,
          stayId: detail?.stay.id ?? null,
          question: question.trim(),
          context: buildAgentContext(input),
        }),
      });
      const body = await res.json().catch(() => null);
      if (seq !== askSeq.current) return; // 已切患者，丢弃旧回答
      if (!res.ok) {
        throw new Error(body?.error ?? `AI 服务请求失败（${res.status}）`);
      }
      setAsk({
        status: "done",
        answer: typeof body?.answer === "string" ? body.answer : "服务未返回回答内容",
        citations: Array.isArray(body.citations) ? body.citations : [],
        model: body.model ?? "未知",
      });
    } catch (error) {
      if (seq !== askSeq.current) return;
      setAsk({
        status: "error",
        error: error instanceof Error ? error.message : "AI 调用失败",
      });
    }
  }

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">AI 工作台{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            截面 {formatDateTime(overview.asOf ?? overview.time)}
          </span>
          <span className={`border px-1.5 py-px text-[12px] font-semibold ${
            agent.configured
              ? "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable"
              : "border-[#f0dcbb] bg-[#fdf3e3] text-risk-warn"
          }`}>
            {agent.label}
          </span>
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/ai"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
        <p className="pt-3 text-[13px] leading-6 text-host-muted">
          {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · {patient.diagnosis || "诊断未知"}。
          规则摘要待人工审核；AI 仅辅助整理，医疗判断由医护负责，不自动生成医嘱。
        </p>
        <div className="flex flex-wrap gap-1.5 pt-2">
          {AI_QUERY_ENTRIES.map((entry) => (
            <Link key={entry.label} href={entry.href(patient.id)} title={entry.note}
              className="chip-btn">
              {entry.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {sections.map((section) => (
          <section key={section.code} className="panel">
            <h2 className="panel-title">
              {section.title}
              <span className="ml-2 border border-[#d7e5f7] bg-[#f4f8ff] px-1.5 py-px text-[12px] font-semibold text-host-blue">
                {section.provenance}
              </span>
            </h2>
            <div className="space-y-1 px-4 py-3 text-[13px] leading-6">
              {section.lines.map((line, idx) => <p key={idx}>{line}</p>)}
              {section.citations.map((citation) => (
                <p key={citation} className="text-[12.5px] text-host-muted">引用：{citation}</p>
              ))}
              {section.missing.length > 0 && (
                <p className="text-[12.5px] font-semibold text-risk-warn">
                  缺失/未接入：{section.missing.join("；")}
                </p>
              )}
            </div>
          </section>
        ))}
      </div>

      <AiFeaturesPanel
        patientId={patient.id}
        stayId={detail.stay.id}
        alerts={detail.alerts.map((a) => ({
          id: a.id, title: a.title, level: a.level, status: a.status,
        }))}
        demo={demo}
      />

      <section className="panel">
        <h2 className="panel-title">LLM 问答</h2>
        <div className="px-4 py-3">
          {!agent.configured ? (
            <div className="border border-[#f0dcbb] bg-[#fdf3e3] px-3 py-2 text-[13px] leading-6 text-[#92580a]">
              <strong>AI 未开通</strong>（{agent.label}），LLM 问答不可用。
              上方规则摘要可用，AI 功能各块以其提示为准。
            </div>
          ) : (
            <p className="text-[13px] text-host-muted">
              提问携带当前患者上下文摘要；回答待人工审核，不自动生成医嘱。
            </p>
          )}
          <div className="flex flex-wrap gap-1.5 pt-3">
            {PRESET_QUESTIONS.map((preset) => (
              <button key={preset} type="button" className="chip-btn" disabled={!agent.configured}
                onClick={() => setQuestion(preset)}>
                {preset}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-start gap-2 pt-3">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              rows={3}
              disabled={!agent.configured}
              className="min-w-[min(320px,100%)] flex-1 border border-[#b9cde8] bg-white px-2 py-1.5 text-[13px] leading-6 disabled:bg-[#f2f6fb]"
              aria-label="向 AI 提问"
              placeholder="输入问题"
            />
            <button type="button" className="btn" disabled={!agent.configured || ask.status === "loading" || !question.trim()}
              onClick={submitAsk}>
              {ask.status === "loading" ? "调用中…" : "提问"}
            </button>
          </div>
          {ask.status === "error" && (
            <div className="mt-3 border border-[#f3c2c2] bg-[#fdecec] px-3 py-2 text-[13px] font-semibold text-risk-high">
              AI 调用失败：{ask.error}（请重试或使用上方规则摘要）
            </div>
          )}
          {ask.status === "done" && (
            <div className="mt-3 border border-[#d3e0f0] bg-[#f7fafd] px-3 py-2 text-[13px] leading-6">
              <div className="font-semibold">
                LLM 回答（模型 {ask.model}，待人工审核）
              </div>
              <p className="whitespace-pre-wrap pt-1">{ask.answer}</p>
              {ask.citations && ask.citations.length > 0 && (
                <p className="pt-1 text-[12.5px] text-host-muted">
                  引用来源：{ask.citations.join("、")}
                </p>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
