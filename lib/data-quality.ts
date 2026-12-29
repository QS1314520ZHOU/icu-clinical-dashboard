/**
 * 数据质量检查机制：字段完整性 / 时效 / 异常值 / 重复 / 关联失败。
 *
 * 口径：
 * - 只做数据质量统计，不做临床判定；异常值=超出参考范围（METRICS.ref），
 *   不等于临床结论；缺失单独计数，缺失≠正常/阴性/0。
 * - 演示模式报告标 DEMO（种子数据自检），真实模式无患者时明确
 *   no_data，不造数、不回退演示。
 * - 时效阈值为 dashboard 展示口径（FRESHNESS_MINUTES），非临床规则；
 *   超时按「数据陈旧」提示，不把旧值当当前值。
 */
import {
  METRICS, type DataQuality, type IcuStay, type Intervention,
  type MetricCode, type Observation, type Patient,
} from "./types";

/**
 * 各指标时效阈值（分钟）：与临床引擎 STALE_HOURS 同一口径
 * （lib/clinical-engine.ts），避免两套时效定义。展示口径，待现场确认。
 */
export const FRESHNESS_MINUTES: Record<MetricCode, number> = {
  hr: 120, sbp: 120, dbp: 120, map: 120, rr: 120, spo2: 120, temp: 120,
  urine: 120, fio2: 120, gcs: 240, lactate: 480, pfRatio: 720,
  creatinine: 1440, bilirubin: 1440, platelets: 1440,
};

/** 核心生命体征（完整性检查）：每位在科患者应有近期观测，缺失单列 */
export const CORE_VITAL_CODES: MetricCode[] = ["hr", "map", "rr", "spo2", "temp"];

export type DataQualityCheckStatus = "ok" | "warn" | "fail" | "no_data";

export interface DataQualityCheck {
  key: string;
  label: string;
  status: DataQualityCheckStatus;
  /** 问题计数（缺失/陈旧/异常/重复/关联失败等） */
  count: number;
  /** 检查基数（患者数或观测数）；无数据为 0 */
  total: number;
  detail: string;
}

export interface DataQualityReport {
  mode: "demo" | "real";
  /** demo=演示自检；ok=无质量问题；degraded=有缺失/陈旧/异常等；no_data=无患者数据 */
  state: "demo" | "ok" | "degraded" | "no_data";
  label: string;
  asOf: string;
  checkedAt: string;
  patientCount: number;
  observationCount: number;
  /** 最新观测时间（数据时间）；无观测为 null，不以检查时间冒充 */
  latestObservationTime: string | null;
  /** 最新观测距截面的滞后分钟数；无观测为 null */
  lagMinutes: number | null;
  /**
   * 新鲜度状态：current=最新观测在核心体征时效阈值内；
   * stale=滞后超阈值（旧记录不冒充当前）；no_data=无观测无法判断。
   */
  freshnessState: "current" | "stale" | "future" | "no_data";
  freshnessLabel: string;
  checks: DataQualityCheck[];
  /** 映射层剔除/降级计数（真实模式）；演示为 null */
  mapping: DataQuality | null;
  issues: string[];
}

/**
 * 数据质量状态展示文案（纯函数）：按 state 给文案，issues 为空时
 * 不得一律「无异常」——no_data 是无法检查而非检查通过（缺失≠正常）；
 * degraded（及任一状态下实际存在的问题）逐项列出，不掩盖。
 */
export function dataQualityStateText(
  report: Pick<DataQualityReport, "state" | "issues">,
): string {
  const listed = report.issues.length
    ? `：${report.issues.slice(0, 3).join("；")}`
      + (report.issues.length > 3 ? `；等 ${report.issues.length} 项` : "")
    : "";
  switch (report.state) {
    case "ok":
      return report.issues.length
        ? `检查通过，但存在提示${listed}`
        : "检查通过（不等于临床正常）";
    case "degraded":
      return report.issues.length
        ? `存在数据质量问题${listed}`
        : "存在数据质量问题（详见逐项检查）";
    case "no_data":
      return report.issues.length
        ? `无在科患者，无法检查${listed}`
        : "无在科患者，无法检查";
    case "demo":
      return report.issues.length
        ? `演示数据自检，存在数据质量问题${listed}`
        : "演示数据自检，未发现数据质量问题";
  }
}

export interface DataQualityInput {
  mode: "demo" | "real";
  patients: Patient[];
  stays: IcuStay[];
  observations: Observation[];
  interventions?: Intervention[];
  mapping?: DataQuality | null;
  asOf?: Date;
}

function check(
  key: string, label: string, count: number, total: number,
  detail: string, failWhenPositive = false,
): DataQualityCheck {
  const status: DataQualityCheckStatus = total === 0 ? "no_data"
    : count === 0 ? "ok" : failWhenPositive ? "fail" : "warn";
  return { key, label, status, count, total, detail };
}

/** 字段完整性：年龄/性别/入科时间/诊断/床号缺失逐项计数（缺失≠正常）。 */
export function checkFieldCompleteness(
  patients: Patient[], stays: IcuStay[],
): DataQualityCheck {
  const current = stays.filter((s) => !s.dischargeTime);
  const byId = new Map(patients.map((p) => [p.id, p]));
  let missing = 0;
  const parts: string[] = [];
  const count = (label: string, n: number) => {
    if (n > 0) { missing += n; parts.push(`${label}缺失 ${n}`); }
  };
  count("年龄", current.filter((s) => byId.get(s.patientId)?.age == null).length);
  count("性别", current.filter((s) => {
    const sex = byId.get(s.patientId)?.sex;
    return !sex || sex === "未知";
  }).length);
  count("入科时间", current.filter((s) => !s.admitTime).length);
  count("诊断", current.filter((s) => !byId.get(s.patientId)?.diagnosis?.trim()).length);
  count("床号", current.filter((s) => !s.bed?.trim()).length);
  return check(
    "field-completeness", "字段完整性", missing, current.length * 5,
    current.length === 0 ? "无在科患者，无法检查"
      : parts.length ? parts.join("；") + "（缺失显示未知，不补造）"
        : "年龄/性别/入科时间/诊断/床号齐全",
  );
}

/** 核心指标覆盖：每位在科患者核心生命体征缺项计数。 */
export function checkMetricCoverage(
  stays: IcuStay[], observations: Observation[],
): DataQualityCheck {
  const current = stays.filter((s) => !s.dischargeTime);
  const present = new Set(observations.map((o) => `${o.stayId}|${o.code}`));
  let missing = 0;
  for (const stay of current) {
    for (const code of CORE_VITAL_CODES) {
      if (!present.has(`${stay.id}|${code}`)) missing++;
    }
  }
  return check(
    "metric-coverage", "核心指标覆盖", missing,
    current.length * CORE_VITAL_CODES.length,
    current.length === 0 ? "无在科患者，无法检查"
      : missing ? `核心生命体征（心率/MAP/呼吸/SpO₂/体温）缺项 ${missing}（缺失不算正常）`
        : "核心生命体征齐全",
  );
}

function latestByStayCode(observations: Observation[]): Observation[] {
  const latest = new Map<string, Observation>();
  for (const obs of observations) {
    const key = `${obs.stayId}|${obs.code}`;
    const prev = latest.get(key);
    if (!prev || new Date(obs.time).getTime() >= new Date(prev.time).getTime()) {
      latest.set(key, obs);
    }
  }
  return [...latest.values()];
}

/** 时效：每患者每指标最新观测距 asOf 超阈值计陈旧。 */
export function checkFreshness(
  observations: Observation[], asOf: Date,
): DataQualityCheck {
  const latest = latestByStayCode(observations);
  const stale = latest.filter((o) =>
    (asOf.getTime() - new Date(o.time).getTime()) / 60_000
      > FRESHNESS_MINUTES[o.code]);
  // 未来时间观测：时钟/映射错误，不得钳制为「当前」判正常
  const future = latest.filter((o) =>
    new Date(o.time).getTime() > asOf.getTime() + 5 * 60_000);
  const count = stale.length + future.length;
  return check(
    "freshness", "数据时效", count, latest.length,
    latest.length === 0 ? "无观测，无法检查时效"
      : count
        ? [
            stale.length
              ? `${stale.length} 项最新观测超过时效阈值（生命体征 2h/GCS 4h/乳酸 8h/检验 24h），旧值不作当前值`
              : null,
            future.length
              ? `${future.length} 项观测时间在截面之后（未来时间，时钟或映射异常），不按当前值处理`
              : null,
          ].filter(Boolean).join("；")
        : "最新观测均在时效阈值内",
  );
}

/** 异常值：最新观测超出参考范围计数（数据提示，非临床判定）。 */
export function checkAnomalies(observations: Observation[]): DataQualityCheck {
  const latest = latestByStayCode(observations)
    .filter((o) => o.quality !== "suspect");
  const abnormal = latest.filter((o) => {
    const ref = METRICS[o.code].ref;
    return ref !== null && (o.value < ref[0] || o.value > ref[1]);
  });
  return check(
    "anomaly", "异常值（超参考范围）", abnormal.length, latest.length,
    latest.length === 0 ? "无可用观测，无法检查"
      : abnormal.length
        ? `${abnormal.length} 项超出参考范围`
        : "最新值均在参考范围内",
  );
}

/** 重复：同住院同指标同时刻多条（映射层已去重时为 0，冲突数见 mapping）。 */
export function checkDuplicates(observations: Observation[]): DataQualityCheck {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const obs of observations) {
    const key = `${obs.stayId}|${obs.code}|${obs.time}`;
    if (seen.has(key)) duplicates++;
    seen.add(key);
  }
  return check(
    "duplicates", "重复观测", duplicates, observations.length,
    observations.length === 0 ? "无观测，无法检查"
      : duplicates ? `同患者同指标同时刻重复 ${duplicates} 条`
        : "无重复观测",
  );
}

/** 关联失败：观测/干预的 stayId 不存在、住院的 patientId 不存在。 */
export function checkLinkage(
  patients: Patient[], stays: IcuStay[],
  observations: Observation[], interventions: Intervention[] = [],
): DataQualityCheck {
  const patientIds = new Set(patients.map((p) => p.id));
  const stayIds = new Set(stays.map((s) => s.id));
  const orphanStays = stays.filter((s) => !patientIds.has(s.patientId)).length;
  const orphanObs = observations.filter((o) => !stayIds.has(o.stayId)).length;
  const orphanIv = interventions.filter((i) => !stayIds.has(i.stayId)).length;
  const total = stays.length + observations.length + interventions.length;
  const count = orphanStays + orphanObs + orphanIv;
  return check(
    "linkage", "患者关联", count, total,
    total === 0 ? "无数据，无法检查关联"
      : count
        ? `关联失败 ${count}（住院无患者 ${orphanStays}/观测无住院 ${orphanObs}/干预无住院 ${orphanIv}），不串患者`
        : "患者-住院-观测关联完整",
    true,
  );
}

/** 映射层剔除汇总：未知编码/单位/作废/未来时间等不得静默消失。 */
export function checkMappingDrops(
  mapping: DataQuality | null, mode: "demo" | "real" = "demo",
): DataQualityCheck {
  if (!mapping) {
    return {
      key: "mapping-drops", label: "映射剔除", status: "no_data",
      count: 0, total: 0,
      detail: mode === "real"
        ? "映射层剔除计数未返回，剔除情况未知（不默认无剔除）"
        : "演示模式无映射层剔除计数",
    };
  }
  const dropped = mapping.droppedUnknownCode + mapping.droppedUnknownUnit
    + mapping.droppedInvalidValue + mapping.droppedInvalidTime
    + mapping.droppedFutureTime + mapping.droppedQuality;
  const parts: string[] = [];
  const add = (label: string, n: number) => { if (n > 0) parts.push(`${label} ${n}`); };
  add("未知编码", mapping.droppedUnknownCode);
  add("未知单位", mapping.droppedUnknownUnit);
  add("非法值", mapping.droppedInvalidValue);
  add("非法时间", mapping.droppedInvalidTime);
  add("未来时间", mapping.droppedFutureTime);
  add("质量作废", mapping.droppedQuality);
  add("待确认", mapping.suspectQuality);
  add("关联失败", mapping.linkageFailures);
  add("冲突重复", mapping.conflictingDuplicates);
  add("入库延迟", mapping.delayedObservations);
  add("非在科状态剔除", mapping.droppedNonAdmittedRows);
  add("在院状态未知", mapping.unknownAdmissionStatusRows);
  add("科室脏值", mapping.dirtyDeptRows);
  add("单位假设", mapping.assumedUnit);
  const count = dropped + mapping.suspectQuality + mapping.linkageFailures
    + mapping.conflictingDuplicates + mapping.delayedObservations
    + mapping.droppedNonAdmittedRows + mapping.unknownAdmissionStatusRows
    + mapping.dirtyDeptRows + mapping.assumedUnit;
  return {
    key: "mapping-drops", label: "映射剔除/降级",
    status: count === 0 ? "ok" : "warn",
    count, total: count,
    detail: parts.length ? parts.join("；") + "（已计数提示，不静默当正常值）"
      : "映射无剔除/降级",
  };
}

export function buildDataQualityReport(input: DataQualityInput): DataQualityReport {
  const asOf = input.asOf ?? new Date();
  const current = input.stays.filter((s) => !s.dischargeTime);
  const checks = [
    checkFieldCompleteness(input.patients, input.stays),
    checkMetricCoverage(input.stays, input.observations),
    checkFreshness(input.observations, asOf),
    checkAnomalies(input.observations),
    checkDuplicates(input.observations),
    checkLinkage(
      input.patients, input.stays, input.observations,
      input.interventions ?? [],
    ),
    checkMappingDrops(input.mapping ?? null, input.mode),
  ];
  const issues = checks
    .filter((c) => c.status === "warn" || c.status === "fail"
      // 真实模式有在科患者时，某项无法检查（no_data）是未知，
      // 汇总不得判正常；无患者时整体已是 no_data 不重复计
      || (input.mode === "real" && current.length > 0 && c.status === "no_data"))
    .map((c) => `${c.label}：${c.detail}`);
  if (input.mapping?.warnings.length) issues.push(...input.mapping.warnings);

  let state: DataQualityReport["state"];
  let label: string;
  if (input.mode === "demo") {
    state = "demo";
    label = "演示数据质量自检（DEMO）";
  } else if (current.length === 0) {
    state = "no_data";
    label = "真实模式无在科患者数据（不造数、不回退演示）";
  } else if (issues.length) {
    state = "degraded";
    label = "真实数据存在质量问题（见逐项检查）";
  } else {
    state = "ok";
    label = "真实数据质量检查通过（不等于临床正常）";
  }
  // 新鲜度标识：以最新观测时间为准，滞后超核心体征阈值（2h）标陈旧，
  // 不把旧记录冒充当前数据（M5：源库滞后 31~39 天类场景）。
  const latestObsMs = input.observations.length
    ? input.observations.reduce(
      (max, o) => Math.max(max, new Date(o.time).getTime()), -Infinity,
    )
    : null;
  const lagMinutes = latestObsMs !== null && Number.isFinite(latestObsMs)
    ? Math.round((asOf.getTime() - latestObsMs) / 60_000)
    : null;
  const freshnessState: DataQualityReport["freshnessState"] =
    lagMinutes === null ? "no_data"
      : lagMinutes < -5 ? "future"
        : lagMinutes > FRESHNESS_MINUTES.hr ? "stale" : "current";
  const freshnessLabel = freshnessState === "no_data"
    ? "无观测，数据新鲜度未知"
    : freshnessState === "future"
      ? `观测时间异常：最新观测在截面之后 ${-lagMinutes!} 分钟（未来时间），不按当前值处理`
      : freshnessState === "stale"
        ? `数据陈旧：最新观测滞后 ${lagMinutes} 分钟，不作当前值`
        : `数据新鲜：最新观测滞后 ${Math.max(0, lagMinutes ?? 0)} 分钟`;
  if (input.mode === "real" && (freshnessState === "stale" || freshnessState === "future")
    && !issues.some((i) => i.includes("数据陈旧"))) {
    issues.push(freshnessLabel);
    if (state === "ok") {
      state = "degraded";
      label = "真实数据存在质量问题（见逐项检查）";
    }
  }
  return {
    mode: input.mode, state, label,
    asOf: asOf.toISOString(), checkedAt: new Date().toISOString(),
    patientCount: current.length,
    observationCount: input.observations.length,
    latestObservationTime: latestObsMs !== null && Number.isFinite(latestObsMs)
      ? new Date(latestObsMs).toISOString() : null,
    lagMinutes, freshnessState, freshnessLabel,
    checks, mapping: input.mapping ?? null, issues,
  };
}
