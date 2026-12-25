import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpClinicalAdapter } from "@/lib/adapters";
import { mapClinicalDataset, mapPatientCardDashboard } from "@/lib/adapters/mapping";
import { datasourceStatus } from "@/lib/datasource";
import { buildIdentityMappings, IdentityConflictError } from "@/lib/identity";
import { AgentNotConfiguredError, getAgentClient } from "@/lib/agent";

/**
 * 契约测试 fixture：脱敏结构样例，非真实联调、非真实患者数据。
 */
const DATASET_FIXTURE = {
  totalBeds: 2,
  vasoKnown: true,
  ventilationKnown: true,
  patients: [{
    externalPatientId: "ext-p1", mrn: "MRN-001", name: "样例患者", age: 65,
    sex: "男", diagnosis: "肺炎", bedDoctor: "样例医生",
  }],
  stays: [{
    externalStayId: "ext-s1", externalPatientId: "ext-p1", bed: "ICU-01",
    admitTime: "2026-01-01T08:00:00+08:00",
  }],
  observations: [
    { externalStayId: "ext-s1", code: "hr", time: "2026-01-01T09:00:00+08:00", value: 110, unit: "bpm" },
    { externalStayId: "ext-s1", code: "map", time: "2026-01-01T09:00:00+08:00", value: 62, unit: "mmHg" },
    { externalStayId: "ext-s1", code: "unknown-code", time: "2026-01-01T09:00:00+08:00", value: 1 },
  ],
  interventions: [{
    externalStayId: "ext-s1", type: "norepinephrine", label: "去甲肾上腺素",
    startTime: "2026-01-01T09:00:00+08:00", endTime: null, dose: 0.08, doseUnit: "µg/kg/min",
  }],
};

const PATIENT_CARD_FIXTURE = [{
  id: "card-p1", patientId: "card-s1", mrn: "MRN-002", name: "卡片样例",
  gender: "Female", birthday: "1960-01-01", hisBed: "ICU-02",
  clinicalDiagnosis: "心力衰竭", icuAdmissionTime: "2026-01-01T08:00:00+08:00",
  bedDoctor: "样例医生", newAdmission: true,
  vteRisk: { level: "high", result: "高风险", score: 6 },
  pipeRisk: { level: "medium", result: "中风险" },
}];

describe("真实数据映射契约（fixture，非联调）", () => {
  it("临床数据集契约映射：身份、时序小时偏移、未知指标丢弃", () => {
    const dataset = mapClinicalDataset(DATASET_FIXTURE);
    expect(dataset.patients[0].id).toMatch(/^ext-ext-p1-[0-9a-f]{8}$/);
    expect(dataset.patients[0].mrn).toBe("MRN-001");
    expect(dataset.observations).toHaveLength(2);
    expect(dataset.observations[0].hour).toBe(1);
    expect(dataset.observations[0].source).toBe("real");
    expect(dataset.interventions[0].type).toBe("norepinephrine");
    expect(dataset.vasoKnown).toBe(true);
  });

  it("patient_card 卡片映射：标签与责任医生，无时序不编造", () => {
    const dataset = mapPatientCardDashboard(PATIENT_CARD_FIXTURE, 14);
    expect(dataset.patients[0].sex).toBe("女");
    expect(dataset.patients[0].bedDoctor).toBe("样例医生");
    expect(dataset.patients[0].cardTags?.map((t) => t.label)).toEqual(["新", "VTE", "管"]);
    expect(dataset.patients[0].cardTags?.[1].level).toBe("high");
    expect(dataset.observations).toHaveLength(0);
    expect(dataset.vasoKnown).toBe(false);
    expect(dataset.totalBeds).toBe(14);
  });

  it("关键标识缺失时映射抛错", () => {
    expect(() => mapClinicalDataset({
      patients: [], stays: [{ externalPatientId: "", bed: "ICU-01", admitTime: "2026-01-01T00:00:00Z" }],
      observations: [], interventions: [],
    })).toThrow();
  });
});

describe("身份映射冲突", () => {
  it("同一床位两个患者拒绝合并", () => {
    expect(() => buildIdentityMappings([
      { externalPatientId: "a", bed: "ICU-01" },
      { externalPatientId: "b", bed: "ICU-01" },
    ])).toThrow(IdentityConflictError);
  });
  it("同一诊疗号对应多个患者拒绝合并", () => {
    expect(() => buildIdentityMappings([
      { externalPatientId: "a", mrn: "M1", bed: "ICU-01" },
      { externalPatientId: "b", mrn: "M1", bed: "ICU-02" },
    ])).toThrow(IdentityConflictError);
  });
});

describe("数据源隔离", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("real 未配置时明确不可用，不回退演示", () => {
    vi.stubEnv("DATA_MODE", "real");
    vi.stubEnv("CLINICAL_API_BASE_URL", "");
    const status = datasourceStatus();
    expect(status.state).toBe("unconfigured");
    expect(status.detail).toContain("不回退");
  });

  it("Http 适配器后端失败抛 503 语义错误，不返回种子数据", async () => {
    const failingFetch = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const adapter = new HttpClinicalAdapter(
      "http://backend.invalid", null, null, failingFetch as unknown as typeof fetch,
    );
    await expect(adapter.getOverview()).rejects.toThrow(/不回退演示数据/);
    const status = await adapter.status();
    expect(status.state).toBe("unavailable");
  });

  it("Http 适配器用 fixture 响应完成总览与处置回写", async () => {
    const calls: string[] = [];
    const fixtureFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/api/clinical/dataset")) {
        return { ok: true, status: 200, json: async () => DATASET_FIXTURE };
      }
      if (url.endsWith("/api/clinical/alerts")) {
        return {
          ok: true, status: 200,
          json: async () => ({ alerts: [{ id: "a1", status: "pending" }] }),
        };
      }
      if (url.includes("/api/clinical/alerts/")) {
        return {
          ok: true, status: 200,
          json: async () => ({ id: "a1", status: "acknowledged" }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    const adapter = new HttpClinicalAdapter(
      "http://backend.example", "token-fixture", null,
      fixtureFetch as unknown as typeof fetch,
    );
    const overview = await adapter.getOverview();
    expect(overview.occupied).toBe(1);
    expect(overview.datasource.state).toBe("connected");
    const updated = await adapter.updateAlertStatus("a1", "acknowledged", "样例医生");
    expect(updated?.status).toBe("acknowledged");
    expect(calls.some((c) => c.startsWith("PATCH"))).toBe(true);
  });
});

describe("临床 AI Agent 接口层", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("未配置时禁用且抛错，不生成假结果", async () => {
    vi.stubEnv("AGENT_API_BASE_URL", "");
    const client = getAgentClient();
    expect(client.configured).toBe(false);
    await expect(client.ask({ patientId: "p1", question: "?", context: {} }))
      .rejects.toThrow(AgentNotConfiguredError);
  });
});

describe("sepsis-java 映射契约（fixture，非联调）", () => {
  it("Envelope 患者/观测/预警映射与单位换算", async () => {
    const { mapSepsisJavaDataset, mapSepsisJavaAlerts } = await import("@/lib/adapters/mapping");
    const dataset = mapSepsisJavaDataset(
      [{ id: "jp1", encounterId: "je1", label: "样例", bed: "ICU-03", admittedAt: "2026-01-01T00:00:00Z" }],
      new Map([["jp1", {
        code: "OK",
        data: { items: [
          { parameterCode: "HR", value: 118, unit: "bpm", eventTime: "2026-01-01T02:00:00Z" },
          { parameterCode: "CREA", value: 176.8, unit: "μmol/L", eventTime: "2026-01-01T02:00:00Z" },
          { parameterCode: "MAP_IBP", value: 63, unit: "mmHg", eventTime: "2026-01-01T02:00:00Z" },
        ] },
      }]]),
    );
    expect(dataset.patients[0].age).toBeNull();
    expect(dataset.observations.map((o) => o.code)).toEqual(["hr", "creatinine", "map"]);
    expect(dataset.observations[1].value).toBeCloseTo(2.0, 5);
    expect(dataset.vasoKnown).toBe(false);

    const alerts = mapSepsisJavaAlerts({
      code: "OK",
      data: { items: [{
        id: "ja1", patientId: "jp1", encounterId: "je1", bed: "ICU-03",
        patientLabel: "样例", kind: "sepsis", severity: "high", status: "pending",
        reason: "样例预警", version: 3, createdAt: "2026-01-01T03:00:00Z",
      }] },
    });
    expect(alerts[0]).toMatchObject({ id: "ja1", level: "high", status: "pending", version: 3 });
  });
});
