/**
 * 患者打印报告内容构建（纯函数，可单测）。
 * 缺失显「缺失/未知」，不按正常；演示与真实页眉严格区分，均非正式病历。
 */
import type { Snapshot } from "./clinical-engine";
import { chartPointStatus } from "./chart-tooltip";
import {
  ALERT_STATUS_LABEL, METRICS, RISK_LABEL,
  type Alert, type IcuStay, type MetricCode, type Patient,
} from "./types";

export interface PrintPoint {
  hour: number; value: number; time?: string | null; source?: string | null;
}

export interface PrintRow { label: string; value: string; status?: string }

export interface PrintReport {
  header: string;
  title: string;
  basic: PrintRow[];
  vitals: PrintRow[];
  labs: PrintRow[];
  organs: PrintRow[];
  sepsis: string[];
  alerts: PrintRow[];
  footer: string[];
}

const VITAL_CODES: MetricCode[] = ["hr", "sbp", "dbp", "map", "rr", "spo2", "temp", "gcs", "urine", "fio2"];
const LAB_CODES: MetricCode[] = ["lactate", "creatinine", "bilirubin", "platelets", "pfRatio"];

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "未知";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "未知" : d.toLocaleString("zh-CN", { hour12: false });
}

export function buildPrintReport(args: {
  mode: "demo" | "real";
  patient: Patient;
  stay: IcuStay;
  snapshot: Snapshot;
  series: Partial<Record<MetricCode, PrintPoint[]>>;
  alerts: Alert[];
  sepsisStatusLabel: string;
  generatedAt?: Date;
}): PrintReport {
  const { mode, patient, stay, snapshot, series, alerts } = args;
  const demo = mode === "demo";
  const historical = Boolean(stay.dischargeTime);
  const generatedAt = args.generatedAt ?? new Date();

  const vitals: PrintRow[] = VITAL_CODES.map((code) => {
    const meta = METRICS[code];
    const value = snapshot.latest[code];
    if (value === null || value === undefined) {
      return { label: meta.label, value: "缺失", status: "未知（不按正常）" };
    }
    return {
      label: meta.label,
      value: `${value.toFixed(meta.decimals)} ${meta.unit}`,
      status: chartPointStatus(value, meta.ref),
    };
  });

  const labs: PrintRow[] = LAB_CODES.map((code) => {
    const meta = METRICS[code];
    const points = (series[code] ?? []).filter((p) => Number.isFinite(p.value));
    if (!points.length) {
      return { label: meta.label, value: "缺失", status: "未知（不按正常）" };
    }
    const first = points[0];
    const last = points[points.length - 1];
    const values = points.map((p) => p.value);
    return {
      label: meta.label,
      value: `首 ${first.value.toFixed(meta.decimals)} → 末 ${last.value.toFixed(meta.decimals)} ${meta.unit}`
        + `（范围 ${Math.min(...values).toFixed(meta.decimals)}–${Math.max(...values).toFixed(meta.decimals)}，${points.length} 次）`,
      status: chartPointStatus(last.value, meta.ref),
    };
  });

  const organs: PrintRow[] = snapshot.sofa.subScores.map((s) => ({
    label: s.label,
    value: s.score === null ? "缺失" : `${s.score} 分`,
    status: s.missing ? "缺失（未知）" : s.partial ? "不完整" : s.basis,
  }));

  return {
    header: demo ? "演示报告 · 非正式病历" : "数据来源：真实接口 · 非正式病历",
    title: `${stay.bed || "床位未知"} ${patient.name || "姓名未知"} ICU 临床摘要`,
    basic: [
      { label: "姓名", value: patient.name || "姓名未知" },
      {
        label: "年龄 / 性别",
        value: `${patient.age === null ? "年龄未知" : `${patient.age}岁`} / ${patient.sex || "未知"}`,
      },
      { label: "床位", value: stay.bed || "床位未知" },
      { label: "诊断", value: patient.diagnosis || "诊断未知" },
      { label: "住院号", value: patient.admissionNo ?? patient.mrn ?? "未知" },
      { label: "医疗组 / 责任医生", value: `${patient.medicalGroup ?? "未知"} / ${patient.bedDoctor ?? "未知"}` },
      {
        label: "住院记录",
        value: `${historical ? "历史住院" : "当前住院"} · 入科 ${fmtTime(stay.admitTime)}`
          + (stay.dischargeTime ? ` · 出科 ${fmtTime(stay.dischargeTime)}` : " · 在科"),
      },
      { label: "评估截面", value: fmtTime(snapshot.asOf ?? snapshot.time) },
      { label: "综合风险", value: `${RISK_LABEL[snapshot.risk]}${snapshot.riskDetail.uncertain ? "（数据不完整，等级为下限）" : ""}` },
      {
        label: "SOFA / qSOFA",
        value: `${snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}（不完整）`} / ${snapshot.qsofa.total}`,
      },
    ],
    vitals,
    labs,
    organs,
    sepsis: [
      `状态：${args.sepsisStatusLabel}`,
      ...snapshot.sepsis.reasons,
      `基线 SOFA ${snapshot.baselineSofa ?? "缺失"} · 当前 SOFA ${snapshot.sofa.complete ? snapshot.sofa.total : `≥${snapshot.sofa.total}`} · 峰值 ${snapshot.peakSofa ?? "缺失"}`,
      `缺失项：${snapshot.sepsis.missing.length ? snapshot.sepsis.missing.join("、") : "无"}`,
      "规则筛查，非诊断；医疗判断由医护负责。",
    ],
    alerts: alerts.length
      ? alerts.map((a) => ({
        label: fmtTime(a.time),
        value: `${a.title} · ${RISK_LABEL[a.level]}`,
        status: ALERT_STATUS_LABEL[a.status],
      }))
      : [{ label: "预警记录", value: "本住院记录内未触发预警", status: "—" }],
    footer: [
      demo ? "DEMO 演示数据（种子生成），不得用于临床决策。" : "数据来自真实接口映射，缺失项按未知处理。",
      `生成时间 ${generatedAt.toLocaleString("zh-CN", { hour12: false })} · 评分窗 ${snapshot.window}`,
      snapshot.staleMetrics.length
        ? `过期观测按缺失处理：${snapshot.staleMetrics.map((c) => METRICS[c].label).join("、")}`
        : "无过期观测标记。",
    ],
  };
}
