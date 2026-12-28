"use client";

/**
 * 营养支持 / 呼吸治疗两页（自 icu-alert-system 迁移重做）。
 * 规则核查标注「规则评估」，缺失明示未知；DEMO 派生标演示，
 * 真实模式营养结构化数据/呼吸机参数未接入时如实显示，不编造。
 */
import Link from "next/link";
import { PatientEmptyState } from "./EmptyState";
import { PatientPicker, formatDateTime } from "./clinical-panels";
import { AiDraftBlock } from "./AiFeaturesPanel";
import type { SelectedBundle } from "@/lib/platform-data";
import {
  demoNutrition, demoVapRecorded, nutritionChecks, sbtScreen, vapChecks,
  REAL_NUTRITION_MISSING, type CheckLevel, type RuleCheck,
} from "@/lib/nutrition-respiratory";

const LEVEL_STYLE: Record<CheckLevel, string> = {
  ok: "text-risk-stable", warn: "text-[#92580a] font-semibold",
  danger: "text-risk-high font-semibold", unknown: "text-host-muted",
};
const LEVEL_LABEL: Record<CheckLevel, string> = {
  ok: "正常", warn: "待复核", danger: "异常", unknown: "未知",
};

function CheckList({ checks }: { checks: RuleCheck[] }) {
  return (
    <table className="data-table">
      <thead><tr><th>核查项</th><th>状态</th><th>依据</th></tr></thead>
      <tbody>
        {checks.map((c) => (
          <tr key={c.label}>
            <td className="font-semibold">{c.label}</td>
            <td className={LEVEL_STYLE[c.level]}>{LEVEL_LABEL[c.level]}</td>
            <td>{c.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PageHead({ bundle, title, basePath }: {
  bundle: SelectedBundle; title: string; basePath: string;
}) {
  const { overview, detail, mode } = bundle;
  const patient = detail!.patient;
  return (
    <div className="panel px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[16px] font-semibold">{title}{mode === "demo" ? "（演示）" : ""}</h1>
        <span className="text-[13px] text-host-muted">
          规则评估 · 截面 {formatDateTime(overview.asOf ?? overview.time)}
        </span>
        <Link href={`/patients/${encodeURIComponent(patient.id)}`}
          className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
          患者工作台 →
        </Link>
      </div>
      <div className="pt-3">
        <PatientPicker basePath={basePath}
          patients={overview.items.map((i) => ({
            id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
          }))}
          selectedId={patient.id} />
      </div>
    </div>
  );
}

export function NutritionBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, mode } = bundle;
  if (!detail || !bundle.workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const demo = mode === "demo";
  const icuHours = detail.snapshot.hour;
  const input = demo ? demoNutrition(detail.patient.id, icuHours) : REAL_NUTRITION_MISSING;
  const checks = nutritionChecks(input);
  const rows = overview.items.map((item) => {
    const n = demo ? demoNutrition(item.patient.id, item.snapshot.hour) : REAL_NUTRITION_MISSING;
    const c = nutritionChecks(n);
    return { item, route: n.route, worst: c.some((x) => x.level === "danger") ? "异常"
      : c.some((x) => x.level === "warn") ? "待复核"
      : c.every((x) => x.level === "unknown") ? "未知" : "正常" };
  });
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="营养支持" basePath="/nutrition" />
      {!demo && (
        <div className="panel px-4 py-3 text-[13px] text-host-muted">
          营养结构化数据（途径/给予量/耐受/体重）接口未接入，以下均为未知，不编造；接通后自动判定。
        </div>
      )}
      <section className="panel">
        <h2 className="panel-title">全科营养概览</h2>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>床位 / 患者</th><th>途径</th><th>核查</th></tr></thead>
            <tbody>
              {rows.map(({ item, route, worst }) => (
                <tr key={item.patient.id} className={item.patient.id === detail.patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link href={`/nutrition?patient=${encodeURIComponent(item.patient.id)}`}
                      className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                  </td>
                  <td>{route ?? "未知"}</td>
                  <td className={worst === "异常" ? LEVEL_STYLE.danger : worst === "待复核" ? LEVEL_STYLE.warn : worst === "未知" ? LEVEL_STYLE.unknown : LEVEL_STYLE.ok}>{worst}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {detail.patient.name ?? "姓名未知"} · 营养核查
          {demo && <span className="tag-demo">演示派生</span>}
        </h2>
        <CheckList checks={checks} />
      </section>
      <AiDraftBlock feature="nutrition-summary" title="营养评估摘要"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成摘要" />
    </div>
  );
}

const parseNum = (params: { label: string; value: string }[], label: string) => {
  const hit = params.find((p) => p.label === label);
  const m = hit?.value.match(/[\d.]+/);
  return m ? Number(m[0]) : null;
};

export function RespiratoryBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const demo = mode === "demo";
  const latest = detail.snapshot.latest;
  const ventIntervention = detail.interventions.find(
    (i) => i.type === "ventilation" && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const ventilated = demo || ventIntervention ? Boolean(ventIntervention) : null;
  const input = {
    ventilated,
    ventHours: ventIntervention ? detail.snapshot.hour - ventIntervention.startHour : null,
    fio2: latest.fio2 ?? parseNum(workspace.vent.params, "FiO₂"),
    peep: demo ? parseNum(workspace.vent.params, "PEEP") : null,
    pfRatio: latest.pfRatio ?? null,
    rr: latest.rr ?? null,
    spo2: latest.spo2 ?? null,
    map: latest.map ?? null,
    rass: null,
    onVasopressor: detail.interventions.some((i) =>
      ["norepinephrine", "epinephrine", "dopamine"].includes(i.type)
      && (i.endHour === null || i.endHour >= detail.snapshot.hour)),
  };
  const sbt = sbtScreen(input);
  const vap = vapChecks(ventilated, demo ? demoVapRecorded(detail.patient.id) : null);
  const rows = overview.items.map((item) => ({
    item,
    fio2: item.snapshot.latest.fio2 ?? null,
    pf: item.snapshot.latest.pfRatio ?? null,
    spo2: item.snapshot.latest.spo2 ?? null,
  }));
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="呼吸治疗" basePath="/respiratory" />
      <section className="panel">
        <h2 className="panel-title">全科氧合概览</h2>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>床位 / 患者</th><th>FiO₂</th><th>氧合指数</th><th>SpO₂</th></tr></thead>
            <tbody>
              {rows.map(({ item, fio2, pf, spo2 }) => (
                <tr key={item.patient.id} className={item.patient.id === detail.patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link href={`/respiratory?patient=${encodeURIComponent(item.patient.id)}`}
                      className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                  </td>
                  <td className="tabular-nums">{fio2 === null ? "缺失" : `${Math.round(fio2)}%`}</td>
                  <td className={`tabular-nums ${pf !== null && pf < 150 ? "font-semibold text-risk-high" : ""}`}>
                    {pf === null ? "缺失" : Math.round(pf)}
                  </td>
                  <td className={`tabular-nums ${spo2 !== null && spo2 < 90 ? "font-semibold text-risk-high" : ""}`}>
                    {spo2 === null ? "缺失" : `${Math.round(spo2)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {detail.patient.name ?? "姓名未知"} · 通气参数
          {demo && <span className="tag-demo">演示派生</span>}
        </h2>
        <div className="px-4 pb-3">
          <p className="text-[13px]"><span className="font-semibold">{workspace.vent.mode}</span>
            <span className="text-host-muted"> · {workspace.vent.note}</span></p>
          <div className="flex flex-wrap gap-x-6 gap-y-1 pt-2 text-[13px]">
            {workspace.vent.params.map((p) => (
              <span key={p.label}>{p.label} <span className="font-semibold tabular-nums">{p.value}</span></span>
            ))}
            {input.ventHours !== null && (
              <span>已通气 <span className="font-semibold tabular-nums">{Math.round(input.ventHours)} 小时</span></span>
            )}
          </div>
        </div>
      </section>
      <section className="panel">
        <h2 className="panel-title">脱机初筛 · {sbt.status}</h2>
        <CheckList checks={sbt.checks} />
      </section>
      <section className="panel">
        <h2 className="panel-title">VAP 预防核查{demo && <span className="tag-demo">演示派生</span>}</h2>
        <CheckList checks={vap} />
      </section>
      <AiDraftBlock feature="respiratory-summary" title="呼吸支持评估摘要"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成摘要" />
    </div>
  );
}
