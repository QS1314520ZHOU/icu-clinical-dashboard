import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPersistedAlertState, persistAlertStatus, readAlertAudit } from "@/lib/alert-store";
import { ClinicalEngine, type ClinicalDataset } from "@/lib/clinical-engine";
import { evaluateEarlyWarning } from "@/lib/early-warning";
import { findInfectionEpisodes } from "@/lib/infection";
import { cardiovascularScore, renalScore, respiratoryScore } from "@/lib/sofa";
import { METRICS, type Intervention, type MetricCode, type Observation } from "@/lib/types";

const iv = (
  type: Intervention["type"], startHour: number, endHour: number | null = null, dose: number | null = null,
): Intervention => ({
  id: `${type}-${startHour}`, stayId: "s1", type, label: type,
  startHour, endHour, dose, doseUnit: dose === null ? null : "µg/kg/min", note: "",
});

function obs(code: MetricCode, hour: number, value: number): Observation {
  return {
    stayId: "s1", code, hour,
    time: new Date(Date.UTC(2026, 0, 1, hour)).toISOString(),
    value, unit: METRICS[code].unit, source: "fixture",
  };
}

/** 正常基线观测 0–47h，可覆盖单项 */
function normalObs(hours = 48): Observation[] {
  const list: Observation[] = [];
  for (let h = 0; h < hours; h++) {
    list.push(
      obs("hr", h, 80), obs("sbp", h, 120), obs("map", h, 85), obs("rr", h, 16),
      obs("spo2", h, 98), obs("temp", h, 37), obs("urine", h, 60), obs("fio2", h, 21),
    );
    if (h % 2 === 0) list.push(obs("gcs", h, 15));
    if (h % 6 === 0) {
      list.push(
        obs("lactate", h, 1), obs("creatinine", h, 0.8), obs("bilirubin", h, 0.6),
        obs("platelets", h, 250), obs("pfRatio", h, 450),
      );
    }
  }
  return list;
}

function engineWith(
  observations: Observation[], interventions: Intervention[] = [],
  opts: Partial<ClinicalDataset> = {},
): ClinicalEngine {
  return new ClinicalEngine({
    patients: [{ id: "p1", name: "测试患者", age: 60, sex: "男", diagnosis: "测试" }],
    stays: [{ id: "s1", patientId: "p1", bed: "ICU-01", admitTime: "2026-01-01T00:00:00Z", archetype: "test" }],
    observations, interventions, totalBeds: 1, anchorTime: "2026-01-01T00:00:00Z",
    vasoKnown: true, ventilationKnown: true, ...opts,
  });
}

describe("疑似感染配对", () => {
  it("培养后 72h 内抗生素配对，事件时刻取较早者", () => {
    const eps = findInfectionEpisodes([iv("culture", 10, 10), iv("antibiotic", 12)]);
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ episodeHour: 10, paired: true });
  });
  it("抗生素后 24h 内培养配对；超窗不配对", () => {
    expect(findInfectionEpisodes([iv("antibiotic", 10), iv("culture", 34, 34)])[0].paired).toBe(true);
    const eps = findInfectionEpisodes([iv("antibiotic", 10), iv("culture", 40, 40)]);
    expect(eps.every((e) => !e.paired)).toBe(true);
    expect(eps).toHaveLength(2);
  });
  it("多次事件形成多个 episode，最近一次优先评估", () => {
    const eps = findInfectionEpisodes([
      iv("culture", 2, 2), iv("antibiotic", 3), iv("culture", 30, 30), iv("antibiotic", 31),
    ]);
    expect(eps.filter((e) => e.paired)).toHaveLength(2);
    const engine = engineWith(normalObs(), [
      iv("culture", 2, 2), iv("antibiotic", 3), iv("culture", 30, 30), iv("antibiotic", 31),
    ]);
    const snap = engine.snapshotAt(engine.dataset.stays[0], 35);
    expect(snap.suspectedInfectionHour).toBe(30);
  });
  it("未配对弱信号不触发脓毒症", () => {
    const list = normalObs().map((o) =>
      o.code === "platelets" && o.hour >= 12 ? { ...o, value: 40 } : o);
    const engine = engineWith(list, [iv("antibiotic", 10)]);
    const snap = engine.snapshotAt(engine.dataset.stays[0], 20);
    expect(snap.infectionPaired).toBe(false);
    expect(snap.sepsis.triggered).toBe(false);
  });
});

describe("尿量覆盖与肾项完整度", () => {
  it("覆盖不足不外推：合计 <500 无法判定，肾项 partial/缺失", () => {
    const sub = renalScore(0.8, { totalMl: 300, coverageHours: 6, expectedHours: 24 });
    expect(sub.score).toBe(0); // 肌酐下限
    expect(sub.partial).toBe(true);
    expect(sub.basis).toContain("覆盖 6/24h");
    const noCr = renalScore(null, { totalMl: 300, coverageHours: 6, expectedHours: 24 });
    expect(noCr.score).toBeNull();
    expect(noCr.missing).toBe(true);
  });
  it("覆盖不足但合计已 ≥500 可确定尿量项 0 分", () => {
    const sub = renalScore(null, { totalMl: 600, coverageHours: 10, expectedHours: 24 });
    expect(sub.score).toBe(0);
    expect(sub.partial).toBe(true); // 肌酐缺失仍不完整
  });
  it("肌酐单缺失时肾项 partial，不宣称完整", () => {
    const sub = renalScore(null, { totalMl: 1000, coverageHours: 24, expectedHours: 24 });
    expect(sub.score).toBe(0);
    expect(sub.partial).toBe(true);
  });
  it("入科初期尿量按实际覆盖汇总，不放大", () => {
    const engine = engineWith(normalObs(6));
    const snap = engine.snapshotAt(engine.dataset.stays[0], 5);
    expect(snap.urine24h).toBe(360); // 6h × 60，未外推到 1440
    expect(snap.urineCoverageHours).toBe(6);
    expect(snap.urineExpectedHours).toBe(24);
  });
});

describe("血管活性药未知与呼吸支持未知", () => {
  it("剂量未知时心血管得分为下限 partial", () => {
    const sub = cardiovascularScore(85, {
      norepinephrine: null, epinephrine: null, dopamine: null, dobutamine: null,
    });
    expect(sub.score).toBe(0);
    expect(sub.partial).toBe(true);
    expect(sub.basis).toContain("未知");
  });
  it("已知未用（0）不 partial", () => {
    const sub = cardiovascularScore(85, {
      norepinephrine: 0, epinephrine: 0, dopamine: 0, dobutamine: 0,
    });
    expect(sub.partial).toBe(false);
  });
  it("呼吸支持未知且 PF<200 时下限 2 分 partial", () => {
    const sub = respiratoryScore(150, null);
    expect(sub.score).toBe(2);
    expect(sub.partial).toBe(true);
  });
});

describe("同时刻配对", () => {
  it("呼吸支持只在 PF 观测时刻有效，不跨时刻借用", () => {
    // PF 在 0h 为 150（无通气→2分），通气 10h 起但之后 PF 正常
    const list = normalObs().map((o) =>
      o.code === "pfRatio" && o.hour === 0 ? { ...o, value: 150 } : o);
    const engine = engineWith(list, [iv("ventilation", 10)]);
    const sofa = engine.sofaAt(engine.dataset.stays[0], 12);
    const resp = sofa.subScores.find((s) => s.organ === "respiratory")!;
    expect(resp.score).toBe(2); // 不是借用 10h 通气配 0h 的 PF 得 3 分
  });
  it("升压药剂量与 MAP 按小时配对取最差", () => {
    const engine = engineWith(normalObs(), [iv("dopamine", 20, 30, 10)]);
    const sofa = engine.sofaAt(engine.dataset.stays[0], 24);
    expect(sofa.subScores.find((s) => s.organ === "cardiovascular")!.score).toBe(3);
  });
});

describe("时效过滤", () => {
  it("陈旧生命体征按缺失，qSOFA 不沿用", () => {
    // 呼吸只在 0h 记录且为 30，20h 时应已过期
    const list = normalObs().filter((o) => !(o.code === "rr" && o.hour > 0))
      .map((o) => (o.code === "rr" ? { ...o, value: 30 } : o));
    const engine = engineWith(list);
    const snap = engine.snapshotAt(engine.dataset.stays[0], 20);
    expect(snap.latest.rr).toBeNull();
    expect(snap.staleMetrics).toContain("rr");
    expect(snap.qsofa.complete).toBe(false);
    expect(snap.qsofa.items[0].hit).toBeNull();
  });
});

describe("基线与峰值", () => {
  it("基线取感染前最低 SOFA，SOFA 先升后确认感染仍触发", () => {
    // 血小板 6h 起降至 40（凝血 3 分），感染配对在 20h
    const list = normalObs().map((o) =>
      o.code === "platelets" && o.hour >= 6 ? { ...o, value: 40 } : o);
    const engine = engineWith(list, [iv("culture", 20, 20), iv("antibiotic", 21)]);
    const snap = engine.snapshotAt(engine.dataset.stays[0], 22);
    expect(snap.baselineSofa).toBe(0);
    expect(snap.sepsis.triggered).toBe(true);
  });
});

describe("预警生成：复发、升级、qSOFA 不被抑制", () => {
  it("qSOFA 与脓毒症可同时生成", () => {
    const list = normalObs().map((o) => {
      if (o.code === "rr" && o.hour >= 10) return { ...o, value: 26 };
      if (o.code === "sbp" && o.hour >= 10) return { ...o, value: 95 };
      if (o.code === "platelets" && o.hour >= 12) return { ...o, value: 40 };
      return o;
    });
    const engine = engineWith(list, [iv("culture", 10, 10), iv("antibiotic", 11)]);
    const alerts = engine.buildAlerts(30);
    expect(alerts.some((a) => a.type === "sepsis")).toBe(true);
    expect(alerts.some((a) => a.type === "qsofa")).toBe(true);
  });
  it("等级升级保留首次触发并记 history", () => {
    const list = normalObs().map((o) => {
      if (o.code === "platelets" && o.hour >= 12) return { ...o, value: 40 };
      if (o.code === "lactate" && o.hour >= 30) return { ...o, value: 4.5 };
      return o;
    });
    const engine = engineWith(list, [iv("culture", 10, 10), iv("antibiotic", 11)]);
    const sepsis = engine.buildAlerts(40).find((a) => a.type === "sepsis")!;
    expect(sepsis.level).toBe("high");
    expect(sepsis.escalatedHour).not.toBeNull();
    expect(sepsis.escalatedHour!).toBeGreaterThan(sepsis.firstHour!);
    expect(sepsis.history?.some((h) => h.kind === "escalated")).toBe(true);
    expect(sepsis.history?.[0].kind).toBe("triggered");
  });
  it("新感染 episode 复发新脓毒症预警", () => {
    const list = normalObs().map((o) =>
      o.code === "platelets" && o.hour >= 6 ? { ...o, value: 40 } : o);
    const engine = engineWith(list, [
      iv("culture", 4, 4), iv("antibiotic", 5), iv("culture", 40, 40), iv("antibiotic", 41),
    ]);
    const sepsis = engine.buildAlerts(47).filter((a) => a.type === "sepsis");
    expect(sepsis.length).toBe(2);
    expect(new Set(sepsis.map((a) => a.id)).size).toBe(2);
  });
});

describe("早期预警趋势规则", () => {
  it("SOFA 快速升高+乳酸升高+休克指数输出信号且标注非模型", () => {
    const result = evaluateEarlyWarning({
      sofaNow: 8, sofa6hAgo: 5, sofa24hAgo: 4,
      lactateNow: 3.2, lactate6hAgo: 1.8,
      hr: 125, sbp: 100,
      urineAvg6h: 20, urineAvgPrev6h: 55,
      mapNow: 62, map6hAgo: 78,
    });
    expect(result.method).toBe("rule-based");
    expect(result.disclaimer).toContain("非机器学习");
    expect(result.signals.length).toBeGreaterThanOrEqual(4);
    expect(result.level).toBe("warn");
  });
  it("平稳时无信号", () => {
    const result = evaluateEarlyWarning({
      sofaNow: 1, sofa6hAgo: 1, sofa24hAgo: 2,
      lactateNow: 1, lactate6hAgo: 1.1, hr: 80, sbp: 120,
      urineAvg6h: 60, urineAvgPrev6h: 58, mapNow: 85, map6hAgo: 86,
    });
    expect(result.signals).toHaveLength(0);
    expect(result.level).toBe("stable");
  });
});

describe("预警处置持久化", () => {
  it("落盘后重新叠加可恢复状态与审计", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-alerts-"));
    const path = join(dir, "alerts.json");
    const engine = engineWith(normalObs().map((o) =>
      o.code === "platelets" && o.hour >= 12 ? { ...o, value: 40 } : o),
    [iv("culture", 10, 10), iv("antibiotic", 11)]);
    const alerts = engine.buildAlerts(30);
    const target = alerts.find((a) => a.type === "sepsis")!;
    persistAlertStatus(target, "acknowledged", "张医生", path);
    expect(target.status).toBe("acknowledged");

    const regenerated = engine.buildAlerts(30);
    applyPersistedAlertState(regenerated, path);
    const restored = regenerated.find((a) => a.id === target.id)!;
    expect(restored.status).toBe("acknowledged");
    expect(restored.handledBy).toBe("张医生");
    expect(restored.history?.some((h) => h.kind === "status")).toBe(true);

    const audit = readAlertAudit(path);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor: "张医生", fromStatus: "pending", toStatus: "acknowledged" });
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
  });
  it("存储文件损坏时明确抛错不静默重置", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-alerts-"));
    const path = join(dir, "alerts.json");
    writeFileSync(path, "{broken", "utf8");
    expect(() => applyPersistedAlertState([], path)).toThrow(/损坏/);
  });
});
