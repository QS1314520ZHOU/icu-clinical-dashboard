"use client";

/** 多器官评估：全科六系统一览 + 单患者构成/来源/完整性/历史/趋势。 */
import Link from "next/link";
import SeriesChart from "./SeriesChart";
import {
  LabTable, OrganCards, PatientPicker, RiskCell, formatDateTime,
  hourFormatter, type TimeCtx,
} from "./clinical-panels";
import type { SelectedBundle } from "@/lib/platform-data";

const ORGAN_ORDER = ["respiratory", "coagulation", "liver", "cardiovascular", "cns", "renal"];
const ORGAN_LABEL: Record<string, string> = {
  respiratory: "呼吸", coagulation: "凝血", liver: "肝",
  cardiovascular: "心血管", cns: "中枢", renal: "肾",
};

function scoreCell(score: number | null, partial: boolean) {
  if (score === null) return <span className="font-semibold text-risk-warn">缺失</span>;
  return (
    <span className={`font-bold tabular-nums ${
      score >= 3 ? "text-risk-high" : score >= 1 ? "text-risk-warn" : "text-risk-stable"
    }`}>
      {partial ? "≥" : ""}{score}
    </span>
  );
}

export default function OrganBoard({ bundle }: { bundle: SelectedBundle }) {
  const { overview, detail, workspace, mode } = bundle;
  if (!detail || !workspace) {
    return <div className="panel px-4 py-10 text-center text-host-muted">{bundle.patientNotFound ? `患者不存在或已出科（${bundle.patientNotFound}），请从总览重新选择` : "暂无在院患者数据"}</div>;
  }
  const { patient, snapshot } = detail;
  const demo = mode === "demo";
  const ctx: TimeCtx = { mode, snapshotHour: snapshot.hour, snapshotTime: snapshot.time };
  const fmtHour = hourFormatter(ctx);
  const organLabs = workspace.labs.filter((l) =>
    ["pfRatio", "platelets", "bilirubin", "creatinine", "lactate"].includes(l.code));

  return (
    <div className="space-y-3">
      <div className="panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold">多器官评估{demo ? "（DEMO）" : ""}</h1>
          <span className="text-[13px] text-host-muted">
            SOFA 六系统 · 截面 {formatDateTime(overview.asOf ?? overview.time)}
            {" · "}缺失不计分、不算正常，总分不完整时为下限
            {demo ? "" : " · 本地规则参考，正式判定认 Java 后端"}
          </span>
          <Link href={`/patients/${encodeURIComponent(patient.id)}?tab=organ`} className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
            患者工作台 →
          </Link>
        </div>
        <div className="pt-3">
          <PatientPicker
            basePath="/organ"
            patients={overview.items.map((i) => ({
              id: i.patient.id, bed: i.stay.bed, name: i.patient.name, risk: i.snapshot.risk,
            }))}
            selectedId={patient.id}
          />
        </div>
      </div>

      <section className="panel">
        <h2 className="panel-title">全科器官评分一览</h2>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>床位 / 患者</th><th>风险</th><th>SOFA</th>
                {ORGAN_ORDER.map((organ) => <th key={organ}>{ORGAN_LABEL[organ]}</th>)}
                <th>完整性</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {overview.items.map((item) => (
                <tr key={item.patient.id} className={item.patient.id === patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link href={`/organ?patient=${encodeURIComponent(item.patient.id)}`} className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                    <span className="ml-2 text-host-muted">{item.patient.medicalGroup ?? "医疗组未知"}</span>
                  </td>
                  <td><RiskCell level={item.snapshot.risk} /></td>
                  <td className="font-bold tabular-nums">
                    {item.snapshot.sofa.complete ? item.snapshot.sofa.total : `≥${item.snapshot.sofa.total}`}
                  </td>
                  {ORGAN_ORDER.map((organ) => {
                    const sub = item.snapshot.sofa.subScores.find((s) => s.organ === organ);
                    return <td key={organ}>{sub ? scoreCell(sub.score, sub.partial) : "缺失"}</td>;
                  })}
                  <td>
                    {item.snapshot.sofa.complete
                      ? <span className="text-risk-stable">完整</span>
                      : <span className="font-semibold text-risk-warn">
                          不完整（{[...item.snapshot.sofa.missingOrgans, ...item.snapshot.sofa.partialOrgans].join("、")}）
                        </span>}
                  </td>
                  <td>
                    <Link href={`/patients/${encodeURIComponent(item.patient.id)}?tab=organ`} className="font-semibold text-host-blue hover:underline">
                      详情
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {patient.name ?? "姓名未知"} · 六系统构成
          <span className="ml-auto text-[12px] font-normal text-host-muted">
            评估时间 {formatDateTime(snapshot.asOf ?? snapshot.time)} · {snapshot.window}
          </span>
        </h2>
        <div className="px-4 py-3">
          <OrganCards subScores={snapshot.sofa.subScores} />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">SOFA 趋势与历史评分</h2>
          <div className="px-4 py-3">
            <SeriesChart label="SOFA 总分" unit="分" decimals={0} refRange={[0, 2]}
              points={detail.scoreHistory.map((h) => ({ hour: h.hour, value: h.sofa }))}
              formatHour={fmtHour} source={demo ? "规则计算（DEMO）" : "本地规则参考"} />
          </div>
          <div className="overflow-x-auto px-4 pb-3">
            <table className="data-table">
              <thead>
                <tr>
                  <th>时刻</th><th>总分</th>
                  {ORGAN_ORDER.map((organ) => <th key={organ}>{ORGAN_LABEL[organ]}</th>)}
                  <th>完整性</th>
                </tr>
              </thead>
              <tbody>
                {detail.scoreHistory
                  .filter((_, i) => i % 4 === 0 || i === detail.scoreHistory.length - 1)
                  .map((h) => (
                    <tr key={h.hour}>
                      <td className="tabular-nums">{fmtHour(h.hour)}</td>
                      <td className="font-bold tabular-nums">{h.sofaComplete ? h.sofa : `≥${h.sofa}`}</td>
                      {ORGAN_ORDER.map((organ) => (
                        <td key={organ} className="tabular-nums">
                          {h.organs[organ] === null || h.organs[organ] === undefined
                            ? <span className="text-risk-warn">缺失</span> : h.organs[organ]}
                        </td>
                      ))}
                      <td>{h.sofaComplete ? "完整" : <span className="text-risk-warn">不完整</span>}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="panel">
          <h2 className="panel-title">构成指标最新值</h2>
          <div className="px-4 py-3">
            <LabTable items={organLabs} ctx={ctx} />
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 pt-3 md:grid-cols-2">
              {organLabs.slice(0, 4).map((lab) => (
                <SeriesChart key={lab.code} label={lab.label} unit={lab.unit}
                  decimals={lab.decimals} refRange={lab.ref} points={lab.points}
                  formatHour={fmtHour} source={lab.source} />
              ))}
            </div>
            <p className="pt-2 text-[12.5px] text-host-muted">
              心血管项由 MAP 与血管活性药剂量逐小时配对，呼吸项由 PaO₂/FiO₂ 与呼吸支持同时刻配对，
              肾项取肌酐与 24h 尿量较高分（尿量覆盖 {snapshot.urineCoverageHours}/{snapshot.urineExpectedHours}h，不外推）。
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
