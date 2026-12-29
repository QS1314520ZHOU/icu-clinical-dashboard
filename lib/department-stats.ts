/**
 * 科室分析统计层。
 *
 * 口径：
 * - 优先复用现有统计：总览截面（床位/风险/医疗组）、预警列表、质控适配层；
 *   本文件只做聚合，不另建临床判定。
 * - 演示模式：收治/转入/转出/出院等流量指标由种子确定性派生，
 *   明确标 DEMO 并注明口径（种子无真实流量事件，不得冒充运营数据）。
 * - 真实模式：无接口的流量指标明确「未接通」置 null，绝不回退种子派生；
 *   床位使用率/住院日/医疗组工作量/操作/脓毒症/预警由真实截面聚合。
 * - 质量趋势：正式完成率受 K-01 抑制（见 lib/quality-adapter.ts），
 *   本层只透传质控层结论，不自算。
 */
import type { Alert, RiskLevel } from "./types";
import { cleanGroupLabel } from "./dept-code";

export interface DepartmentPatientInput {
  patientId: string;
  bed: string | null;
  medicalGroup: string | null;
  losDays: number | null;
  risk: RiskLevel;
  sepsisTriggered: boolean;
  tags: { label: string }[];
  pendingAlertCount: number;
}

export interface DepartmentStats {
  mode: "demo" | "real";
  /** 总床位未知为 null（上游未给），空床/使用率随之未知 */
  totalBeds: number | null;
  occupied: number;
  emptyBeds: number | null;
  usageRate: number | null;
  /** 以下流量指标：演示为 DEMO 派生，真实无接口为 null（未接通） */
  admissionsToday: number | null;
  transfersIn: number | null;
  transfersOut: number | null;
  dischargesToday: number | null;
  flowNote: string;
  /** 平均住院日（在院患者 losDays 均值；缺失不计入并计数） */
  avgLosDays: number | null;
  losMissing: number;
  highRisk: number;
  sepsisCount: number;
  pendingAlerts: number;
  alertsByLevel: Record<RiskLevel, number>;
  alertsByStatus: Record<string, number>;
  /** count=null 表示未接入/未知，不显 0（缺失≠无） */
  operations: { label: string; count: number | null; note: string }[];
  /** 医疗组缺失/占位脏值人数（标未知，不计入具名分组） */
  unknownGroupPatients: number;
  groups: {
    group: string; patients: number; highRisk: number;
    sepsis: number; pendingAlerts: number; avgLosDays: number | null;
  }[];
  /** 质量趋势说明（透传质控层，K-01 抑制时明说） */
  qualityNote: string;
}

function hashCode(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

export function buildDepartmentStats(args: {
  mode: "demo" | "real";
  totalBeds: number | null;
  patients: DepartmentPatientInput[];
  alerts: Alert[];
  qualityNote: string;
  /** 干预数据源完整性；未知时通气/升压计数不显 0 */
  supportKnown?: { ventilation: boolean; vasopressor: boolean };
}): DepartmentStats {
  const { mode, totalBeds, patients, alerts } = args;
  const occupied = patients.length;
  const losValues = patients
    .map((p) => p.losDays)
    .filter((v): v is number => v !== null);
  const avgLosDays = losValues.length
    ? Number((losValues.reduce((a, b) => a + b, 0) / losValues.length).toFixed(1))
    : null;

  const alertsByLevel: Record<RiskLevel, number> = {
    high: 0, warn: 0, watch: 0, stable: 0,
  };
  const alertsByStatus: Record<string, number> = {};
  for (const alert of alerts) {
    alertsByLevel[alert.level] += 1;
    alertsByStatus[alert.status] = (alertsByStatus[alert.status] ?? 0) + 1;
  }

  const tagCount = (label: string) =>
    patients.filter((p) => p.tags.some((t) => t.label === label)).length;
  const crrtCount = tagCount("CRRT");
  const supportOp = (label: string, tag: string, known: boolean | undefined) => {
    const count = tagCount(tag);
    if (mode === "real" && known === false) {
      return count > 0
        ? { label, count, note: "已记录下限，干预数据源未完整接入" }
        : { label, count: null, note: "干预数据源未接入，未知（不显 0）" };
    }
    return { label, count, note: "当前截面使用中" };
  };
  const operations = [
    supportOp("有创机械通气", "通气", args.supportKnown?.ventilation),
    supportOp("升压药", "升压", args.supportKnown?.vasopressor),
    supportOp("强心药", "强心", args.supportKnown?.vasopressor),
    // CRRT 专有治疗数据未接入（M11）：真实模式无记录时未知不显 0，
    // 有标签记录时只作下限；演示派生照常计数。
    mode === "demo"
      ? { label: "CRRT", count: crrtCount, note: "当前截面治疗中" }
      : crrtCount > 0
        ? { label: "CRRT", count: crrtCount, note: "已记录下限，专有数据未接入" }
        : { label: "CRRT", count: null, note: "专有数据未接入，未知" },
  ];

  const groupMap = new Map<string, DepartmentPatientInput[]>();
  let unknownGroupPatients = 0;
  for (const p of patients) {
    const group = cleanGroupLabel(p.medicalGroup) ?? "医疗组未知";
    if (group === "医疗组未知") unknownGroupPatients++;
    groupMap.set(group, [...(groupMap.get(group) ?? []), p]);
  }
  const groups = [...groupMap.entries()].map(([group, members]) => {
    const los = members.map((m) => m.losDays).filter((v): v is number => v !== null);
    return {
      group,
      patients: members.length,
      highRisk: members.filter((m) => m.risk === "high").length,
      sepsis: members.filter((m) => m.sepsisTriggered).length,
      pendingAlerts: members.reduce((s, m) => s + m.pendingAlertCount, 0),
      avgLosDays: los.length
        ? Number((los.reduce((a, b) => a + b, 0) / los.length).toFixed(1))
        : null,
    };
  }).sort((a, b) => b.patients - a.patients);

  // 流量指标：演示确定性派生（与种子患者构成相关联，非随机），真实未接通
  let admissionsToday: number | null = null;
  let transfersIn: number | null = null;
  let transfersOut: number | null = null;
  let dischargesToday: number | null = null;
  let flowNote: string;
  if (mode === "demo") {
    admissionsToday = patients.filter((p) => p.losDays !== null && p.losDays <= 1).length;
    const seed = hashCode(patients.map((p) => p.patientId).join(","));
    transfersIn = (seed >>> 0) % 3;
    transfersOut = ((seed >>> 3) % 2);
    dischargesToday = ((seed >>> 5) % 3);
    flowNote = "DEMO 派生口径：今日收治=住院天数≤1 的在院患者；转入/转出/出院为种子确定性模拟流量，"
      + "非真实运营数据，真实模式须接 ADT/床位接口";
  } else {
    flowNote = "收治/转入/转出/出院接口未接通（ADT 未接入），不回退演示派生";
  }

  return {
    mode,
    totalBeds,
    occupied,
    emptyBeds: totalBeds === null ? null : Math.max(0, totalBeds - occupied),
    usageRate: totalBeds !== null && totalBeds > 0
      ? Math.round((occupied / totalBeds) * 100) : null,
    admissionsToday,
    transfersIn,
    transfersOut,
    dischargesToday,
    flowNote,
    avgLosDays,
    losMissing: patients.length - losValues.length,
    highRisk: patients.filter((p) => p.risk === "high").length,
    sepsisCount: patients.filter((p) => p.sepsisTriggered).length,
    pendingAlerts: patients.reduce((s, p) => s + p.pendingAlertCount, 0),
    alertsByLevel,
    alertsByStatus,
    operations,
    unknownGroupPatients,
    groups,
    qualityNote: args.qualityNote,
  };
}
