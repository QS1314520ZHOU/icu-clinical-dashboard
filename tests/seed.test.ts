import { describe, expect, it } from "vitest";
import { generateSeed } from "@/lib/seed";
import { getAlerts, getOverview, getPatientDetail } from "@/lib/repository";

describe("种子数据", () => {
  it("确定性：两次生成一致", () => {
    expect(JSON.stringify(generateSeed())).toBe(JSON.stringify(generateSeed()));
  });
  it("12 名患者、48 小时观测齐全", () => {
    const seed = generateSeed();
    expect(seed.patients).toHaveLength(12);
    // 12 条当前 stay + 3 条历史 stay（p04/p09/p12 多次入科）
    expect(seed.stays).toHaveLength(15);
    expect(seed.stays.filter((s) => !s.dischargeTime)).toHaveLength(12);
    expect(seed.stays.filter((s) => s.dischargeTime)).toHaveLength(3);
    for (const stay of seed.stays) {
      const hr = seed.observations.filter((o) => o.stayId === stay.id && o.code === "hr");
      if (stay.dischargeTime) expect(hr.length).toBeGreaterThan(0);
      else expect(hr).toHaveLength(48);
    }
  });
  it("总览按风险排序，高风险在前", () => {
    const overview = getOverview();
    expect(overview.occupied).toBe(12);
    expect(overview.items[0].snapshot.risk).toBe("high");
    expect(overview.highRisk).toBeGreaterThanOrEqual(1);
  });
  it("脓毒症故事线触发预警且带证据", () => {
    const alerts = getAlerts();
    const sepsis = alerts.filter((a) => a.type === "sepsis");
    expect(sepsis.length).toBeGreaterThanOrEqual(2);
    for (const alert of sepsis) {
      expect(alert.evidence.sofaDelta).not.toBeNull();
      expect(alert.evidence.sofaDelta!).toBeGreaterThanOrEqual(2);
      expect(alert.evidence.reason.length).toBeGreaterThan(0);
    }
  });
  it("缺失演示患者 SOFA 不完整", () => {
    const detail = getPatientDetail("p10");
    expect(detail).not.toBeNull();
    expect(detail!.snapshot.sofa.complete).toBe(false);
    expect(detail!.snapshot.sofa.missingOrgans).toContain("肝");
  });
});
