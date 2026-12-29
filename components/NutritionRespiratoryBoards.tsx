"use client";

/**
 * 营养支持 / 呼吸治疗两页（深入临床版）。
 * 首屏核心核查 + 折叠趋势/记录，页面不做太长；缺失明示未知，
 * DEMO 派生标演示，真实模式未接入如实显示，不编造。
 */
import Link from "next/link";
import { PatientEmptyState } from "./EmptyState";
import { PatientPicker, formatDateTime } from "./clinical-panels";
import { AiDraftBlock, AiQueryBlock } from "./AiFeaturesPanel";
import type { SelectedBundle } from "@/lib/platform-data";
import type { LabItem, Point } from "@/lib/workspace-data";
import {
  demoAirway, demoNutrition, demoNutritionDetail, demoVapRecorded, demoVentSeries,
  mechanicalPowerEstimate, pfGrade, fmtNum, nutritionTargets,
  airwayChecks, nrs2002, nutritionChecks, refeedingCheck,
  cumulativeGap, dosingWeight, enReadinessChecks, intolerancePathwayChecks,
  nonNutritionalKcal, nutritionQcSummary, pnDecisionCheck, refeedingRiskCheck,
  specialPopulationChecks, nutritionCalcRows, respiratoryCalcRows, electrolytesLowFlag,
  respiratoryProcessSteps, demoHeightCm, demoRespExtras,
  sbtScreen,
  REAL_AIRWAY_MISSING, REAL_NUTRITION_DETAIL,
  type CalcRow, type CheckLevel, type RuleCheck,
} from "@/lib/nutrition-respiratory";

// 状态色克制：正常退后为灰，待复核橙、异常深橙；红只留 SpO₂<90 等危急值
const LEVEL_STYLE: Record<CheckLevel, string> = {
  ok: "text-host-muted", warn: "text-[#92580a] font-semibold",
  danger: "text-[#c2410c] font-semibold", unknown: "text-host-muted",
};
const LEVEL_LABEL: Record<CheckLevel, string> = {
  ok: "正常", warn: "待复核", danger: "异常", unknown: "未知",
};
const worstLevel = (checks: RuleCheck[]): CheckLevel =>
  checks.some((c) => c.level === "danger") ? "danger"
  : checks.some((c) => c.level === "warn") ? "warn"
  : checks.some((c) => c.level === "unknown") ? "unknown" : "ok";

function CheckList({ checks }: { checks: RuleCheck[] }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
      <table className="data-table" style={{ tableLayout: "fixed" }}>
        <colgroup><col style={{ width: 168 }} /><col style={{ width: 84 }} /><col /></colgroup>
        <thead><tr><th>核查项</th><th>状态</th><th>依据</th></tr></thead>
        <tbody>
          {checks.map((c) => (
            <tr key={c.label}>
              <td className="font-semibold whitespace-nowrap">{c.label}</td>
              <td className={`whitespace-nowrap ${LEVEL_STYLE[c.level]}`}>{LEVEL_LABEL[c.level]}</td>
              <td>{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 次要区块折叠：默认收起，标题右侧给状态徽标，开合指示由 globals .fold 提供。 */
function Fold({ title, badge, children, open }: {
  title: string; badge?: { text: string; level: CheckLevel };
  children: React.ReactNode; open?: boolean;
}) {
  return (
    <details className="panel fold" open={open}>
      <summary className="panel-title cursor-pointer">
        {title}
        <span className={`ml-auto text-[13px] ${badge ? LEVEL_STYLE[badge.level] : ""}`}>
          {badge?.text ?? ""}
        </span>
      </summary>
      <div className="px-4 py-3">{children}</div>
    </details>
  );
}

function SubHead({ children }: { children: React.ReactNode }) {
  return <h3 className="pb-1 pt-3 text-[13px] font-semibold first:pt-0">{children}</h3>;
}

/** 计算口径表：公式 + 本患者代入 + 结果 + 指南来源，缺失不代入。 */
function CalcTable({ rows }: { rows: CalcRow[] }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
      <table className="data-table calc-table" style={{ tableLayout: "fixed", minWidth: 640 }}>
        <colgroup>
          <col style={{ width: "13%" }} /><col style={{ width: "31%" }} />
          <col style={{ width: "27%" }} /><col style={{ width: "15%" }} />
          <col style={{ width: "14%" }} />
        </colgroup>
        <thead><tr><th>项目</th><th>公式</th><th>代入数值</th><th>结果</th><th>指南来源</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.item}>
              <td className="font-semibold">{r.item}</td>
              <td>{r.formula}</td>
              <td className="tabular-nums">{r.substitution}</td>
              <td className="font-semibold tabular-nums">{r.result}</td>
              <td className="text-[12px] text-host-muted">{r.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 轻量趋势线：参考带 + 最新值；无数据明示缺失，不画假线。 */
function MiniTrend({ label, unit, points, refRange, decimals = 1 }: {
  label: string; unit: string; points: Point[];
  refRange?: [number, number] | null; decimals?: number;
}) {
  const pts = points.filter((p) => Number.isFinite(p.value));
  if (pts.length < 2) {
    return (
      <div className="border border-dashed border-host-border bg-host-row px-3 py-2 text-[13px] text-host-muted">
        {label}：数据缺失（未接入）
      </div>
    );
  }
  const w = 260, h = 64, pad = 6;
  const vals = pts.map((p) => p.value);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (refRange) { min = Math.min(min, refRange[0]); max = Math.max(max, refRange[1]); }
  const span = max - min || 1; min -= span * 0.1; max += span * 0.1;
  const x = (i: number) => pad + (i / (pts.length - 1)) * (w - pad * 2);
  const y = (v: number) => pad + (1 - (v - min) / (max - min)) * (h - pad * 2);
  const last = pts[pts.length - 1].value;
  const abnormal = refRange !== null && refRange !== undefined
    && (last < refRange[0] || last > refRange[1]);
  return (
    <figure className="m-0 border border-host-border px-3 py-2">
      <figcaption className="flex items-baseline justify-between text-[13px]">
        <span className="font-semibold">{label}<span className="ml-1 font-normal text-host-muted">{unit}</span></span>
        <span className={`font-semibold tabular-nums ${abnormal ? "text-[#92580a]" : ""}`}>
          {last.toFixed(decimals)}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`${label}趋势`}>
        {refRange && (
          <rect x={pad} width={w - pad * 2} y={y(refRange[1])}
            height={Math.max(1, y(refRange[0]) - y(refRange[1]))} fill="#e8f1fd" />
        )}
        <polyline fill="none" stroke="#1e6fd9" strokeWidth="1.8"
          points={pts.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")} />
        <circle cx={x(pts.length - 1)} cy={y(last)} r="2.6" fill="#1e6fd9" />
      </svg>
      {refRange && <div className="text-[12px] text-host-muted">参考 {refRange[0]}–{refRange[1]}</div>}
    </figure>
  );
}

function lab(labs: LabItem[], code: string): LabItem | undefined {
  return labs.find((l) => l.code === code);
}
function labTrend(labs: LabItem[], code: string, label: string) {
  const item = lab(labs, code);
  return (
    <MiniTrend key={code} label={label} unit={item?.unit ?? ""}
      points={item?.points ?? []} refRange={item?.ref ?? null}
      decimals={item?.decimals ?? 1} />
  );
}

/** 首屏结论条：一行结论 + 对齐的指标格（只放核查表/参数区没有的数，不重复）。 */
function ConclusionPanel({ conclusion, items }: {
  conclusion: string;
  items: { label: string; value: string; level?: CheckLevel }[];
}) {
  return (
    <div className="panel px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-[12px] font-semibold text-host-blue">结论</span>
        <span className="text-[15px] font-semibold">{conclusion}</span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[#e3ecf8] pt-2 sm:grid-cols-3 lg:grid-cols-6">
        {items.map((i) => (
          <div key={i.label}>
            <div className="text-[12px] text-host-muted">{i.label}</div>
            <div className={`text-[15px] font-semibold tabular-nums ${i.level ? LEVEL_STYLE[i.level] : ""}`}>
              {i.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 流程条：当前步蓝底加粗，其余退后；异常步保留橙色字。 */
function FlowStrip({ steps, current }: {
  steps: { label: string; level?: CheckLevel }[]; current: number;
}) {
  return (
    <div className="panel flex flex-wrap items-center gap-x-1.5 gap-y-1 px-4 py-2 text-[13px]">
      <span className="mr-1 font-semibold">管理流程</span>
      {steps.map((s, i) => (
        <span key={s.label} className="flex items-center gap-1.5">
          {i > 0 && <span className="text-host-muted">→</span>}
          <span className={i === current
            ? "rounded bg-[#e8f1fd] px-1.5 py-0.5 font-semibold text-host-blue"
            : s.level === "danger" || s.level === "warn" ? LEVEL_STYLE[s.level] : "text-host-muted"}>
            {s.label}
          </span>
        </span>
      ))}
    </div>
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
        <Link prefetch={false} href={`/patients/${encodeURIComponent(patient.id)}`}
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
  const { overview, detail, workspace, mode } = bundle;
  if (!detail || !workspace) {
    return <PatientEmptyState patientNotFound={bundle.patientNotFound} />;
  }
  const demo = mode === "demo";
  const icuHours = detail.snapshot.hour;
  const det = demo
    ? demoNutritionDetail(detail.patient.id, icuHours, detail.patient.age)
    : { ...REAL_NUTRITION_DETAIL, nrs: { ...REAL_NUTRITION_DETAIL.nrs, age: detail.patient.age } };
  // 电解质/血糖优先取检验序列最新值（演示派生检验 / 真实适配层），无则未知
  const latestLab = (code: string) => {
    const pts = lab(workspace.labs, code)?.points ?? [];
    return pts.length ? pts[pts.length - 1].value : null;
  };
  const sex = detail.patient.sex === "未知" ? null : detail.patient.sex;
  const dosing = dosingWeight(det.base.weightKg, det.heightCm, sex);
  const nonNutri = nonNutritionalKcal(det);
  const input = {
    ...det.base,
    // 与总览/质控同一计重口径：热量校正体重、蛋白理想体重（肥胖时）
    dosingKg: dosing.dosingKg, proteinKg: dosing.proteinKg, nonNutriKcal: nonNutri,
    phosphate: latestLab("phos") ?? det.base.phosphate,
    potassium: latestLab("k") ?? det.base.potassium,
    magnesium: latestLab("mg") ?? det.base.magnesium,
    glucose: latestLab("glu") ?? det.base.glucose,
  };
  const checks = nutritionChecks(input);
  const nrs = nrs2002(det.nrs);
  const phosSeries = lab(workspace.labs, "phos")?.points ?? [];
  const attain = (label: string) => checks.find((c) => c.label === label);
  // 总览逐人检查注入 dosingKg/蛋白理想体重，与详情/质控统一口径
  const withDosing = (item: (typeof overview.items)[number]) => {
    if (!demo) return null;
    const n = demoNutrition(item.patient.id, item.snapshot.hour);
    const dw = dosingWeight(n.weightKg, demoHeightCm(item.patient.id),
      item.patient.sex === "未知" ? null : item.patient.sex);
    return { ...n, dosingKg: dw.dosingKg, proteinKg: dw.proteinKg };
  };
  const rows = overview.items.map((item) => {
    const n = withDosing(item);
    const c = n ? nutritionChecks(n) : [];
    return { item, route: n?.route ?? null, worst: !n ? "未知"
      : c.some((x) => x.level === "danger") ? "异常"
      : c.some((x) => x.level === "warn") ? "待复核" : "正常" };
  });
  const latest = detail.snapshot.latest;
  const active = (types: string[]) => detail.interventions.filter((i) =>
    types.includes(i.type) && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const vaso = active(["norepinephrine", "epinephrine", "dopamine"]);
  const gap = cumulativeGap(det.days);
  const icuDays = icuHours === null ? null : Math.max(1, Math.ceil(icuHours / 24));
  // 肠外时机用未舍入达标率，不从显示文本反解析
  const kcalTarget = nutritionTargets(icuDays);
  const attainPct = kcalTarget && dosing.dosingKg !== null && dosing.dosingKg > 0
    && input.deliveredKcal24 !== null && input.deliveredKcal24 >= 0
    ? (input.deliveredKcal24 / (((kcalTarget.kcal[0] + kcalTarget.kcal[1]) / 2) * dosing.dosingKg)) * 100
    : null;
  const readiness = enReadinessChecks({
    map: latest.map ?? null, lactate: latest.lactate ?? null,
    vasopressorDose: vaso.find((i) => i.type === "norepinephrine")?.dose ?? null,
    onVasopressor: vaso.length ? true
      : demo || detail.supportKnown.vasopressor ? false : null,
  });
  const pnDecision = pnDecisionCheck({
    icuDays, route: input.route, attainmentPct: attainPct,
    nrsScore: nrs.score, parenteralPct: det.parenteralPct,
  });
  const special = specialPopulationChecks({
    age: detail.patient.age, bmi: dosing.bmi, diagnosis: detail.patient.diagnosis,
    pfRatio: latest.pfRatio ?? null, onRrt: active(["rrt"]).length ? true : demo ? false : null,
    creatinineMgDl: latest.creatinine ?? null, bilirubinMgDl: latest.bilirubin ?? null,
  });
  const electrolytesLow = electrolytesLowFlag(
    input.phosphate, input.potassium, input.magnesium);
  const qc = nutritionQcSummary(overview.items.map((item) =>
    demo ? withDosing(item)!
      : { ...input, route: null, startHour: null, weightKg: null,
          dosingKg: null, proteinKg: null, nonNutriKcal: null,
          deliveredKcal24: null, deliveredProtein24: null, intolerance: null }));
  const attention = checks.filter((c) => c.level === "danger" || c.level === "warn");
  const unknownCount = checks.filter((c) => c.level === "unknown").length;
  const kcalAttain = attain("热量达标")?.detail.match(/达标 [\d.]+%/)?.[0];
  const proteinAttain = attain("蛋白达标")?.detail.match(/达标 [\d.]+%/)?.[0];
  const overfeed = attain("总热量过度");
  const conclusion = [
    input.route ? `${input.route}营养` : "营养途径未知",
    kcalAttain ? `热量${kcalAttain}` : "热量达标未知",
    proteinAttain ? `蛋白${proteinAttain}` : "蛋白达标未知",
    overfeed?.level === "warn" ? "总热量过度待复核" : null,
    attention.length ? `${attention.map((c) => c.label).join("、")}待处理` : "核查无异常",
    unknownCount ? `${unknownCount} 项未知` : null,
  ].filter(Boolean).join(" · ");
  const flowSteps = ["筛查评估", "启动门控", "途径选择", "分期递增", "耐受与代谢监测", "肠外时机", "过渡经口"];
  const currentStep = !input.route ? 1
    : attention.some((c) => ["喂养耐受", "再喂养风险", "血糖"].includes(c.label)) ? 4
    : attention.some((c) => c.label.includes("达标") || c.label.includes("过度")) ? 3
    : pnDecision.level === "warn" || pnDecision.level === "danger" ? 5 : 4;
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="营养支持" basePath="/nutrition" />
      <FlowStrip steps={flowSteps.map((label) => ({ label }))} current={currentStep} />
      {!demo && (
        <div className="panel px-4 py-3 text-[13px] text-host-muted">
          营养结构化数据（途径/给予量/耐受/体重）接口未接入，以下均为未知，不编造；检验趋势取适配层已有指标。
        </div>
      )}
      <ConclusionPanel conclusion={conclusion} items={[
        { label: "NRS2002", value: nrs.score === null ? "待核实" : `${nrs.score} 分 · ${nrs.risk}`,
          level: nrs.score === null ? "unknown" : nrs.score >= 3 ? "warn" : "ok" },
        { label: "计重体重", value: dosing.dosingKg === null ? "未知"
            : `${fmtNum(dosing.dosingKg)} kg${det.heightCm === null ? "（暂按实际，待核实）" : ""}`,
          level: det.heightCm === null && dosing.dosingKg !== null ? "unknown" : undefined },
        { label: "肠内速率", value: det.enteralRateMlH === null ? "未知" : `${det.enteralRateMlH} mL/h` },
        { label: "累计热量缺口", value: gap.kcalDeficit === null ? "未知" : `${fmtNum(gap.kcalDeficit)} kcal（有效${gap.kcalDays}天）`,
          level: gap.kcalPct === null ? "unknown" : gap.kcalPct >= 80 ? "ok" : gap.kcalPct >= 60 ? "warn" : "danger" },
        { label: "累计蛋白缺口", value: gap.proteinDeficit === null ? "未知" : `${fmtNum(gap.proteinDeficit)} g（有效${gap.proteinDays}天）`,
          level: gap.proteinPct === null ? "unknown" : gap.proteinPct >= 80 ? "ok" : "warn" },
        { label: "非营养热量", value: nonNutri === null ? "未知" : `${nonNutri} kcal/日`,
          level: nonNutri === null ? "unknown" : nonNutri >= 300 ? "warn" : undefined },
      ]} />
      <div className="space-y-3">
        <AiDraftBlock feature="nutrition-comprehensive" title="AI 综合评估 · 查房前（风险/达标/耐受/代谢四维）"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="一键生成" rows={12} />
        <div className="grid gap-3 lg:grid-cols-2">
          <AiDraftBlock feature="nutrition-todo" title="AI 待办清单 · 今天要确认什么"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成待办" rows={9} />
          <AiQueryBlock feature="nutrition-query" title="问营养 AI"
            patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
            placeholder="如：这个病人今天喂够了吗 / 为什么没达标" />
        </div>
      </div>
      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {detail.patient.name ?? "姓名未知"} · 营养核查
          {demo && <span className="tag-demo">演示派生</span>}
        </h2>
        <CheckList checks={checks} />
        <p className="px-4 pb-3 pt-2 text-[13px] text-host-muted">计重口径：{dosing.basis}</p>
      </section>
      <Fold title="启动门控与肠外营养时机"
        badge={{ text: LEVEL_LABEL[worstLevel([...readiness, pnDecision])],
          level: worstLevel([...readiness, pnDecision]) }}>
        <CheckList checks={[...readiness, pnDecision]} />
        <div className="space-y-3 pt-3">
          <AiDraftBlock feature="nutrition-plan" title="AI 喂养方案核查 · 途径/速率/配方对吗"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成核查" />
          <AiDraftBlock feature="nutrition-transition" title="AI 肠外转肠内过渡评估"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成评估" />
        </div>
      </Fold>
      <Fold title="风险筛查与特殊人群"
        badge={{ text: nrs.score === null ? "待核实" : `NRS2002 ${nrs.score} 分`,
          level: nrs.score === null ? "unknown" : nrs.score >= 3 ? "warn" : "ok" }}>
        <SubHead>NRS2002 要素</SubHead>
        <CheckList checks={nrs.elements} />
        <p className="pt-2 text-[13px] text-host-muted">
          总分 {nrs.score === null ? "要素不全，待核实（不给假分）" : `${nrs.score} 分，${nrs.risk}（≥3 分为有营养风险）`}
          {det.heightCm ? ` · 身高 ${det.heightCm} cm` : ""}
        </p>
        <SubHead>特殊人群要点</SubHead>
        <CheckList checks={special} />
        <div className="pt-3">
          <AiDraftBlock feature="nutrition-special" title="AI 特殊人群营养要点"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成要点" />
        </div>
      </Fold>
      <Fold title="热量 / 蛋白目标与达标趋势">
        {det.days.length === 0
          ? <p className="text-[13px] text-host-muted">给予量未接入，达标趋势未知（不估算）。</p>
          : (
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
              <table className="data-table" style={{ tableLayout: "fixed" }}>
                <thead><tr><th>入科天</th><th>热量目标</th><th>热量给予</th><th>达标</th><th>蛋白目标</th><th>蛋白给予</th><th>达标</th></tr></thead>
                <tbody>
                  {det.days.map((d) => (
                    <tr key={d.day} className="tabular-nums">
                      <td>第{d.day}天</td>
                      <td>{d.kcalTarget ?? "未知"} kcal</td><td>{d.kcalDelivered ?? "未知"} kcal</td>
                      <td>{d.kcalTarget !== null && d.kcalTarget > 0 && d.kcalDelivered !== null && d.kcalDelivered >= 0 ? `${fmtNum(Math.round(d.kcalDelivered / d.kcalTarget * 1000) / 10)}%` : "未知"}</td>
                      <td>{d.proteinTarget ?? "未知"} g</td><td>{d.proteinDelivered ?? "未知"} g</td>
                      <td>{d.proteinTarget !== null && d.proteinTarget > 0 && d.proteinDelivered !== null && d.proteinDelivered >= 0 ? `${fmtNum(Math.round(d.proteinDelivered / d.proteinTarget * 1000) / 10)}%` : "未知"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <div className="pt-3">
          <AiDraftBlock feature="nutrition-gap" title="AI 达标差距分析 · 为什么没达标"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成分析" rows={10} />
        </div>
      </Fold>
      <Fold title="途径、耐受与中断">
        <SubHead>途径 / 速率 / 中断</SubHead>
        <CheckList checks={[
          { label: "喂养途径", level: input.route ? "ok" : "unknown",
            detail: input.route ? `${input.route}营养${det.formula ? ` · ${det.formula}` : ""}` : "途径未接入" },
          { label: "肠内速率", level: det.enteralRateMlH === null ? "unknown" : "ok",
            detail: det.enteralRateMlH === null ? "速率未接入" : `${det.enteralRateMlH} mL/h 持续泵入` },
          { label: "肠外占比", level: det.parenteralPct === null ? "unknown" : det.parenteralPct > 0 ? "warn" : "ok",
            detail: det.parenteralPct === null ? "未接入" : det.parenteralPct === 0 ? "全肠内" : `热量中肠外约 ${det.parenteralPct}%` },
          { label: "喂养中断", level: det.interruptions === null ? "unknown"
              : det.interruptions.reduce((a, x) => a + x.hours, 0) >= 6 ? "warn" : "ok",
            detail: det.interruptions === null ? "中断记录未接入"
              : det.interruptions.length === 0 ? "近24h无中断记录"
              : det.interruptions.map((x) => `${x.reason} ${x.hours} 小时`).join("；") },
        ]} />
        <SubHead>胃肠耐受记录</SubHead>
        {det.tolerance === null
          ? <p className="text-[13px] text-host-muted">耐受记录未接入，胃残余/腹胀/腹泻/呕吐未知。</p>
          : (
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
              <table className="data-table" style={{ tableLayout: "fixed" }}>
                <thead><tr><th>时点</th><th>胃残余</th><th>腹胀</th><th>腹泻</th><th>呕吐</th></tr></thead>
                <tbody>
                  {det.tolerance.map((t) => (
                    <tr key={t.hourAgo} className="tabular-nums">
                      <td>{t.hourAgo} 小时前</td>
                      <td className={(t.gastricResidualMl ?? 0) > 500 ? "font-semibold text-[#c2410c]" : ""}>
                        {t.gastricResidualMl === null ? "未测" : `${t.gastricResidualMl} mL`}
                      </td>
                      <td>{t.bloating === null ? "未记录" : t.bloating ? "有" : "无"}</td>
                      <td>{t.diarrheaStools === null ? "未记录" : `${t.diarrheaStools} 次`}</td>
                      <td>{t.vomiting === null ? "未记录" : t.vomiting ? "有" : "无"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <SubHead>不耐受处理路径</SubHead>
        <CheckList checks={intolerancePathwayChecks(det.tolerance, det.interruptions)} />
        <div className="space-y-3 pt-3">
          <AiDraftBlock feature="nutrition-intolerance" title="AI 喂养不耐受原因汇总"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成汇总" />
          <AiDraftBlock feature="nutrition-interruption" title="AI 喂养中断预防清单 · 护士床旁"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成清单" />
        </div>
      </Fold>
      <Fold title="代谢监测（再喂养 / 血糖 / 蛋白）">
        <CheckList checks={[refeedingRiskCheck(det.nrs, electrolytesLow), refeedingCheck(phosSeries)]} />
        <div className="grid gap-3 pt-3 sm:grid-cols-2 lg:grid-cols-3">
          {labTrend(workspace.labs, "phos", "血磷")}
          {labTrend(workspace.labs, "k", "钾")}
          {labTrend(workspace.labs, "mg", "镁")}
          {labTrend(workspace.labs, "glu", "血糖")}
          {labTrend(workspace.labs, "alb", "白蛋白")}
          {labTrend(workspace.labs, "prealb", "前白蛋白")}
        </div>
        <p className="pt-2 text-[13px] text-host-muted">白蛋白受炎症与液体分布影响，不单独作营养判定。</p>
        <div className="space-y-3 pt-3">
          <AiDraftBlock feature="nutrition-refeeding" title="AI 再喂养风险综合评估"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成评估" />
          <AiDraftBlock feature="nutrition-glucose" title="AI 血糖波动与喂养关联"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成汇总" />
        </div>
      </Fold>
      <Fold title="计算口径（公式与代入数值）">
        <CalcTable rows={nutritionCalcRows({
          sex, weightKg: input.weightKg, heightCm: det.heightCm, icuDays,
          deliveredKcal24: input.deliveredKcal24, deliveredProtein24: input.deliveredProtein24,
          days: det.days, propofolMlH: det.propofolMlH, dextroseG24: det.dextroseG24,
          citrateMmol24: det.citrateMmol24, nrs: det.nrs,
          mnutric: { age: detail.patient.age, apache2: det.mnutric.apache2,
            sofa: detail.snapshot.sofa.complete ? detail.snapshot.sofa.total : null,
            comorbidities: det.mnutric.comorbidities, preIcuDays: det.mnutric.preIcuDays },
          phosphateSeries: phosSeries,
        })} />
        <p className="pt-2 text-[13px] text-host-muted">
          {demo ? "演示数据代入，数值随演示患者变化。" : "真实模式缺失项不代入、不估算。"}
          目标为体重法估算，间接测热未接入。
        </p>
      </Fold>
      <Fold title="全科营养概览与质控">
        <div className="flex flex-wrap gap-x-8 gap-y-2 pb-3">
          {[
            ["48小时内启动", qc.startedWithin48Pct], ["热量达标≥80%", qc.attainment80Pct],
            ["不耐受发生", qc.intolerancePct], ["含肠外营养", qc.parenteralPct],
          ].map(([label, v]) => (
            <div key={label as string}>
              <div className="text-[12px] text-host-muted">{label}</div>
              <div className="text-[15px] font-semibold tabular-nums">{v === null ? "未知" : `${v}%`}</div>
            </div>
          ))}
          <div className="text-[12px] text-host-muted self-end">分母只含可判定患者{!demo && "，真实模式营养结构化数据未接入故未知"}</div>
        </div>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
          <table className="data-table" style={{ tableLayout: "fixed" }}>
            <thead><tr><th>床位 / 患者</th><th>途径</th><th>核查</th></tr></thead>
            <tbody>
              {rows.map(({ item, route, worst }) => (
                <tr key={item.patient.id} className={item.patient.id === detail.patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link prefetch={false} href={`/nutrition?patient=${encodeURIComponent(item.patient.id)}`}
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
      </Fold>
      <Fold title="AI 查房与质控（查房要点 / 异常提示 / 全科巡查）">
        <div className="space-y-3">
          <AiDraftBlock feature="nutrition-rounds" title="AI 营养查房要点"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="一键生成" rows={10} />
          <AiDraftBlock feature="nutrition-anomaly" title="AI 异常变化提示 · 趋势突变核查"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成提示" />
          <AiDraftBlock feature="nutrition-patrol" title="AI 全科营养巡查 · 按风险排序"
            demo={demo} buttonLabel="生成巡查清单" rows={10} />
        </div>
      </Fold>
      <AiDraftBlock feature="nutrition-handover" title="AI 营养交班段落 · 可并入交班"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成交班段" rows={8} />
    </div>
  );
}

const parseNum = (params: { label: string; value: string }[], label: string) => {
  const hit = params.find((p) => p.label === label);
  const m = hit?.value.match(/-?[\d.]+/);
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
      && (i.endHour === null || i.endHour >= detail.snapshot.hour))
      ? true : demo || detail.supportKnown.vasopressor ? false : null,
  };
  const sbt = sbtScreen(input);
  const airway = demo ? demoAirway(detail.patient.id, Boolean(ventilated)) : REAL_AIRWAY_MISSING;
  const hgbPts = lab(workspace.labs, "hgb")?.points ?? [];
  // 通气参数序列：FiO₂/氧合取真实序列，PEEP/潮气量/平台压/驱动压演示派生
  const fio2Pts = detail.series.fio2 ?? [];
  const pfPts = detail.series.pfRatio ?? [];
  const hours = [...new Set([...fio2Pts, ...pfPts].map((p) => p.hour))].sort((a, b) => a - b);
  const at = (pts: Point[], hour: number) => {
    let v: number | null = null;
    for (const p of pts) { if (p.hour <= hour) v = p.value; else break; }
    return v;
  };
  const ventSeries = demo && ventilated
    ? demoVentSeries(detail.patient.id, hours.map((hour) => ({
      hour, fio2: at(fio2Pts, hour), pfRatio: at(pfPts, hour),
    })))
    : [];
  const trend = (label: string, unit: string, pick: (v: (typeof ventSeries)[number]) => number | null,
    refRange: [number, number] | null, decimals = 0) => (
    <MiniTrend label={label} unit={unit} refRange={refRange} decimals={decimals}
      points={ventSeries.flatMap((v) => {
        const value = pick(v);
        return value === null ? [] : [{ hour: v.hour, value }];
      })} />
  );
  const lastVent = ventSeries[ventSeries.length - 1];
  const sex = detail.patient.sex === "未知" ? null : detail.patient.sex;
  const heightCm = demo ? demoHeightCm(detail.patient.id) : null;
  const vtMl = (demo ? parseNum(workspace.vent.params, "潮气量") : null) ?? lastVent?.vtMl ?? null;
  const extras = demo ? demoRespExtras(detail.patient.id, Boolean(ventilated), input.pfRatio)
    : { onNeuromuscularBlockade: null, sedationInterruptionToday: null,
        cuffLeakTest: null, postExtubationSupport: null };
  const sbtFullInput = {
    ...input,
    gcs: latest.gcs ?? null, temp: latest.temp ?? null,
    hgb: hgbPts.length ? hgbPts[hgbPts.length - 1].value : null,
    cough: demo && ventilated ? (airway.suctionPerDay !== null && airway.suctionPerDay >= 10 ? "弱" as const : "强" as const) : null,
    secretions: demo && ventilated ? ((airway.suctionPerDay ?? 0) >= 8 ? "多" as const : "少" as const) : null,
  };
  const processSteps = respiratoryProcessSteps(sbtFullInput, {
    age: detail.patient.age, sex, heightCm, vtMl,
    pplat: lastVent?.pplat ?? null,
    ...extras,
    vapRecorded: demo ? demoVapRecorded(detail.patient.id) : null,
    fluidBalance24: workspace.fluidTotals.balance24,
  });
  const pao2Pts = lab(workspace.labs, "pao2")?.points ?? [];
  const currentStepIdx = processSteps.findIndex((x) => x.level === "danger" || x.level === "warn");
  const currentStep = currentStepIdx >= 0 ? currentStepIdx : 4;
  const pfG = pfGrade(input.pfRatio); // 柏林分级 ≤100重/≤200中/≤300轻，与流程一致
  const respConclusion = [
    workspace.vent.mode.replace(/（.*?）/g, ""),
    !pfG ? "氧合指数缺失" : `氧合指数 ${fmtNum(input.pfRatio!)}（${pfG.label}）`,
    `脱机初筛${sbt.status}`,
    `当前关注：${processSteps[currentStep].step}`,
  ].join(" · ");
  // 有峰压字段则用峰压算完整机械功；无峰压只给弹性分量下限估算并明示低估
  const ppeak = parseNum(workspace.vent.params, "气道峰压")
    ?? parseNum(workspace.vent.params, "峰压") ?? lastVent?.ppeak ?? null;
  const mp = mechanicalPowerEstimate(input.rr, lastVent?.vtMl ?? null,
    lastVent?.pplat ?? null, lastVent?.driving ?? null, ppeak);
  const rows = overview.items.map((item) => ({
    item,
    fio2: item.snapshot.latest.fio2 ?? null,
    pf: item.snapshot.latest.pfRatio ?? null,
    spo2: item.snapshot.latest.spo2 ?? null,
  }));
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="呼吸治疗" basePath="/respiratory" />
      <FlowStrip steps={processSteps.map((st) => ({ label: st.step, level: st.level }))}
        current={currentStep} />
      <ConclusionPanel conclusion={respConclusion} items={[
        { label: "氧合指数", value: !pfG ? "缺失" : `${fmtNum(input.pfRatio!)} mmHg`,
          level: pfG?.level ?? "unknown" },
        { label: "脱机初筛", value: sbt.status,
          level: sbt.status === "可进入初筛" ? "ok" : sbt.status === "暂不适合" ? "warn" : "unknown" },
        { label: "VAP 预防", value: LEVEL_LABEL[processSteps[8].level], level: processSteps[8].level },
        { label: "再插管风险", value: LEVEL_LABEL[processSteps[7].level], level: processSteps[7].level },
        { label: "已通气", value: input.ventHours === null ? "未知" : `${Math.round(input.ventHours)} 小时` },
        { label: mp?.kind === "full" ? "机械功估算" : "机械功下限估算",
          value: mp === null ? "未接入" : mp.kind === "full" ? `${mp.value} J/min` : `≥${mp.value} J/min（低估）`,
          level: mp === null ? "unknown" : undefined },
      ]} />
      <div className="space-y-3">
        <AiDraftBlock feature="respiratory-comprehensive" title="AI 综合评估 · 查房前（氧合/通气/脱机/VAP 四维）"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="一键生成" rows={12} />
        <div className="grid gap-3 lg:grid-cols-2">
          <AiDraftBlock feature="respiratory-todo" title="AI 待办清单 · 今天要确认什么"
          patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
          buttonLabel="生成待办" rows={9} />
          <AiQueryBlock feature="respiratory-query" title="问呼吸 AI"
            patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
            placeholder="如：这个病人能不能脱机 / 拔管风险在哪" />
        </div>
      </div>
      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {detail.patient.name ?? "姓名未知"} · 通气参数
          {demo && <span className="tag-demo">演示派生</span>}
        </h2>
        <div className="px-4 pb-3 pt-2">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
            {workspace.vent.params.map((p) => (
              <div key={p.label}>
                <div className="text-[12px] text-host-muted">{p.label}</div>
                <div className="text-[15px] font-semibold tabular-nums">{p.value}</div>
              </div>
            ))}
            {lastVent && <>
              <div><div className="text-[12px] text-host-muted">平台压</div>
                <div className="text-[15px] font-semibold tabular-nums">{lastVent.pplat} cmH₂O</div></div>
              <div><div className="text-[12px] text-host-muted">驱动压</div>
                <div className={`text-[15px] font-semibold tabular-nums ${lastVent.driving !== null && lastVent.driving > 15 ? LEVEL_STYLE.warn : ""}`}>{lastVent.driving} cmH₂O</div></div>
            </>}
          </div>
          <p className="pt-2 text-[12px] text-host-muted">{workspace.vent.note}</p>
        </div>
      </section>
      {processSteps.map((st, i) => (
        <Fold key={st.step} title={`${i + 1}. ${st.step}`}
          badge={{ text: LEVEL_LABEL[st.level], level: st.level }}
          open={i === currentStep && currentStepIdx >= 0}>
          <CheckList checks={st.checks} />
          {st.step === "通气启动与肺保护" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-vent-check" title="AI 通气参数合理性核查 · 肺保护逐项"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成核查" />
            </div>
          )}
          {st.step === "氧合目标与 PEEP/FiO₂" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-oxygenation" title="AI 氧合恶化归因 · 为什么氧合变差"
                patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
                buttonLabel="生成归因" />
            </div>
          )}
          {st.step === "俯卧位/肌松指征" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-sedation" title="AI 镇静与通气协同核查"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成核查" />
            </div>
          )}
          {st.step === "每日镇静中断与脱机筛查" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-daily-screen" title="AI 每日脱机筛查解读 · 呼吸治疗师"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成解读" />
            </div>
          )}
          {st.step === "SBT 实施与失败标准" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-weaning" title="AI 脱机就绪度解读 · 能不能脱机"
                patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
                buttonLabel="生成解读" />
            </div>
          )}
          {st.step === "拔管后支持" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-extubation" title="AI 拔管后支持方案要点 · 拔管风险在哪"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成要点" />
            </div>
          )}
          {st.step === "VAP 预防全程" && (
            <div className="space-y-3 pt-3">
              <AiDraftBlock feature="respiratory-vap" title="AI VAP 风险综合评估"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成评估" />
              <AiDraftBlock feature="respiratory-secretion" title="AI 气道分泌物与感染信号汇总"
              patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
              buttonLabel="生成汇总" />
            </div>
          )}
        </Fold>
      ))}
      <Fold title="趋势（通气 / 氧合 / 血气）">
        <SubHead>通气参数与氧合</SubHead>
        {ventSeries.length === 0
          ? <p className="text-[13px] text-host-muted">
              呼吸机参数（PEEP/潮气量/平台压/驱动压）接口未接入；FiO₂ 与氧合指数见下方趋势。
            </p>
          : null}
        <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-3">
          <MiniTrend label="FiO₂" unit="%" points={fio2Pts} refRange={[21, 60]} decimals={0} />
          <MiniTrend label="氧合指数" unit="mmHg" points={pfPts} refRange={[300, 500]} decimals={0} />
          {trend("PEEP", "cmH₂O", (v) => v.peep, [5, 10])}
          {trend("潮气量", "mL", (v) => v.vtMl, [360, 480])}
          {trend("平台压", "cmH₂O", (v) => v.pplat, [0, 30])}
          {trend("驱动压", "cmH₂O", (v) => v.driving, [0, 15])}
        </div>
        <SubHead>血气</SubHead>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {labTrend(workspace.labs, "ph", "酸碱度")}
          {labTrend(workspace.labs, "pao2", "PaO₂")}
          {labTrend(workspace.labs, "paco2", "PaCO₂")}
          {labTrend(workspace.labs, "hco3", "HCO₃⁻")}
          {labTrend(workspace.labs, "be", "碱剩余")}
          <MiniTrend label="乳酸" unit="mmol/L" points={detail.series.lactate ?? []}
            refRange={[0.5, 2]} decimals={1} />
        </div>
      </Fold>
      <Fold title="计算口径（公式与代入数值）">
        <CalcTable rows={respiratoryCalcRows({
          sex, heightCm, ventilated, vtMl,
          pplat: lastVent?.pplat ?? null, ppeak, peep: input.peep,
          fio2: input.fio2, pao2: pao2Pts.length ? pao2Pts[pao2Pts.length - 1].value : null,
          pfRatio: input.pfRatio, rr: input.rr, sbt: sbtFullInput,
          vapRecorded: demo ? demoVapRecorded(detail.patient.id) : null,
        })} />
        <p className="pt-2 text-[13px] text-host-muted">
          {demo ? "演示数据代入（身高/通气参数为演示派生）。" : "真实模式身高与呼吸机参数未接入，缺失项不代入。"}
        </p>
      </Fold>
      <Fold title="气道管理">
        <CheckList checks={airwayChecks(airway)} />
      </Fold>
      <Fold title="全科氧合概览">
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="数据表，可横向滚动">
          <table className="data-table" style={{ tableLayout: "fixed" }}>
            <thead><tr><th>床位 / 患者</th><th>FiO₂</th><th>氧合指数</th><th>SpO₂</th></tr></thead>
            <tbody>
              {rows.map(({ item, fio2, pf, spo2 }) => (
                <tr key={item.patient.id} className={item.patient.id === detail.patient.id ? "bg-[#e8f1fd]" : ""}>
                  <td>
                    <Link prefetch={false} href={`/respiratory?patient=${encodeURIComponent(item.patient.id)}`}
                      className="font-semibold text-host-blue hover:underline">
                      {item.stay.bed ?? "床位未知"} {item.patient.name ?? "姓名未知"}
                    </Link>
                  </td>
                  <td className="tabular-nums">{fio2 === null || fio2 < 21 || fio2 > 100 ? "缺失" : `${fmtNum(fio2)}%`}</td>
                  <td className={`tabular-nums ${pf !== null && pf > 0 && pf <= 100 ? "font-semibold text-risk-high" : pf !== null && pf > 0 && pf <= 300 ? "font-semibold text-[#92580a]" : ""}`}>
                    {pf === null || pf <= 0 ? "缺失" : fmtNum(pf)}
                  </td>
                  <td className={`tabular-nums ${spo2 !== null && spo2 < 90 ? "font-semibold text-risk-high" : ""}`}>
                    {spo2 === null || spo2 < 0 || spo2 > 100 ? "缺失" : `${fmtNum(spo2)}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Fold>
      <Fold title="AI 质控复盘（异常提示 / 全科巡查）">
        <div className="space-y-3">
          <AiDraftBlock feature="respiratory-anomaly" title="AI 异常变化提示 · 趋势突变核查"
          patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
          buttonLabel="生成提示" />
          <AiDraftBlock feature="respiratory-patrol" title="AI 全科呼吸巡查 · 按风险排序"
            demo={demo} buttonLabel="生成巡查清单" rows={10} />
        </div>
      </Fold>
      <AiDraftBlock feature="respiratory-handover" title="AI 呼吸交班段落 · 可并入交班"
      patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
      buttonLabel="生成交班段" rows={8} />
    </div>
  );
}
