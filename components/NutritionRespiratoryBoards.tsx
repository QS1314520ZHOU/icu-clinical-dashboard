"use client";

/**
 * 营养支持 / 呼吸治疗两页（深入临床版）。
 * 首屏核心核查 + 折叠趋势/记录，页面不做太长；缺失明示未知，
 * DEMO 派生标演示，真实模式未接入如实显示，不编造。
 */
import Link from "next/link";
import { PatientEmptyState } from "./EmptyState";
import { PatientPicker, formatDateTime } from "./clinical-panels";
import { AiDraftBlock } from "./AiFeaturesPanel";
import type { SelectedBundle } from "@/lib/platform-data";
import type { LabItem, Point } from "@/lib/workspace-data";
import {
  demoAirway, demoNutrition, demoNutritionDetail, demoVapRecorded, demoVentSeries, mechanicalPower,
  airwayChecks, nrs2002, nutritionChecks, refeedingCheck,
  cumulativeGap, dosingWeight, enReadinessChecks, intolerancePathwayChecks,
  nonNutritionalKcal, nutritionQcSummary, pnDecisionCheck, refeedingRiskCheck,
  specialPopulationChecks, nutritionCalcRows, respiratoryCalcRows,
  respiratoryProcessSteps, demoHeightCm, demoRespExtras,
  sbtScreen,
  REAL_AIRWAY_MISSING, REAL_NUTRITION_DETAIL,
  type CalcRow, type CheckLevel, type RuleCheck,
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
    <div className="overflow-x-auto">
      <table className="data-table">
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

function Fold({ title, demo, children, open }: {
  title: string; demo?: boolean; children: React.ReactNode; open?: boolean;
}) {
  return (
    <details className="panel" open={open}>
      <summary className="panel-title cursor-pointer list-none">
        {title}{demo && <span className="tag-demo">演示派生</span>}
        <span className="ml-auto text-[12px] font-normal text-host-muted">展开/收起</span>
      </summary>
      <div className="px-4 py-3">{children}</div>
    </details>
  );
}

/** 计算口径表：公式 + 本患者代入 + 结果 + 指南来源，缺失不代入。 */
function CalcTable({ rows }: { rows: CalcRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead><tr><th>项目</th><th>公式</th><th>代入数值</th><th>结果</th><th>指南来源</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.item}>
              <td className="font-semibold whitespace-nowrap">{r.item}</td>
              <td>{r.formula}</td>
              <td className="tabular-nums">{r.substitution}</td>
              <td className="tabular-nums">{r.result}</td>
              <td className="text-host-muted">{r.source}</td>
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

function KpiStrip({ items }: { items: { label: string; value: string; level?: CheckLevel }[] }) {
  return (
    <div className="panel flex flex-wrap gap-x-8 gap-y-2 px-4 py-3">
      {items.map((i) => (
        <div key={i.label}>
          <div className="text-[12px] text-host-muted">{i.label}</div>
          <div className={`text-[15px] font-semibold tabular-nums ${i.level ? LEVEL_STYLE[i.level] : ""}`}>
            {i.value}
          </div>
        </div>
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
  const input = {
    ...det.base,
    phosphate: latestLab("phos") ?? det.base.phosphate,
    potassium: latestLab("k") ?? det.base.potassium,
    magnesium: latestLab("mg") ?? det.base.magnesium,
    glucose: latestLab("glu") ?? det.base.glucose,
  };
  let checks = nutritionChecks(input);
  const nrs = nrs2002(det.nrs);
  const phosSeries = lab(workspace.labs, "phos")?.points ?? [];
  const attain = (label: string) => checks.find((c) => c.label === label);
  const rows = overview.items.map((item) => {
    const n = demo ? demoNutrition(item.patient.id, item.snapshot.hour) : null;
    const c = n ? nutritionChecks(n) : [];
    return { item, route: n?.route ?? null, worst: !n ? "未知"
      : c.some((x) => x.level === "danger") ? "异常"
      : c.some((x) => x.level === "warn") ? "待复核" : "正常" };
  });
  const latest = detail.snapshot.latest;
  const active = (types: string[]) => detail.interventions.filter((i) =>
    types.includes(i.type) && (i.endHour === null || i.endHour >= detail.snapshot.hour));
  const vaso = active(["norepinephrine", "epinephrine", "dopamine"]);
  const sex = detail.patient.sex === "未知" ? null : detail.patient.sex;
  const dosing = dosingWeight(input.weightKg, det.heightCm, sex);
  input.dosingKg = dosing.dosingKg;
  checks = nutritionChecks(input);
  const gap = cumulativeGap(det.days);
  const nonNutri = nonNutritionalKcal(det);
  const attainPct = attain("热量达标")?.detail.match(/达标 (\d+)%/)
    ? Number(attain("热量达标")!.detail.match(/达标 (\d+)%/)![1]) : null;
  const icuDays = icuHours === null ? null : Math.max(1, Math.ceil(icuHours / 24));
  const readiness = enReadinessChecks({
    map: latest.map ?? null, lactate: latest.lactate ?? null,
    vasopressorDose: vaso.find((i) => i.type === "norepinephrine")?.dose ?? null,
    onVasopressor: vaso.length > 0,
  });
  const pnDecision = pnDecisionCheck({
    icuDays, route: input.route, attainmentPct: attainPct,
    nrsScore: nrs.score, parenteralPct: det.parenteralPct,
  });
  const special = specialPopulationChecks({
    age: detail.patient.age, bmi: dosing.bmi, diagnosis: detail.patient.diagnosis,
    pfRatio: latest.pfRatio ?? null, onRrt: active(["rrt"]).length > 0,
    creatinineMgDl: latest.creatinine ?? null, bilirubinMgDl: latest.bilirubin ?? null,
  });
  const electrolytesLow = [input.phosphate, input.potassium, input.magnesium]
    .some((v) => v !== null && v < 0.8) ? true
    : [input.phosphate, input.potassium, input.magnesium].every((v) => v !== null) ? false : null;
  const qc = nutritionQcSummary(overview.items.map((item) =>
    demo ? demoNutrition(item.patient.id, item.snapshot.hour)
      : { ...input, route: null, startHour: null, weightKg: null,
          deliveredKcal24: null, intolerance: null }));
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="营养支持" basePath="/nutrition" />
      <div className="panel flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 text-[13px]">
        <span className="font-semibold">管理流程</span>
        {["筛查评估", "启动门控", "途径选择", "分期递增", "耐受与代谢监测", "肠外时机", "过渡经口"].map((step, i) => (
          <span key={step} className="flex items-center gap-2">
            {i > 0 && <span className="text-host-muted">→</span>}<span>{step}</span>
          </span>
        ))}
      </div>
      {!demo && (
        <div className="panel px-4 py-3 text-[13px] text-host-muted">
          营养结构化数据（途径/给予量/耐受/体重）接口未接入，以下均为未知，不编造；检验趋势取适配层已有指标。
        </div>
      )}
      <KpiStrip items={[
        { label: "NRS2002", value: nrs.score === null ? "待核实" : `${nrs.score} 分 · ${nrs.risk}`,
          level: nrs.score === null ? "unknown" : nrs.score >= 3 ? "warn" : "ok" },
        { label: "途径", value: input.route ?? "未知" },
        { label: "热量达标", value: attain("热量达标")?.detail.match(/达标 \d+%/)?.[0] ?? "未知",
          level: attain("热量达标")?.level },
        { label: "蛋白达标", value: attain("蛋白达标")?.detail.match(/达标 \d+%/)?.[0] ?? "未知",
          level: attain("蛋白达标")?.level },
        { label: "体重", value: input.weightKg ? `${input.weightKg} kg` : "未知" },
        { label: "肠内速率", value: det.enteralRateMlH === null ? "未知" : `${det.enteralRateMlH} mL/h` },
        { label: "累计热量缺口", value: gap.kcalDeficit === null ? "未知" : `${gap.kcalDeficit} kcal`,
          level: gap.kcalPct === null ? "unknown" : gap.kcalPct >= 80 ? "ok" : gap.kcalPct >= 60 ? "warn" : "danger" },
        { label: "非营养热量", value: nonNutri === null ? "未知" : `${nonNutri} kcal/日` },
      ]} />
      <section className="panel">
        <h2 className="panel-title">
          {detail.stay.bed ?? "床位未知"} {detail.patient.name ?? "姓名未知"} · 营养核查
          {demo && <span className="tag-demo">演示派生</span>}
        </h2>
        <CheckList checks={checks} />
      </section>
      <Fold title="启动门控与肠外营养时机" demo={demo}>
        <CheckList checks={[...readiness, pnDecision]} />
      </Fold>
      <Fold title="计重体重与累计缺口" demo={demo}>
        <CheckList checks={[
          { label: "计重体重", level: dosing.dosingKg === null ? "unknown" : "ok", detail: dosing.basis },
          { label: "累计热量", level: gap.kcalPct === null ? "unknown" : gap.kcalPct > 110 ? "warn" : gap.kcalPct >= 80 ? "ok" : "warn",
            detail: gap.kcalDeficit === null ? "逐日给予量未接入，累计缺口未知"
              : `${gap.days} 天累计给予达目标 ${gap.kcalPct}%，缺口 ${gap.kcalDeficit} kcal（早期目标已按低热卡分期）` },
          { label: "累计蛋白", level: gap.proteinPct === null ? "unknown" : gap.proteinPct >= 80 ? "ok" : "warn",
            detail: gap.proteinDeficit === null ? "逐日蛋白给予量未接入"
              : `${gap.days} 天累计蛋白达目标 ${gap.proteinPct}%，缺口 ${gap.proteinDeficit} g` },
          { label: "非营养热量", level: nonNutri === null ? "unknown" : nonNutri >= 300 ? "warn" : "ok",
            detail: nonNutri === null ? "丙泊酚/葡萄糖/枸橼酸热量未接入，总热量可能低估"
              : `丙泊酚、葡萄糖与枸橼酸合计约 ${nonNutri} kcal/日，计入总热量防过度喂养` },
          { label: "能量测定", level: "unknown", detail: "间接测热未接入，目标为体重法估算（每周复评）" },
        ]} />
      </Fold>
      <Fold title="计算口径（公式与代入数值）" demo={demo} open>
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
      <Fold title="特殊人群营养要点" demo={demo}>
        <CheckList checks={special} />
      </Fold>
      <Fold title="营养风险筛查（NRS2002 要素）" demo={demo}>
        <CheckList checks={nrs.elements} />
        <p className="pt-2 text-[13px] text-host-muted">
          总分 {nrs.score === null ? "要素不全，待核实（不给假分）" : `${nrs.score} 分，${nrs.risk}（≥3 分为有营养风险）`}
          {det.heightCm ? ` · 身高 ${det.heightCm} cm` : ""}
        </p>
      </Fold>
      <Fold title="热量 / 蛋白目标与达标趋势" demo={demo}>
        {det.days.length === 0
          ? <p className="text-[13px] text-host-muted">给予量未接入，达标趋势未知（不估算）。</p>
          : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>入科天</th><th>热量目标</th><th>热量给予</th><th>达标</th><th>蛋白目标</th><th>蛋白给予</th><th>达标</th></tr></thead>
                <tbody>
                  {det.days.map((d) => (
                    <tr key={d.day} className="tabular-nums">
                      <td>第{d.day}天</td>
                      <td>{d.kcalTarget ?? "未知"} kcal</td><td>{d.kcalDelivered ?? "未知"} kcal</td>
                      <td>{d.kcalTarget && d.kcalDelivered !== null ? `${Math.round(d.kcalDelivered / d.kcalTarget * 100)}%` : "未知"}</td>
                      <td>{d.proteinTarget ?? "未知"} g</td><td>{d.proteinDelivered ?? "未知"} g</td>
                      <td>{d.proteinTarget && d.proteinDelivered !== null ? `${Math.round(d.proteinDelivered / d.proteinTarget * 100)}%` : "未知"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Fold>
      <Fold title="途径 / 速率 / 中断" demo={demo}>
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
      </Fold>
      <Fold title="胃肠耐受记录" demo={demo}>
        {det.tolerance === null
          ? <p className="text-[13px] text-host-muted">耐受记录未接入，胃残余/腹胀/腹泻/呕吐未知。</p>
          : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>时点</th><th>胃残余</th><th>腹胀</th><th>腹泻</th><th>呕吐</th></tr></thead>
                <tbody>
                  {det.tolerance.map((t) => (
                    <tr key={t.hourAgo} className="tabular-nums">
                      <td>{t.hourAgo} 小时前</td>
                      <td className={(t.gastricResidualMl ?? 0) > 500 ? "font-semibold text-risk-high" : ""}>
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
      </Fold>
      <Fold title="不耐受处理路径" demo={demo}>
        <CheckList checks={intolerancePathwayChecks(det.tolerance, det.interruptions)} />
      </Fold>
      <Fold title="再喂养电解质与血糖监测" demo={demo}>
        <CheckList checks={[refeedingRiskCheck(det.nrs, electrolytesLow), refeedingCheck(phosSeries),
          ...checks.filter((c) => c.label === "再喂养风险" || c.label === "血糖")]} />
        <div className="grid gap-3 pt-3 sm:grid-cols-2 lg:grid-cols-4">
          {labTrend(workspace.labs, "phos", "血磷")}
          {labTrend(workspace.labs, "k", "钾")}
          {labTrend(workspace.labs, "mg", "镁")}
          {labTrend(workspace.labs, "glu", "血糖")}
        </div>
      </Fold>
      <Fold title="白蛋白 / 前白蛋白趋势" demo={demo}>
        <div className="grid gap-3 sm:grid-cols-2">
          {labTrend(workspace.labs, "alb", "白蛋白")}
          {labTrend(workspace.labs, "prealb", "前白蛋白")}
        </div>
        <p className="pt-2 text-[13px] text-host-muted">白蛋白受炎症与液体分布影响，不单独作营养判定。</p>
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
      </Fold>
      <AiDraftBlock feature="nutrition-summary" title="营养评估摘要"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成摘要" />
      <Fold title="AI 草稿（达标差距 / 不耐受汇总 / 再喂养提示）">
        <div className="space-y-3">
          <AiDraftBlock feature="nutrition-gap" title="达标差距分析"
            patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
            buttonLabel="生成分析" />
          <AiDraftBlock feature="nutrition-intolerance" title="喂养不耐受原因汇总"
            patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
            buttonLabel="生成汇总" />
          <AiDraftBlock feature="nutrition-refeeding" title="再喂养风险提示"
            patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
            buttonLabel="生成提示" />
        </div>
      </Fold>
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
  const rows = overview.items.map((item) => ({
    item,
    fio2: item.snapshot.latest.fio2 ?? null,
    pf: item.snapshot.latest.pfRatio ?? null,
    spo2: item.snapshot.latest.spo2 ?? null,
  }));
  return (
    <div className="space-y-3">
      <PageHead bundle={bundle} title="呼吸治疗" basePath="/respiratory" />
      <div className="panel flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 text-[13px]">
        <span className="font-semibold">管理流程</span>
        {processSteps.map((st, i) => (
          <span key={st.step} className="flex items-center gap-2">
            {i > 0 && <span className="text-host-muted">→</span>}
            <span className={LEVEL_STYLE[st.level]}>{st.step}</span>
          </span>
        ))}
      </div>
      <KpiStrip items={[
        { label: "通气方式", value: workspace.vent.mode.replace(/（.*?）/g, "") },
        { label: "FiO₂", value: input.fio2 === null ? "缺失" : `${Math.round(input.fio2)}%` },
        { label: "PEEP", value: input.peep === null ? "未接入" : `${input.peep} cmH₂O` },
        { label: "氧合指数", value: input.pfRatio === null ? "缺失" : `${Math.round(input.pfRatio)} mmHg`,
          level: input.pfRatio === null ? "unknown" : input.pfRatio < 150 ? "danger" : input.pfRatio < 300 ? "warn" : "ok" },
        { label: "驱动压", value: lastVent ? `${lastVent.driving} cmH₂O` : "未接入",
          level: lastVent ? (lastVent.driving !== null && lastVent.driving > 15 ? "warn" : "ok") : "unknown" },
        { label: "脱机初筛", value: sbt.status,
          level: sbt.status === "可进入初筛" ? "ok" : sbt.status === "暂不适合" ? "warn" : "unknown" },
      ]} />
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
            {lastVent && <>
              <span>平台压 <span className="font-semibold tabular-nums">{lastVent.pplat} cmH₂O</span></span>
              <span>驱动压 <span className="font-semibold tabular-nums">{lastVent.driving} cmH₂O</span></span>
            </>}
            {input.ventHours !== null && (
              <span>已通气 <span className="font-semibold tabular-nums">{Math.round(input.ventHours)} 小时</span></span>
            )}
            {(() => { const mp = mechanicalPower(input.rr, lastVent?.vtMl ?? null, lastVent?.pplat ?? null, lastVent?.driving ?? null);
              return mp !== null ? <span>机械功估算 <span className="font-semibold tabular-nums">{mp} J/min</span></span> : null; })()}
          </div>
        </div>
      </section>
      {processSteps.map((st, i) => (
        <Fold key={st.step} title={`${i + 1}. ${st.step} · ${LEVEL_LABEL[st.level]}`} demo={demo}
          open={i === processSteps.findIndex((x) => x.level === "danger" || x.level === "warn")}>
          <CheckList checks={st.checks} />
          {st.step === "氧合目标与 PEEP/FiO₂" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-oxygenation" title="氧合恶化归因"
                patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
                buttonLabel="生成归因" />
            </div>
          )}
          {st.step === "SBT 实施与失败标准" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-weaning" title="脱机就绪度解读"
                patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
                buttonLabel="生成解读" />
            </div>
          )}
          {st.step === "VAP 预防全程" && (
            <div className="pt-3">
              <AiDraftBlock feature="respiratory-vap" title="VAP 风险核查清单"
                patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
                buttonLabel="生成清单" />
            </div>
          )}
        </Fold>
      ))}
      <Fold title="计算口径（公式与代入数值）" demo={demo} open>
        <CalcTable rows={respiratoryCalcRows({
          sex, heightCm, ventilated, vtMl,
          pplat: lastVent?.pplat ?? null, peep: input.peep,
          fio2: input.fio2, pao2: pao2Pts.length ? pao2Pts[pao2Pts.length - 1].value : null,
          pfRatio: input.pfRatio, rr: input.rr, sbt: sbtFullInput,
          vapRecorded: demo ? demoVapRecorded(detail.patient.id) : null,
        })} />
        <p className="pt-2 text-[13px] text-host-muted">
          {demo ? "演示数据代入（身高/通气参数为演示派生）。" : "真实模式身高与呼吸机参数未接入，缺失项不代入。"}
        </p>
      </Fold>
      <Fold title="通气参数与氧合趋势" demo={demo}>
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
      </Fold>
      <Fold title="血气趋势" demo={demo}>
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
      <Fold title="气道管理" demo={demo}>
        <CheckList checks={airwayChecks(airway)} />
      </Fold>
      <Fold title="全科氧合概览">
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
      </Fold>
      <AiDraftBlock feature="respiratory-summary" title="呼吸支持评估摘要"
        patientId={detail.patient.id} stayId={detail.stay.id} demo={demo}
        buttonLabel="生成摘要" />
    </div>
  );
}
