"use client";

/**
 * AI 页（次级入口，导航已移除）：AI 已嵌工作流——病情摘要在患者概览、
 * 交班/查房在患者头、预警解释在预警详情、检验解读在检验页、
 * 自然语言查询在顶栏、科室交班清单在总览。本页仅保留深链兼容，
 * 只显保留的患者类功能，与嵌入块同一组件。
 */
import {
  PatientPicker, formatDateTime,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";
import AiFeaturesPanel from "./AiFeaturesPanel";

export default function AiBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode, agent } = bundle;
  if (!detail || !workspace) {
    return <div className="panel px-4 py-10 text-center text-host-muted">{bundle.patientNotFound ? `患者不存在或已出科（${bundle.patientNotFound}），请从总览重新选择` : "暂无在院患者数据"}</div>;
  }
  const demo = mode === "demo";
  const { patient } = detail;

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[16px] font-semibold">AI{demo ? "（演示）" : ""}</h1>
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
          {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · {patient.diagnosis || "诊断未知"}
        </p>
      </div>

      <AiFeaturesPanel
        patientId={patient.id}
        stayId={detail.stay.id}
        alerts={detail.alerts.map((a) => ({
          id: a.id, title: a.title, level: a.level, status: a.status,
        }))}
        demo={demo}
      />
    </div>
  );
}
