/**
 * AI 工作台规则摘要层：确定性规则生成，与 LLM 严格分开。
 *
 * 口径：
 * - 本文件产出全部标注「规则生成，待人工审核」，不是 LLM 输出，
 *   不冒充 AI 判断；LLM 问答走既有 AgentClient 适配层（lib/agent.ts），
 *   未配置明确未配置，失败明确报错，不编造。
 * - 每条结论引用具体数据值与时间/来源；缺失明说「缺失/未接入」，
 *   不补值、不自动生成医嘱（SBAR 的 R 只写「建议人工复核事项」，
 *   不写具体药物剂量医嘱）。
 * - 真实模式正式判定认 Java 后端：脓毒症解释在真实模式引用后端评估
 *   （若有），本地规则仅作参考并明示。
 */
import { METRICS, RISK_LABEL, type MetricCode, type RiskLevel } from "./types";
import { isAbnormal, labLatest, type LabItem } from "./workspace-data";

export interface AiSection {
  code: string;
  title: string;
  /** 固定标注，界面必须展示 */
  provenance: "规则生成，待人工审核";
  lines: string[];
  /** 引用：数据 + 时间 + 来源 */
  citations: string[];
  /** 缺失/未接入项，明说 */
  missing: string[];
}

export interface AiWorkspaceInput {
  mode: "demo" | "real";
  patientName: string | null;
  bed: string | null;
  age: number | null;
  sex: string;
  diagnosis: string | null;
  medicalGroup: string | null;
  snapshotHour: number;
  snapshotTime: string;
  /** 时间文案格式化（演示相对小时 / 真实绝对时间） */
  formatHour: (hour: number) => string;
  latest: Partial<Record<MetricCode, number | null>>;
  series: Partial<Record<MetricCode, { hour: number; value: number }[]>>;
  sofa: {
    total: number; complete: boolean;
    subScores: { organ: string; label: string; score: number | null;
      basis: string; missing: boolean; partial: boolean }[];
    missingOrgans: string[]; partialOrgans: string[];
  };
  qsofa: { total: number; complete: boolean;
    items: { label: string; hit: boolean | null; basis: string }[] };
  sepsis: { triggered: boolean; level: RiskLevel; reasons: string[]; missing: string[] };
  infectionPaired: boolean;
  suspectedInfectionHour: number | null;
  earlyWarning: { level: RiskLevel;
    signals: { label: string; evidence: string }[]; disclaimer: string };
  risk: RiskLevel;
  riskReasons: string[];
  labs: LabItem[];
  medications: { name: string; category: string; dose: string; source: string }[];
  alerts: { title: string; level: RiskLevel; status: string; time: string;
    evidenceReason: string }[];
  backendAssessment: {
    sepsis: boolean | null; ruleVersion: string | null;
    assessedAt: string | null; evidence: string[];
  } | null;
  unavailable: string[];
}

const PROVENANCE = "规则生成，待人工审核" as const;

function val(input: AiWorkspaceInput, code: MetricCode): string {
  const meta = METRICS[code];
  const value = input.latest[code];
  return value === null || value === undefined
    ? `${meta.label} 缺失`
    : `${meta.label} ${value.toFixed(meta.decimals)} ${meta.unit}`.trim();
}

function valueAt(
  points: { hour: number; value: number }[] | undefined, hour: number,
): { hour: number; value: number } | null {
  if (!points?.length) return null;
  let best: { hour: number; value: number } | null = null;
  for (const p of points) {
    if (p.hour <= hour) best = p;
    else break;
  }
  return best;
}

function changeLine(
  input: AiWorkspaceInput, code: MetricCode, hoursAgo: number,
): string | null {
  const meta = METRICS[code];
  const now = valueAt(input.series[code], input.snapshotHour);
  const before = valueAt(input.series[code], input.snapshotHour - hoursAgo);
  if (!now || !before || before.hour === now.hour) return null;
  const delta = now.value - before.value;
  const sign = delta > 0 ? "+" : "";
  return `${meta.label} ${before.value.toFixed(meta.decimals)} → ${now.value.toFixed(meta.decimals)} ${meta.unit}`
    + `（${input.formatHour(before.hour)} → ${input.formatHour(now.hour)}，Δ${sign}${delta.toFixed(meta.decimals)}）`;
}

function section(
  code: string, title: string, lines: string[],
  citations: string[] = [], missing: string[] = [],
): AiSection {
  return { code, title, provenance: PROVENANCE, lines, citations, missing };
}

export function buildAiSections(input: AiWorkspaceInput): AiSection[] {
  const sections: AiSection[] = [];
  const sourceLabel = input.mode === "demo" ? "演示数据" : "真实适配层数据";
  const nowLabel = input.mode === "demo"
    ? `演示截面第 ${input.snapshotHour} 小时`
    : `截面 ${input.snapshotTime}`;

  // 病情摘要
  sections.push(section("summary", "病情摘要", [
    `${input.bed ?? "床位未知"} ${input.patientName ?? "姓名未知"}，${input.age === null ? "年龄未知" : `${input.age} 岁`}，${input.sex}，`
      + `诊断：${input.diagnosis || "未知"}，医疗组：${input.medicalGroup ?? "未知"}。`,
    `当前综合风险${RISK_LABEL[input.risk]}（${input.riskReasons.join("；") || "无额外依据"}）。`,
    `SOFA ${input.sofa.complete ? input.sofa.total : `≥${input.sofa.total}（不完整）`}，qSOFA ${input.qsofa.total}。`,
    input.sepsis.triggered
      ? "脓毒症规则筛查已触发，需床旁复核（规则筛查非诊断）。"
      : "脓毒症规则筛查未触发（不排除感染，须结合临床）。",
  ], [`数据来源：${sourceLabel}，${nowLabel}`],
  [
    ...(input.age === null ? ["年龄缺失"] : []),
    ...(input.medicalGroup === null ? ["医疗组未知"] : []),
    ...input.sofa.missingOrgans.map((o) => `SOFA ${o}项缺失`),
  ]));

  // 24h 变化
  {
    const codes: MetricCode[] = ["hr", "map", "rr", "spo2", "temp", "lactate", "creatinine", "urine"];
    const lines = codes
      .map((c) => changeLine(input, c, 24))
      .filter((x): x is string => x !== null);
    const missing = codes
      .filter((c) => !changeLine(input, c, 24))
      .map((c) => `${METRICS[c].label} 24 小时对比数据不足`);
    sections.push(section("change24h", "24 小时变化",
      lines.length ? lines : ["24 小时对比数据不足，无法生成变化摘要（不编造趋势）。"],
      [`对比窗：${input.formatHour(Math.max(0, input.snapshotHour - 24))} → ${input.formatHour(input.snapshotHour)}，来源：${sourceLabel}`],
      missing));
  }

  // 生命体征分析
  {
    const codes: MetricCode[] = ["hr", "sbp", "map", "rr", "spo2", "temp", "gcs"];
    const abnormal = codes.filter((c) => {
      const v = input.latest[c];
      return v !== null && v !== undefined && isAbnormal(v, METRICS[c].ref);
    });
    const missing = codes
      .filter((c) => input.latest[c] === null || input.latest[c] === undefined)
      .map((c) => `${METRICS[c].label}缺失`);
    sections.push(section("vitals", "生命体征分析", [
      codes.map((c) => val(input, c)).join("；") + "。",
      abnormal.length
        ? `异常项：${abnormal.map((c) => METRICS[c].label).join("、")}（按参考范围判定，须结合个体基线人工复核）。`
        : missing.length
          ? "已知生命体征未见参考范围外异常，但有缺失项，不能判定为全部正常。"
          : "生命体征均在参考范围内。",
      ...input.earlyWarning.signals.map((s) => `趋势信号：${s.label}——${s.evidence}。`),
    ], [`截面：${nowLabel}，来源：${sourceLabel}；${input.earlyWarning.disclaimer}`], missing));
  }

  // 检验分析
  {
    const abnormalLabs = input.labs.filter((lab) => {
      const latest = labLatest(lab);
      return latest !== null && isAbnormal(latest.value, lab.ref);
    });
    const missingLabs = input.labs.filter((lab) => labLatest(lab) === null);
    const lines = abnormalLabs.slice(0, 12).map((lab) => {
      const latest = labLatest(lab)!;
      return `${lab.label} ${latest.value.toFixed(lab.decimals)} ${lab.unit}`
        + `（参考 ${lab.ref ? `${lab.ref[0]}–${lab.ref[1]}` : "无"}，${input.formatHour(latest.hour)}）异常。`;
    });
    sections.push(section("labs", "检验分析",
      lines.length ? lines : ["已知检验未见参考范围外异常（缺失项见下，不判定为正常）。"],
      [`检验来源：${input.mode === "demo" ? "演示派生" : "真实观测"}`],
      [
        ...missingLabs.map((l) => `${l.label}缺失`),
        ...(input.mode === "real" ? input.unavailable.filter((u) => u.includes("检验")) : []),
      ]));
  }

  // SOFA 解释
  sections.push(section("sofa", "SOFA 解释", [
    `SOFA 总分 ${input.sofa.complete ? input.sofa.total : `≥${input.sofa.total}（数据不完整，总分为下限）`} / 24。`,
    ...input.sofa.subScores.map((s) =>
      `${s.label}系统 ${s.score === null ? "缺失未计分（不算正常）" : `${s.partial ? "≥" : ""}${s.score}/4`}：${s.basis}。`),
    `qSOFA ${input.qsofa.total}/3：${input.qsofa.items.map((i) => `${i.label}${i.hit === null ? "未知（数据缺失）" : i.hit ? "阳性" : "阴性"}（${i.basis}）`).join("；")}。`,
  ], [`评分窗与配对口径见临床规则文档；来源：${sourceLabel}`],
  [
    ...input.sofa.missingOrgans.map((o) => `${o}项缺失`),
    ...input.sofa.partialOrgans.map((o) => `${o}项不完整`),
  ]));

  // 脓毒症解释
  {
    const lines: string[] = [];
    const missing = [...input.sepsis.missing];
    if (input.mode === "real") {
      if (input.backendAssessment) {
        lines.push(input.backendAssessment.sepsis === true
          ? "后端评估触发，需床旁复核。"
          : input.backendAssessment.sepsis === false
            ? "后端评估未触发。"
            : "后端评估不可用或数据不足。");
        lines.push(...input.backendAssessment.evidence.map((e) => `后端证据：${e}。`));
        if (input.backendAssessment.ruleVersion) {
          lines.push("后端规则版本已记录。");
        }
      } else {
        lines.push("真实模式后端评估未取得，正式判定不可用；以下本地规则仅作参考。");
        missing.push("后端脓毒症评估");
      }
    }
    lines.push(...input.sepsis.reasons.map((r) => `本地规则证据：${r}。`));
    lines.push(input.infectionPaired
      ? `疑似感染已配对（培养+抗生素），事件时刻 ${input.suspectedInfectionHour === null ? "未知" : input.formatHour(input.suspectedInfectionHour)}。`
      : input.suspectedInfectionHour !== null
        ? "感染弱信号（培养/抗生素未配对），不作为脓毒症触发依据。"
        : "评估窗内无疑似感染事件记录。");
    sections.push(section("sepsis", "脓毒症解释", lines,
      [`规则筛查非诊断；来源：${sourceLabel}`], missing));
  }

  // SBAR（R 只写人工复核事项，不自动医嘱）
  sections.push(section("sbar", "交班草稿", [
    `现状：${input.bed ?? "床位未知"} ${input.patientName ?? "姓名未知"}，${input.diagnosis || "诊断未知"}，综合风险${RISK_LABEL[input.risk]}，SOFA ${input.sofa.complete ? input.sofa.total : `≥${input.sofa.total}`}。`,
    `背景：${input.medicalGroup ?? "医疗组未知"}；${input.infectionPaired ? "疑似感染已配对" : "无配对疑似感染事件"}；在用药 ${input.medications.length} 项（${input.medications.slice(0, 5).map((m) => m.name).join("、") || "无记录"}）。`,
    `评估：${val(input, "map")}，${val(input, "lactate")}，${val(input, "spo2")}，${val(input, "urine")}；趋势信号 ${input.earlyWarning.signals.length} 条。`,
    "建议：请责任医护人工复核上述异常与缺失项后决定处置；本草稿不生成医嘱、不替代临床判断。",
  ], [`草稿生成依据：${nowLabel} 截面数据，来源：${sourceLabel}`],
  input.sofa.missingOrgans.map((o) => `SOFA ${o}项缺失，交班须注明`)));

  // 预警分析
  {
    const pending = input.alerts.filter((a) => a.status === "pending");
    sections.push(section("alerts", "预警分析", [
      input.alerts.length
        ? `该患者预警共 ${input.alerts.length} 条，待签收 ${pending.length} 条。`
        : "该患者暂无预警记录（无预警不等于无风险，须结合趋势信号）。",
      ...input.alerts.slice(0, 5).map((a) =>
        `${a.title}（${RISK_LABEL[a.level]}，状态 ${{ pending: "未处理", acknowledged: "已确认", ignored: "已忽略", resolved: "已处置" }[a.status] ?? "未知"}，触发 ${a.time ? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(a.time)) : "时间未知"}）：${a.evidenceReason || "证据缺失"}。`),
    ], ["预警来源：本地规则生成/后端回写状态（见预警中心）"], []));
  }

  return sections;
}

/** 数据查询入口（跳转既有页面，不在 AI 页重造查询） */
export const AI_QUERY_ENTRIES: { label: string; href: (patientId: string) => string; note: string }[] = [
  { label: "患者工作台", href: (id) => `/patients/${id}`, note: "15 页签全量数据" },
  { label: "多参数监护", href: (id) => `/monitor?patient=${id}`, note: "生命体征与监护参数趋势" },
  { label: "检验检查", href: (id) => `/labs?patient=${id}`, note: "检验分类与异常标记" },
  { label: "器官评估", href: (id) => `/organ?patient=${id}`, note: "SOFA 六器官子分" },
  { label: "脓毒症专科", href: (id) => `/sepsis?patient=${id}`, note: "感染时间轴与 Bundle" },
  { label: "风险预测", href: (id) => `/risk?patient=${id}`, note: "七任务趋势规则信号" },
  { label: "时间轴回放", href: (id) => `/timeline?patient=${id}`, note: "统一事件时间轴" },
  { label: "预警中心", href: (id) => `/alerts?patientId=${id}`, note: "该患者预警处置" },
];

/** LLM 问答上下文摘要（结构化、无密钥；由调用方组装后经 AgentClient 发送） */
export function buildAgentContext(input: AiWorkspaceInput): Record<string, unknown> {
  return {
    mode: input.mode,
    bed: input.bed,
    diagnosis: input.diagnosis,
    snapshotHour: input.snapshotHour,
    snapshotTime: input.snapshotTime,
    risk: input.risk,
    sofa: { total: input.sofa.total, complete: input.sofa.complete },
    qsofa: input.qsofa.total,
    sepsisTriggered: input.sepsis.triggered,
    latest: Object.fromEntries(
      Object.entries(input.latest).filter(([, v]) => v !== null && v !== undefined),
    ),
    earlyWarningSignals: input.earlyWarning.signals.map((s) => s.evidence),
    missing: [
      ...input.sofa.missingOrgans,
      ...input.sepsis.missing,
    ],
  };
}
