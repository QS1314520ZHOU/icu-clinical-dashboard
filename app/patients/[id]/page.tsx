import Link from "next/link";
import { notFound } from "next/navigation";
import RiskBadge from "@/components/RiskBadge";
import TrendChart from "@/components/TrendChart";
import { getAdapter } from "@/lib/adapters";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { agentStatus } from "@/lib/agent";
import DataUnavailable from "@/components/DataUnavailable";
import { ALERT_STATUS_LABEL, METRICS, type MetricCode } from "@/lib/types";

export const dynamic = "force-dynamic";

const VITAL_CHARTS: MetricCode[] = ["hr", "map", "rr", "spo2", "temp", "urine"];
const LAB_CHARTS: MetricCode[] = ["lactate", "creatinine", "platelets", "pfRatio", "bilirubin", "gcs"];

export default async function PatientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let detail;
  let maxHour = 47;
  try {
    const adapter = getAdapter();
    maxHour = await adapter.maxHour();
    detail = await adapter.getPatientDetail(id);
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  if (!detail) notFound();
  const { patient, stay, snapshot } = detail;

  return (
    <div className="space-y-3">
      <div className="panel flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
        <Link href="/" className="text-[13px] font-semibold text-host-blue hover:underline">← 床位总览</Link>
        <span className="text-[18px] font-bold tabular-nums">{stay.bed || "床位未知"}</span>
        <span className="text-[17px] font-semibold">{patient.name || "未命名"}</span>
        <span className="text-host-muted tabular-nums">{patient.age === null ? "未知" : `${patient.age}岁`} · {patient.sex || "未知"}</span>
        <span>{patient.diagnosis || "诊断未知"}</span>
        <RiskBadge level={snapshot.risk} />
        <span className="ml-auto text-[13px] text-host-muted">
          SOFA <strong className="text-[16px] text-host-text tabular-nums">
            {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}
          </strong>
          {" · "}qSOFA <strong className="text-[16px] text-host-text tabular-nums">{snapshot.qsofa.total}</strong>
          {" · "}评分窗：{snapshot.window}
        </span>
      </div>

      {!stay.admitTime && (
        <p className="border border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]">
          入科时间未知（数据异常）：住院时长不计算，时间轴按绝对时间截面显示。
        </p>
      )}
      {detail.backendAssessment && (
        <section className="panel">
          <h2 className="panel-title">
            Java 后端评估（权威）
            <span className="ml-auto text-[12px] font-normal text-host-muted">
              规则 {detail.backendAssessment.ruleVersion ?? "未知"} · 评估时间{" "}
              {detail.backendAssessment.assessedAt
                ? new Date(detail.backendAssessment.assessedAt).toLocaleString("zh-CN", { hour12: false })
                : "未知"}
              {detail.modelStatus && !detail.modelStatus.available ? " · 模型不可用" : ""}
            </span>
          </h2>
          <div className="px-4 py-3 text-[13px] leading-6">
            <div>
              脓毒症筛查：
              <strong>
                {detail.backendAssessment.sepsis === true ? "需复核"
                  : detail.backendAssessment.sepsis === false ? "未触发" : "数据不足/不可用"}
              </strong>
              {detail.backendAssessment.level ? `（${detail.backendAssessment.level}）` : ""}
              {" · "}qSOFA {detail.backendAssessment.qsofa ?? "缺失"}
              {" · "}SOFA 后端未提供自动评分
              {detail.backendAssessment.bundle
                ? ` · ICU-05 Bundle：${detail.backendAssessment.bundle.status ?? "未知"}` : ""}
            </div>
            {detail.backendAssessment.evidence.length > 0 && (
              <ul className="list-disc pl-5 text-host-muted">
                {detail.backendAssessment.evidence.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
            <p className="text-host-muted">
              本地 SOFA/趋势规则仅作演示与回放参考，真实模式正式判定只认后端评估。
            </p>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <section className="panel xl:col-span-2">
          <h2 className="panel-title">生命体征趋势（48 小时）</h2>
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 py-3 md:grid-cols-2">
            {VITAL_CHARTS.map((code) => (
              <TrendChart key={code} code={code} points={detail.series[code] ?? []} maxHour={maxHour} />
            ))}
          </div>
        </section>

        <div className="space-y-3">
          <section className="panel">
            <h2 className="panel-title">
              SOFA 器官评分
              <span className="ml-auto text-[20px] font-bold tabular-nums">
                {snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`}
                <span className="text-[13px] font-normal text-host-muted"> / 24</span>
              </span>
            </h2>
            <table className="data-table">
              <thead>
                <tr><th>器官</th><th>得分</th><th>依据（24h 最差）</th></tr>
              </thead>
              <tbody>
                {snapshot.sofa.subScores.map((sub) => (
                  <tr key={sub.organ}>
                    <td className="font-semibold">{sub.label}</td>
                    <td className={`text-[15px] font-bold tabular-nums ${
                      sub.score === null ? "text-risk-warn" : sub.score >= 3 ? "text-risk-high" : sub.score >= 1 ? "text-risk-warn" : ""
                    }`}>
                      {sub.score === null ? "缺失" : sub.score}
                    </td>
                    <td>
                      {sub.basis}
                      <span className="block text-[12px] text-host-muted">阈值：{sub.threshold}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!snapshot.sofa.complete && (
              <p className="border-t border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]">
                {[...snapshot.sofa.missingOrgans, ...snapshot.sofa.partialOrgans.map((o) => `${o}不完整`)].join("、")}
                数据缺失/不完整，未计分或只计下限，不默认正常，总分为下限。
              </p>
            )}
            <div className="px-4 py-2.5">
              <details className="explain">
                <summary>评分口径</summary>
                <p className="pt-1.5 text-[13px] leading-6 text-host-muted">
                  六个器官各 0–4 分，取 24 小时窗内最差值；呼吸项结合是否呼吸支持，心血管项结合血管活性药剂量，
                  肾项取肌酐与 24 小时尿量较高者。缺失子项不计分、不默认 0 分。
                </p>
              </details>
            </div>
          </section>

          <section className="panel">
            <h2 className="panel-title">
              qSOFA
              <span className="ml-auto text-[20px] font-bold tabular-nums">
                {snapshot.qsofa.total}<span className="text-[13px] font-normal text-host-muted"> / 3</span>
              </span>
            </h2>
            <table className="data-table">
              <tbody>
                {snapshot.qsofa.items.map((item) => (
                  <tr key={item.label}>
                    <td>{item.label}</td>
                    <td className="tabular-nums">{item.basis}</td>
                    <td className={`font-bold ${item.hit ? "text-risk-high" : item.hit === null ? "text-risk-warn" : "text-risk-stable"}`}>
                      {item.hit === null ? "缺失" : item.hit ? "命中" : "未命中"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {snapshot.qsofa.highRisk && (
              <p className="border-t border-[#f3c2c2] bg-[#fdecec] px-4 py-2 text-[13px] font-semibold text-risk-high">
                qSOFA ≥2，提示不良结局风险高，需床旁复核。
              </p>
            )}
          </section>
        </div>
      </div>

      <section className="panel">
        <h2 className="panel-title">
          早期预警（趋势规则）
          <span className="ml-auto text-[12px] font-normal text-host-muted">
            {snapshot.earlyWarning.disclaimer} · {agentStatus().label}
          </span>
        </h2>
        {snapshot.earlyWarning.signals.length === 0 ? (
          <p className="px-4 py-3 text-[13px] text-host-muted">暂无趋势预警信号</p>
        ) : (
          <ul className="divide-y divide-[#e3ecf8]">
            {snapshot.earlyWarning.signals.map((signal) => (
              <li key={signal.code} className="flex flex-wrap items-baseline gap-3 px-4 py-2 text-[13px]">
                <RiskBadge level={signal.level} />
                <span className="font-semibold">{signal.label}</span>
                <span className="tabular-nums text-host-muted">{signal.evidence}</span>
              </li>
            ))}
          </ul>
        )}
        {snapshot.staleMetrics.length > 0 && (
          <p className="border-t border-[#f0dcbb] bg-[#fdf3e3] px-4 py-2 text-[13px] text-[#92580a]">
            以下指标观测已过期，按缺失处理：{snapshot.staleMetrics.map((c) => METRICS[c].label).join("、")}
          </p>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">检验与器官指标趋势</h2>
        <div className="grid grid-cols-1 gap-x-6 gap-y-4 px-4 py-3 md:grid-cols-2 xl:grid-cols-3">
          {LAB_CHARTS.map((code) => (
            <TrendChart key={code} code={code} points={detail.series[code] ?? []} maxHour={maxHour} />
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <section className="panel">
          <h2 className="panel-title">干预时间线</h2>
          {detail.interventions.length === 0 ? (
            <p className="px-4 py-4 text-host-muted">48 小时窗内无记录干预</p>
          ) : (
            <table className="data-table">
              <thead><tr><th>时间</th><th>干预</th><th>剂量/说明</th></tr></thead>
              <tbody>
                {detail.interventions.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap tabular-nums">
                      {stay.admitTime
                        ? `第 ${item.startHour}h${item.endHour !== null && item.endHour !== item.startHour ? ` – ${item.endHour}h` : item.endHour === null ? " 起" : ""}`
                        : new Date(item.startHour * 3600_000).toLocaleString("zh-CN", { hour12: false })}
                    </td>
                    <td className="font-semibold">{item.label}</td>
                    <td>
                      {item.dose !== null && <span className="tabular-nums">{item.dose} {item.doseUnit ?? ""}；</span>}
                      {item.note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <h2 className="panel-title">预警与证据</h2>
          {detail.alerts.length === 0 ? (
            <p className="px-4 py-4 text-host-muted">未触发预警</p>
          ) : (
            <div className="divide-y divide-[#e3ecf8]">
              {detail.alerts.map((alert) => (
                <div key={alert.id} className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <RiskBadge level={alert.level} />
                    <span className="font-semibold">{alert.title}</span>
                    <span className="ml-auto text-[13px] text-host-muted tabular-nums">
                      {alert.time
                        ? `${new Date(alert.time).toLocaleString("zh-CN", { hour12: false })} 触发`
                        : "触发时间未知"} · {ALERT_STATUS_LABEL[alert.status]}
                    </span>
                  </div>
                  <p className="pt-1.5 text-[13px] leading-6">{alert.evidence.reason}</p>
                  <details className="explain pt-1">
                    <summary>证据明细</summary>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 pt-2 text-[13px] tabular-nums md:grid-cols-3">
                      <div>基线 SOFA：{alert.evidence.baselineSofa ?? "缺失"}</div>
                      <div>当前 SOFA：{alert.evidence.currentSofa ?? "缺失"}</div>
                      <div>SOFA 变化：{alert.evidence.sofaDelta === null ? "缺失" : `Δ${alert.evidence.sofaDelta >= 0 ? "+" : ""}${alert.evidence.sofaDelta}`}</div>
                      <div>疑似感染：{alert.evidence.suspectedInfectionHour === null ? "未知" : `第 ${alert.evidence.suspectedInfectionHour}h`}</div>
                      <div>乳酸：{alert.evidence.lactate?.toFixed(1) ?? "缺失"} mmol/L</div>
                      <div>MAP：{alert.evidence.map === null ? "缺失" : Math.round(alert.evidence.map)} mmHg</div>
                      <div>尿量：{alert.evidence.urine === null ? "缺失" : Math.round(alert.evidence.urine)} mL/h</div>
                      <div>qSOFA：{alert.evidence.qsofa ?? "缺失"}</div>
                      <div>缺失项：{alert.evidence.missing.length ? alert.evidence.missing.join("、") : "无"}</div>
                    </dl>
                    <p className="pt-1.5 text-[12px] text-host-muted">时间窗：{alert.evidence.window}</p>
                  </details>
                </div>
              ))}
            </div>
          )}
          <div className="border-t border-[#e3ecf8] px-4 py-2.5 text-[13px] text-host-muted">
            当前乳酸 {snapshot.latest.lactate?.toFixed(1) ?? "缺失"} {METRICS.lactate.unit} ·
            24h 尿量 {snapshot.urine24h === null ? "缺失" : `${Math.round(snapshot.urine24h)} mL（覆盖 ${snapshot.urineCoverageHours}/${snapshot.urineExpectedHours}h，不外推）`} ·
            {detail.backendAssessment
              ? "本地规则参考（非正式判定）"
              : "脓毒症判定"}：{snapshot.sepsis.triggered ? "已触发" : "未触发"}（{snapshot.sepsis.reasons.join("；")}）
          </div>
        </section>
      </div>
    </div>
  );
}
