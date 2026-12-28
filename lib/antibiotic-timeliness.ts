/**
 * 抗生素时效（规则计算，非 AI、非机器学习模型）：
 * 首剂距识别时间、当前疗程天数、培养送检与回报状态。
 *
 * 口径：
 * - 识别时间用现有疑似感染事件时刻（snapshot.suspectedInfectionHour，
 *   缺失时退回最近一次感染事件 episodeHour），标注「参考」，
 *   非 ICU-05 正式判定 T0；正式口径仍以 quality/Java 规则为准。
 * - 首剂取识别后首个抗生素记录；识别前已在用抗生素明示，
 *   不把识别前用药算作识别后首剂耗时。
 * - 超 1 小时未首剂（已首剂但超窗 / 至今未首剂且已超窗）标红提醒，
 *   依据 SSC 1 小时 Bundle（与 clinical-checks bundleCountdown 同窗）。
 * - 疗程天数按当前抗生素起止/至今计算（第 N 天，含首日）；
 *   已停用明示停用与总天数；无抗生素记录明示缺失，不编造。
 * - 培养回报只认检查结果状态/原文（workspace exams 培养类）；
 *   无回报数据（真实模式培养回报未接入）明示，不编造阳性/阴性。
 * 全部只提示核查，不下医嘱；缺失不算正常。
 */
import { findInfectionEpisodes } from "./infection";
import type { Intervention } from "./types";
import type { ExamResult } from "./workspace-data";

/** 首剂时效窗（小时，相对识别参考时刻；SSC 1 小时 Bundle） */
export const FIRST_DOSE_WINDOW_HOURS = 1;

export type FirstDoseStatus =
  | "timely" // 识别后 1 小时内首剂
  | "late" // 已首剂但超 1 小时
  | "overdue-missing" // 至今未首剂且已超 1 小时（标红）
  | "due" // 未首剂但仍在 1 小时窗内
  | "already-on" // 识别前已在用抗生素
  | "unknown"; // 识别时间未知，无法判定

export interface AntibioticCourse {
  label: string;
  startHour: number;
  endHour: number | null;
  /** 在用中（未停用且已开始） */
  active: boolean;
  /** 疗程天数：第 N 天（含首日）；已停用为总天数 */
  days: number;
}

export interface CultureStatus {
  /** 送检时刻（培养干预记录）；无记录为 null */
  sentHour: number | null;
  /** 回报状态原文；无回报数据为 null */
  reportStatus: ExamResult["status"] | null;
  /** 回报结果原文（有才显）；无为 null */
  reportResult: string | null;
  /** 人话状态行 */
  line: string;
  /** 是否有回报数据接入（真实模式未接入为 false） */
  reportAvailable: boolean;
}

export interface AntibioticTimeliness {
  /** 识别参考时刻；null=资料不足 */
  recognitionHour: number | null;
  /** 识别时刻来源说明（人话） */
  recognitionBasis: string;
  firstDoseStatus: FirstDoseStatus;
  /** 首剂时刻（识别后首个抗生素）；识别前已用/未首剂为 null */
  firstDoseHour: number | null;
  firstDoseLabel: string | null;
  /** 首剂距识别分钟数（已首剂时）；否则 null */
  firstDoseDelayMinutes: number | null;
  /** 未首剂时距 1 小时窗截止剩余分钟（负数=已超时）；否则 null */
  remainingMinutes: number | null;
  /** 识别前已在用的抗生素名（already-on 时） */
  preExistingLabel: string | null;
  courses: AntibioticCourse[];
  culture: CultureStatus;
  /** 缺失/限制说明（人话，明示不编） */
  missing: string[];
  /** 人话摘要行（面板与 AI 事实共用，数字口径一致） */
  lines: string[];
}

const roundMinutes = (hours: number) => Math.round(hours * 60);

/** 疗程天数：第 N 天（含首日），按 24 小时折算向上取整，最少 1 天。 */
export function courseDays(startHour: number, endHour: number): number {
  return Math.max(1, Math.ceil((endHour - startHour) / 24) || 1);
}

export function antibioticTimeliness(input: {
  interventions: Intervention[];
  /** 培养类检查结果（workspace exams 已按培养过滤或全量均可） */
  cultureExams: ExamResult[];
  nowHour: number;
  /** snapshot.suspectedInfectionHour；缺失时退回最近感染事件 */
  suspectedInfectionHour?: number | null;
  /** 培养回报数据是否接入（真实模式未接入传 false） */
  cultureReportAvailable: boolean;
}): AntibioticTimeliness {
  const { interventions, nowHour } = input;
  const antibiotics = interventions
    .filter((i) => i.type === "antibiotic" && i.startHour <= nowHour)
    .sort((a, b) => a.startHour - b.startHour);
  const cultures = interventions
    .filter((i) => i.type === "culture" && i.startHour <= nowHour)
    .sort((a, b) => a.startHour - b.startHour);

  // ---- 识别参考时刻
  let recognitionHour: number | null = input.suspectedInfectionHour ?? null;
  let recognitionBasis = "疑似感染事件时刻（参考，非正式判定）";
  if (recognitionHour === null) {
    const episodes = findInfectionEpisodes(interventions)
      .filter((e) => e.episodeHour <= nowHour);
    if (episodes.length) {
      recognitionHour = episodes[episodes.length - 1].episodeHour;
      recognitionBasis = "最近一次感染事件时刻（参考，非正式判定）";
    } else {
      recognitionBasis = "无疑似感染事件记录，识别时间未知";
    }
  }

  const missing: string[] = [];
  if (recognitionHour === null) {
    missing.push("识别时间未知，首剂时效无法判定");
  }
  if (!antibiotics.length) missing.push("无抗生素记录（记录缺失不等于未治疗）");
  if (!cultures.length) missing.push("无血培养送检记录");
  if (!input.cultureReportAvailable) {
    missing.push("培养回报未接入，阳性/阴性未知，不编造结果");
  }

  // ---- 首剂
  let firstDoseStatus: FirstDoseStatus = "unknown";
  let firstDoseHour: number | null = null;
  let firstDoseLabel: string | null = null;
  let firstDoseDelayMinutes: number | null = null;
  let remainingMinutes: number | null = null;
  let preExistingLabel: string | null = null;

  if (recognitionHour !== null) {
    const preExisting = antibiotics.filter(
      (a) => a.startHour < recognitionHour!
        && (a.endHour === null || a.endHour >= recognitionHour!),
    );
    const firstAfter = antibiotics.find((a) => a.startHour >= recognitionHour!);
    if (preExisting.length) {
      firstDoseStatus = "already-on";
      preExistingLabel = preExisting[preExisting.length - 1].label;
    } else if (firstAfter) {
      firstDoseHour = firstAfter.startHour;
      firstDoseLabel = firstAfter.label;
      firstDoseDelayMinutes = roundMinutes(firstAfter.startHour - recognitionHour);
      firstDoseStatus = firstAfter.startHour - recognitionHour <= FIRST_DOSE_WINDOW_HOURS
        ? "timely" : "late";
    } else {
      remainingMinutes = roundMinutes(
        recognitionHour + FIRST_DOSE_WINDOW_HOURS - nowHour);
      firstDoseStatus = remainingMinutes < 0 ? "overdue-missing" : "due";
    }
  }

  // ---- 疗程
  const courses: AntibioticCourse[] = antibiotics.map((a) => {
    const stopped = a.endHour !== null && a.endHour < nowHour;
    const end = stopped ? a.endHour! : nowHour;
    return {
      label: a.label,
      startHour: a.startHour,
      endHour: a.endHour,
      active: !stopped,
      days: courseDays(a.startHour, end),
    };
  });

  // ---- 培养送检与回报
  const sentHour = cultures.length ? cultures[cultures.length - 1].startHour : null;
  const cultureExams = input.cultureExams
    .filter((e) => e.category === "培养")
    .sort((a, b) => (b.hour ?? 0) - (a.hour ?? 0));
  const latestExam = cultureExams[0] ?? null;
  let cultureLine: string;
  if (sentHour === null && !latestExam) {
    cultureLine = "血培养：无送检记录，需核对是否已送检";
  } else if (!input.cultureReportAvailable || !latestExam) {
    cultureLine = "血培养已送检，回报未接入，结果未知（不编造阳性/阴性），需追踪回报";
  } else if (latestExam.status === "待回报") {
    cultureLine = `血培养已送检，待回报：${latestExam.result}，需追踪结果`;
  } else {
    cultureLine = `血培养${latestExam.status}：${latestExam.result}`;
  }
  const culture: CultureStatus = {
    sentHour,
    reportStatus: input.cultureReportAvailable ? latestExam?.status ?? null : null,
    reportResult: input.cultureReportAvailable ? latestExam?.result ?? null : null,
    line: cultureLine,
    reportAvailable: input.cultureReportAvailable,
  };

  // ---- 人话摘要行
  const lines: string[] = [];
  if (recognitionHour === null) {
    lines.push("识别时间未知，抗生素首剂时效无法判定（资料不足）。");
  } else if (firstDoseStatus === "already-on") {
    lines.push(
      `识别参考时刻前已在用抗生素（${preExistingLabel}），首剂时效不按识别后计算，需核对疗程与培养配对。`,
    );
  } else if (firstDoseStatus === "timely" || firstDoseStatus === "late") {
    lines.push(
      `首剂${firstDoseLabel ? `（${firstDoseLabel}）` : ""}距识别参考时刻 `
      + `${firstDoseDelayMinutes} 分钟，${firstDoseStatus === "timely"
        ? "在 1 小时目标内" : "超过 1 小时目标，需复盘卡点"}`
      + `${firstDoseHour === recognitionHour
        && !cultures.some((c) => c.startHour <= recognitionHour!)
        ? "（识别时刻由抗生素记录本身定义，耗时为参考下限）" : ""}。`,
    );
  } else if (firstDoseStatus === "overdue-missing") {
    lines.push(
      `识别后超过 1 小时仍无抗生素首剂记录（已超时 ${Math.abs(remainingMinutes ?? 0)} 分钟），`
      + "需立即核对医嘱与执行记录。",
    );
  } else if (firstDoseStatus === "due") {
    lines.push(
      `尚未记录抗生素首剂，距 1 小时目标还剩 ${remainingMinutes} 分钟，需核对执行进度。`,
    );
  }
  if (courses.length) {
    lines.push(
      `抗生素疗程：${courses.map((c) => c.active
        ? `${c.label} 第 ${c.days} 天（在用）`
        : `${c.label} 已停用（共 ${c.days} 天）`).join("；")}。`,
    );
  } else {
    lines.push("无抗生素记录，疗程天数未知（记录缺失不等于未治疗）。");
  }
  lines.push(`${cultureLine}。`);

  return {
    recognitionHour,
    recognitionBasis,
    firstDoseStatus,
    firstDoseHour,
    firstDoseLabel,
    firstDoseDelayMinutes,
    remainingMinutes,
    preExistingLabel,
    courses,
    culture,
    missing,
    lines,
  };
}
