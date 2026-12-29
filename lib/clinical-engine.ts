/**
 * 临床计算引擎：对任意数据集（演示种子 / 真实适配器映射结果）做
 * SOFA/qSOFA/脓毒症/早期预警快照与预警生成。口径见 docs/CLINICAL_RULES.md。
 *
 * 关键修正（第二轮）：
 * - 呼吸项：PaO2/FiO2 与该观测时刻的呼吸支持同时刻配对，取窗内最差得分；
 * - 心血管项：按小时配对 MAP 与四种血管活性药剂量，取窗内最差得分；
 *   药物记录缺失的数据源须声明 vasoKnown=false，此时剂量为未知而非未用；
 * - 尿量只汇总实测覆盖、不外推，覆盖小时数随快照输出；
 * - latest/qSOFA 输入做时效过滤，超时按缺失并标注 stale；
 * - 疑似感染培养-抗生素配对，基线取事件前 48h 最低 SOFA，
 *   峰值覆盖事件前后窗；预警按 episode 生成、可复发、升级留历史。
 */
import { evaluateEarlyWarning, type EarlyWarning } from "./early-warning";
import { episodeAt, findInfectionEpisodes, type InfectionEpisode } from "./infection";
import {
  BASELINE_WINDOW_HOURS, INFECTION_WINDOW_HOURS, evaluateSepsis, overallRisk,
  type OverallRisk, type SepsisEvaluation,
} from "./sepsis";
import {
  cardiovascularScore, computeQsofa, computeSofa, respiratoryScore,
  type QsofaResult, type SofaResult, type SubScore, type UrineWindow,
} from "./sofa";
import {
  METRICS,
  type Alert, type BackendAssessment, type DataQuality, type IcuStay,
  type Intervention, type MetricCode, type ModelStatus,
  type Observation, type Patient, type RiskLevel,
} from "./types";

export interface ClinicalDataset {
  patients: Patient[];
  stays: IcuStay[];
  observations: Observation[];
  interventions: Intervention[];
  /** 总床位：上游未给为 null（未知），空床/使用率随之未知，不以在院人数充当 */
  totalBeds: number | null;
  /** hour=0 对应时刻（演示锚点）；真实数据用各 stay 入科时刻时置 null */
  anchorTime: string | null;
  /** 数据源是否提供完整血管活性药记录；false 时剂量按未知处理 */
  vasoKnown: boolean;
  /** 数据源是否提供呼吸支持记录；false 时按未知处理 */
  ventilationKnown: boolean;
  /** 映射层数据质量计数（真实模式） */
  dataQuality?: DataQuality;
  /** Java 后端权威评估（真实模式正式判定只认后端） */
  backendAssessments?: BackendAssessment[];
  wardPriority?: { asOf: string | null; ruleVersion: string | null;
    cases: { patientId: string; category: string; rank: number;
      reasons: string[]; needsReReview: boolean }[] } | null;
  modelStatus?: ModelStatus | null;
  /** 内部 patientId -> 外部 patientId（真实模式反查后端接口用） */
  externalIdByPatientId?: Map<string, string>;
}

/** latest 值时效上限（小时）：超时按缺失。生命体征 2h，GCS 4h，乳酸 8h，其余检验 24h。 */
export const STALE_HOURS: Record<MetricCode, number> = {
  hr: 2, sbp: 2, dbp: 2, map: 2, rr: 2, spo2: 2, temp: 2, urine: 2, fio2: 2,
  gcs: 4, lactate: 8, creatinine: 24, bilirubin: 24, platelets: 24, pfRatio: 12,
};

const LEVEL_RANK: Record<RiskLevel, number> = { high: 3, warn: 2, watch: 1, stable: 0 };

export class ClinicalEngine {
  private byStay = new Map<string, Observation[]>();
  private sofaCache = new Map<string, Map<number, SofaResult>>();
  private episodesCache = new Map<string, InfectionEpisode[]>();

  constructor(private data: ClinicalDataset) {
    for (const obs of data.observations) {
      const list = this.byStay.get(obs.stayId) ?? [];
      list.push(obs);
      this.byStay.set(obs.stayId, list);
    }
    for (const [stayId, list] of this.byStay) {
      // 重复观测（同指标同时刻）取最后一条；待确认质量不参与评分
      const dedup = new Map<string, Observation>();
      for (const obs of list) dedup.set(`${obs.code}|${obs.time}`, obs);
      this.byStay.set(stayId, [...dedup.values()]
        .filter((o) => o.quality !== "suspect")
        .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()));
    }
  }

  get dataset(): ClinicalDataset { return this.data; }

  maxHour(): number {
    return this.data.observations.reduce((max, o) => Math.max(max, o.hour), 0);
  }

  timeOfHour(stay: IcuStay, hour: number): string {
    if (this.data.anchorTime) {
      return new Date(new Date(this.data.anchorTime).getTime() + hour * 3600_000).toISOString();
    }
    if (stay.admitTime) {
      return new Date(new Date(stay.admitTime).getTime() + hour * 3600_000).toISOString();
    }
    // 入科时间未知：hour 为 epoch 小时
    return new Date(hour * 3600_000).toISOString();
  }

  /** 统一绝对时间 asOf -> 该 stay 内部 hour（入科未知用 epoch 小时） */
  hourAtAsOf(stay: IcuStay, asOf: Date): number {
    if (this.data.anchorTime) {
      return Math.floor((asOf.getTime() - new Date(this.data.anchorTime).getTime()) / 3600_000);
    }
    if (stay.admitTime) {
      return Math.floor((asOf.getTime() - new Date(stay.admitTime).getTime()) / 3600_000);
    }
    return Math.floor(asOf.getTime() / 3600_000);
  }

  snapshotAtAsOf(stay: IcuStay, asOf: Date): Snapshot {
    const snap = this.snapshotAt(stay, this.hourAtAsOf(stay, asOf));
    return { ...snap, time: asOf.toISOString(), asOf: asOf.toISOString() };
  }

  interventionsOf(stayId: string): Intervention[] {
    return this.data.interventions.filter((i) => i.stayId === stayId);
  }

  episodesOf(stayId: string): InfectionEpisode[] {
    let eps = this.episodesCache.get(stayId);
    if (!eps) {
      eps = findInfectionEpisodes(this.interventionsOf(stayId));
      this.episodesCache.set(stayId, eps);
    }
    return eps;
  }

  private obsOf(stayId: string, code: MetricCode, upToHour: number): Observation[] {
    return (this.byStay.get(stayId) ?? []).filter((o) => o.code === code && o.hour <= upToHour);
  }

  /** 时效过滤后的最新值；返回 value=null 且 stale=true 表示有记录但已过期 */
  latestFresh(stayId: string, code: MetricCode, hour: number):
    { value: number | null; ageHours: number | null; stale: boolean } {
    const list = this.obsOf(stayId, code, hour);
    if (!list.length) return { value: null, ageHours: null, stale: false };
    const last = list[list.length - 1];
    const age = hour - last.hour;
    if (age > STALE_HOURS[code]) return { value: null, ageHours: age, stale: true };
    return { value: last.value, ageHours: age, stale: false };
  }

  private worstInWindow(
    stayId: string, code: MetricCode, hour: number, mode: "min" | "max", windowHours = 24,
  ): number | null {
    const list = this.obsOf(stayId, code, hour).filter((o) => o.hour > hour - windowHours);
    if (!list.length) return null;
    const values = list.map((o) => o.value);
    return mode === "min" ? Math.min(...values) : Math.max(...values);
  }

  private activeAt(item: Intervention, hour: number): boolean {
    const end = item.endHour ?? Number.POSITIVE_INFINITY;
    return item.startHour <= hour && hour <= end;
  }

  private doseAt(stayId: string, type: Intervention["type"], hour: number): number | null {
    if (!this.data.vasoKnown) return null;
    const active = this.interventionsOf(stayId)
      .filter((i) => i.type === type && this.activeAt(i, hour));
    if (!active.length) return 0; // 确认未用
    // 在用但剂量缺失 → 未知（null），禁止按 0 掩盖
    if (active.some((i) => i.dose === null || i.dose === undefined)) return null;
    return Math.max(...active.map((i) => i.dose as number));
  }

  /** 升压药在用（不含强心药多巴酚丁胺，口径见 lib/types.ts） */
  onVasopressorAt(stayId: string, hour: number): boolean {
    return (["norepinephrine", "epinephrine", "dopamine"] as const)
      .some((t) => (this.doseAt(stayId, t, hour) ?? 0) > 0);
  }

  urineWindow(stayId: string, hour: number): UrineWindow | null {
    const start = hour - 23;
    const list = this.obsOf(stayId, "urine", hour).filter((o) => o.hour >= start);
    if (!list.length) return null;
    const covered = new Set(list.map((o) => o.hour));
    return {
      totalMl: list.reduce((sum, o) => sum + o.value, 0),
      coverageHours: covered.size,
      // SOFA 尿量标准是 24h 总量：入科不足 24h 时覆盖必然不足，不按已入科时长缩窗
      expectedHours: 24,
    };
  }

  /** 单一 SOFA 计算入口（快照/基线/峰值/历史共用，避免口径漂移） */
  sofaAt(stay: IcuStay, hour: number): SofaResult {
    const h = Math.round(hour);
    let perStay = this.sofaCache.get(stay.id);
    if (!perStay) { perStay = new Map(); this.sofaCache.set(stay.id, perStay); }
    const cached = perStay.get(h);
    if (cached) return cached;

    // 呼吸项：每个 PaO2/FiO2 观测与该时刻呼吸支持配对，取最差得分
    const pfList = this.obsOf(stay.id, "pfRatio", h).filter((o) => o.hour > h - 24);
    let respiratory: SubScore;
    if (!pfList.length) {
      respiratory = respiratoryScore(null, null);
    } else {
      const scored = pfList.map((o) => {
        const support = this.data.ventilationKnown
          ? this.interventionsOf(stay.id).some((i) => i.type === "ventilation" && this.activeAt(i, o.hour))
          : null;
        return respiratoryScore(o.value, support);
      });
      respiratory = scored.reduce((worst, s) =>
        (s.score ?? -1) > (worst.score ?? -1) ? s : worst);
    }

    // 心血管项：逐小时配对 MAP 与药物剂量，取最差得分
    let cardiovascular: SubScore | null = null;
    for (let hh = h - 23; hh <= h; hh++) {
      const mapObs = this.obsOf(stay.id, "map", hh);
      const map = mapObs.length && hh - mapObs[mapObs.length - 1].hour <= STALE_HOURS.map
        ? mapObs[mapObs.length - 1].value : null;
      const sub = cardiovascularScore(map, {
        norepinephrine: this.doseAt(stay.id, "norepinephrine", hh),
        epinephrine: this.doseAt(stay.id, "epinephrine", hh),
        dopamine: this.doseAt(stay.id, "dopamine", hh),
        dobutamine: this.doseAt(stay.id, "dobutamine", hh),
      });
      if (!cardiovascular || (sub.score ?? -1) > (cardiovascular.score ?? -1)) {
        cardiovascular = sub;
      }
    }

    const base = computeSofa({
      pfRatio: null, respiratorySupport: null,
      platelets: this.worstInWindow(stay.id, "platelets", h, "min"),
      bilirubin: this.worstInWindow(stay.id, "bilirubin", h, "max"),
      map: null,
      norepinephrineDose: 0, epinephrineDose: 0, dopamineDose: 0, dobutamineDose: 0,
      gcs: this.worstInWindow(stay.id, "gcs", h, "min"),
      creatinine: this.worstInWindow(stay.id, "creatinine", h, "max"),
      urine: this.urineWindow(stay.id, h),
    });
    const subScores = base.subScores.map((s) => {
      if (s.organ === "respiratory") return respiratory;
      if (s.organ === "cardiovascular") return cardiovascular!;
      return s;
    });
    const missingOrgans = subScores.filter((s) => s.missing).map((s) => s.label);
    const partialOrgans = subScores.filter((s) => s.partial && !s.missing).map((s) => s.label);
    const result: SofaResult = {
      subScores,
      total: subScores.reduce((sum, s) => sum + (s.score ?? 0), 0),
      complete: missingOrgans.length === 0 && partialOrgans.length === 0,
      missingOrgans, partialOrgans,
    };
    perStay.set(h, result);
    return result;
  }

  snapshotAt(stay: IcuStay, hour: number): Snapshot {
    const h = Math.round(hour);
    const sofa = this.sofaAt(stay, h);

    const latest: Partial<Record<MetricCode, number | null>> = {};
    const staleMetrics: MetricCode[] = [];
    const latestAge: Partial<Record<MetricCode, number | null>> = {};
    (Object.keys(METRICS) as MetricCode[]).forEach((code) => {
      const fresh = this.latestFresh(stay.id, code, h);
      latest[code] = fresh.value;
      latestAge[code] = fresh.ageHours;
      if (fresh.stale) staleMetrics.push(code);
    });

    const qsofa = computeQsofa({
      rr: latest.rr ?? null, sbp: latest.sbp ?? null, gcs: latest.gcs ?? null,
    });

    // 疑似感染：最近配对 episode；基线=事件前48h最低SOFA，峰值=[事件前48h,当前]最高
    const episode = episodeAt(this.episodesOf(stay.id), h, INFECTION_WINDOW_HOURS);
    let baselineSofa: number | null = null;
    let baselineComplete = false;
    let peakSofa: number | null = null;
    if (episode) {
      const from = episode.episodeHour - BASELINE_WINDOW_HOURS;
      const baselineCandidates: SofaResult[] = [];
      for (let hh = from; hh <= episode.episodeHour; hh++) {
        baselineCandidates.push(this.sofaAt(stay, hh));
      }
      if (baselineCandidates.length) {
        // 基线取窗内最低 SOFA；部分完整评分的 total 是下限，
        // 若最低值来自不完整评分，baselineComplete=false 并在证据中标注，
        // 避免为追求「完整」而丢弃感染前真实的低基线。
        const best = baselineCandidates.reduce((min, s) => (s.total < min.total ? s : min));
        baselineSofa = best.total;
        baselineComplete = best.complete && from <= episode.episodeHour - BASELINE_WINDOW_HOURS;
      }
      peakSofa = sofa.total;
      for (let hh = from; hh <= h; hh++) {
        peakSofa = Math.max(peakSofa, this.sofaAt(stay, hh).total);
      }
    }

    const sepsis = evaluateSepsis({
      hoursSinceSuspectedInfection: episode ? h - episode.episodeHour : null,
      infectionPaired: episode?.paired ?? false,
      baselineSofa, baselineComplete,
      currentSofa: sofa.total, peakSofa,
      lactate: latest.lactate ?? null,
      map: latest.map ?? null,
      urineMlPerHour: latest.urine ?? null,
      onVasopressor: this.onVasopressorAt(stay.id, h),
    });

    const lowHours = (code: MetricCode, threshold: number) =>
      [h - 2, h - 1, h].filter((hh) => {
        if (hh < 0) return false;
        const v = this.latestFresh(stay.id, code, hh).value;
        return v !== null && v < threshold;
      }).length;

    const riskDetail = overallRisk({
      sepsisLevel: sepsis.level, sepsisTriggered: sepsis.triggered,
      sofaTotal: sofa.total, sofaComplete: sofa.complete,
      qsofaTotal: qsofa.total, qsofaComplete: qsofa.complete,
      map: latest.map ?? null, spo2: latest.spo2 ?? null,
      mapLowHours: lowHours("map", 60),
      spo2LowHours: lowHours("spo2", 88),
    });

    const urine = this.urineWindow(stay.id, h);
    const avgUrine = (from: number, to: number): number | null => {
      const list = this.obsOf(stay.id, "urine", to).filter((o) => o.hour >= from);
      return list.length ? list.reduce((s, o) => s + o.value, 0) / list.length : null;
    };
    const earlyWarning = evaluateEarlyWarning({
      sofaNow: sofa.total,
      sofa6hAgo: h >= 6 ? this.sofaAt(stay, h - 6).total : null,
      sofa24hAgo: h >= 24 ? this.sofaAt(stay, h - 24).total : null,
      lactateNow: latest.lactate ?? null,
      lactate6hAgo: h >= 6 ? this.latestFresh(stay.id, "lactate", h - 6).value : null,
      hr: latest.hr ?? null, sbp: latest.sbp ?? null,
      urineAvg6h: avgUrine(h - 5, h),
      urineAvgPrev6h: avgUrine(h - 11, h - 6),
      mapNow: latest.map ?? null,
      map6hAgo: h >= 6 ? this.latestFresh(stay.id, "map", h - 6).value : null,
    });

    return {
      hour: h,
      time: this.timeOfHour(stay, h),
      window: stay.admitTime || this.data.anchorTime
        ? `入科后第 ${Math.max(0, h - 23)}–${h} 小时（24 小时窗最差值，同时刻配对）`
        : "入科时间未知，按绝对时间 24 小时窗最差值（同时刻配对）",
      latest, latestAge, staleMetrics,
      sofa, qsofa, sepsis, earlyWarning,
      baselineSofa, baselineComplete, peakSofa,
      suspectedInfectionHour: episode?.episodeHour ?? null,
      infectionPaired: episode?.paired ?? false,
      risk: riskDetail.level, riskDetail,
      urine24h: urine?.totalMl ?? null,
      urineCoverageHours: urine?.coverageHours ?? 0,
      urineExpectedHours: urine?.expectedHours ?? 24,
    };
  }

  /**
   * 预警生成：从第 0 小时扫描。
   * - 脓毒症：每个配对 episode 一条，等级升级更新证据并记 history；
   *   新 episode 可复发新预警。
   * - qSOFA：独立生成（不被脓毒症抑制）；回落 ≥12h 后再次阳性可复发。
   */
  buildAlerts(maxHour: number): Alert[] {
    const alerts: Alert[] = [];
    for (const stay of this.data.stays) {
      const patient = this.data.patients.find((p) => p.id === stay.patientId);
      if (!patient) continue;
      const sepsisByEpisode = new Map<number, Alert>();
      let qsofaAlert: Alert | null = null;
      let qsofaBelowSince: number | null = null;

      for (let hour = 0; hour <= maxHour; hour++) {
        const snap = this.snapshotAt(stay, hour);
        if (snap.sepsis.triggered && snap.suspectedInfectionHour !== null) {
          const epHour = snap.suspectedInfectionHour;
          const existing = sepsisByEpisode.get(epHour);
          if (!existing) {
            const alert: Alert = {
              id: `alert-${stay.id}-sepsis-${epHour}`,
              stayId: stay.id, patientId: patient.id, bed: stay.bed,
              patientName: patient.name, type: "sepsis",
              level: snap.sepsis.level,
              title: "脓毒症预警：疑似感染合并 SOFA 升高",
              hour, time: snap.time, status: "pending",
              handledBy: null, handledAt: null,
              firstHour: hour, escalatedHour: null, episodeHour: epHour,
              history: [{
                hour, time: snap.time, kind: "triggered",
                level: snap.sepsis.level, reason: snap.sepsis.reasons.join("；"),
              }],
              evidence: this.evidenceOf(snap),
            };
            sepsisByEpisode.set(epHour, alert);
            alerts.push(alert);
          } else if (LEVEL_RANK[snap.sepsis.level] > LEVEL_RANK[existing.level]) {
            existing.level = snap.sepsis.level;
            existing.escalatedHour = hour;
            existing.evidence = this.evidenceOf(snap);
            existing.history = [...(existing.history ?? []), {
              hour, time: snap.time, kind: "escalated",
              level: snap.sepsis.level, reason: snap.sepsis.reasons.join("；"),
            }];
          }
        }

        if (snap.qsofa.highRisk) {
          qsofaBelowSince = null;
          if (!qsofaAlert) {
            qsofaAlert = {
              id: `alert-${stay.id}-qsofa-${hour}`,
              stayId: stay.id, patientId: patient.id, bed: stay.bed,
              patientName: patient.name, type: "qsofa",
              level: "warn",
              title: "qSOFA ≥2：床旁快速评估阳性",
              hour, time: snap.time, status: "pending",
              handledBy: null, handledAt: null,
              firstHour: hour, escalatedHour: null, episodeHour: null,
              history: [{
                hour, time: snap.time, kind: "triggered", level: "warn",
                reason: snap.qsofa.items.filter((i) => i.hit).map((i) => `${i.label}（${i.basis}）`).join("；"),
              }],
              evidence: {
                ...this.evidenceOf(snap),
                reason: snap.qsofa.items.filter((i) => i.hit).map((i) => `${i.label}（${i.basis}）`).join("；"),
              },
            };
            alerts.push(qsofaAlert);
          }
        } else if (qsofaAlert) {
          if (qsofaBelowSince === null) qsofaBelowSince = hour;
          if (hour - qsofaBelowSince >= 12) {
            qsofaAlert = null;
            qsofaBelowSince = null;
          }
        }
      }
    }
    return alerts.sort(
      (a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || b.hour - a.hour,
    );
  }

  private evidenceOf(snap: Snapshot): Alert["evidence"] {
    return {
      reason: snap.sepsis.reasons.join("；"),
      baselineSofa: snap.baselineSofa,
      currentSofa: snap.sofa.total,
      sofaDelta: snap.sepsis.sofaDelta,
      suspectedInfectionHour: snap.suspectedInfectionHour,
      lactate: snap.latest.lactate ?? null,
      map: snap.latest.map ?? null,
      urine: snap.latest.urine ?? null,
      qsofa: snap.qsofa.total,
      window: snap.window,
      missing: [...snap.sepsis.missing, ...snap.sofa.missingOrgans,
        ...snap.sofa.partialOrgans.map((o) => `${o}不完整`)],
      infectionPaired: snap.infectionPaired,
      baselineComplete: snap.baselineComplete,
      urineCoverageHours: snap.urineCoverageHours,
    };
  }

  observationsOf(stayId: string): Observation[] {
    return this.byStay.get(stayId) ?? [];
  }
}

export interface Snapshot {
  hour: number;
  time: string;
  asOf?: string;
  window: string;
  latest: Partial<Record<MetricCode, number | null>>;
  latestAge: Partial<Record<MetricCode, number | null>>;
  staleMetrics: MetricCode[];
  sofa: SofaResult;
  qsofa: QsofaResult;
  sepsis: SepsisEvaluation;
  earlyWarning: EarlyWarning;
  baselineSofa: number | null;
  baselineComplete: boolean;
  peakSofa: number | null;
  suspectedInfectionHour: number | null;
  infectionPaired: boolean;
  risk: RiskLevel;
  riskDetail: OverallRisk;
  /** 实测尿量合计（不外推）；覆盖见 urineCoverageHours/urineExpectedHours */
  urine24h: number | null;
  urineCoverageHours: number;
  urineExpectedHours: number;
}
