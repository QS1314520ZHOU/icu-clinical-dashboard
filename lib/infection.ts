/**
 * 疑似感染事件配对（Sepsis-3 / CDC 口径的演示简化，见 docs/CLINICAL_RULES.md）。
 *
 * 疑似感染须培养与抗生素配对：
 * - 先抽培养：其后 72h 内启用抗生素 → 配对；
 * - 先用抗生素：其后 24h 内抽培养 → 配对。
 * 事件时刻 episodeHour 取配对中较早者。未配对的单个抗生素/培养只是
 * 弱信号（paired=false），不作为脓毒症触发依据，只作关注提示。
 * 同一事件只参与一次配对；多个 episode 按时间排序，评估时取最近一次
 * 仍在评估窗内的 episode。
 */
import type { Intervention } from "./types";

export interface InfectionEpisode {
  /** 配对中较早事件的小时 */
  episodeHour: number;
  cultureHour: number | null;
  antibioticHour: number | null;
  paired: boolean;
}

export const CULTURE_FIRST_WINDOW_HOURS = 72;
export const ANTIBIOTIC_FIRST_WINDOW_HOURS = 24;

export function findInfectionEpisodes(interventions: Intervention[]): InfectionEpisode[] {
  const cultures = interventions
    .filter((i) => i.type === "culture")
    .map((i) => i.startHour)
    .sort((a, b) => a - b);
  const antibiotics = interventions
    .filter((i) => i.type === "antibiotic")
    .map((i) => i.startHour)
    .sort((a, b) => a - b);

  const usedCulture = new Set<number>();
  const usedAntibiotic = new Set<number>();
  const episodes: InfectionEpisode[] = [];

  // 先按时间顺序尝试配对：每个培养找窗内最近的未用抗生素，反之亦然，
  // 取两者中时间差更小的一组先成立，避免远期事件抢配。
  const candidates: { c: number; a: number; gap: number }[] = [];
  for (const c of cultures) {
    for (const a of antibiotics) {
      const ok = a >= c
        ? a - c <= CULTURE_FIRST_WINDOW_HOURS
        : c - a <= ANTIBIOTIC_FIRST_WINDOW_HOURS;
      if (ok) candidates.push({ c, a, gap: Math.abs(a - c) });
    }
  }
  candidates.sort((x, y) => x.gap - y.gap || Math.min(x.c, x.a) - Math.min(y.c, y.a));
  for (const cand of candidates) {
    if (usedCulture.has(cand.c) || usedAntibiotic.has(cand.a)) continue;
    usedCulture.add(cand.c);
    usedAntibiotic.add(cand.a);
    episodes.push({
      episodeHour: Math.min(cand.c, cand.a),
      cultureHour: cand.c,
      antibioticHour: cand.a,
      paired: true,
    });
  }
  for (const c of cultures) {
    if (!usedCulture.has(c)) {
      episodes.push({ episodeHour: c, cultureHour: c, antibioticHour: null, paired: false });
    }
  }
  for (const a of antibiotics) {
    if (!usedAntibiotic.has(a)) {
      episodes.push({ episodeHour: a, cultureHour: null, antibioticHour: a, paired: false });
    }
  }
  return episodes.sort((x, y) => x.episodeHour - y.episodeHour);
}

/**
 * 评估时刻 h 应使用的 episode：最近一次已发生且仍在评估窗
 * [episodeHour, episodeHour + windowHours] 内的配对 episode；
 * 无配对时退回最近一次弱信号（仅作关注，不触发）。
 */
export function episodeAt(
  episodes: InfectionEpisode[], hour: number, windowHours: number,
): InfectionEpisode | null {
  const started = episodes.filter((e) => e.episodeHour <= hour);
  const pairedInWindow = started.filter(
    (e) => e.paired && hour - e.episodeHour <= windowHours,
  );
  if (pairedInWindow.length) return pairedInWindow[pairedInWindow.length - 1];
  const weakInWindow = started.filter((e) => hour - e.episodeHour <= windowHours);
  return weakInWindow.length ? weakInWindow[weakInWindow.length - 1] : null;
}
