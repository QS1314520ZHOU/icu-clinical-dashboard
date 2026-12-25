import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HttpClinicalAdapter, mapWithConcurrency, stableIdempotencyKey,
} from "@/lib/adapters";
import {
  ageOf, mapBackendAssessment, mapModelStatus, mapPatientCardDashboard,
  mapSepsisJavaAlerts, mapSepsisJavaDataset, sexOf,
} from "@/lib/adapters/mapping";
import { ClinicalEngine } from "@/lib/clinical-engine";
import {
  buildIdentityMappings, internalPatientId, internalStayId, pickCurrentStay,
} from "@/lib/identity";
import { overviewFromEngine } from "@/lib/repository";
import { computeQsofa, computeSofa } from "@/lib/sofa";

/** 第三轮回归：统一 asOf、缺失不伪造、多次入科、观测质量、Java 契约 */
describe("缺失数据不伪造", () => {
  it("年龄缺失为 null 不是 0，性别缺失为未知不是男性", () => {
    expect(ageOf({}, new Date())).toBeNull();
    expect(ageOf({ age: 0 }, new Date())).toBe(0);
    expect(ageOf({ age: -5 }, new Date())).toBeNull();
    expect(ageOf({ birthday: "2999-01-01" }, new Date("2026-01-01"))).toBeNull();
    expect(sexOf(undefined)).toBe("未知");
    expect(sexOf("")).toBe("未知");
    expect(sexOf("Male")).toBe("男");
    expect(sexOf("2")).toBe("女");
  });

  it("patient_card 入科时间缺失为 null，不伪造 1970", () => {
    const ds = mapPatientCardDashboard([{
      id: "p1", patientId: "s1", name: "样例", hisBed: "ICU-01",
    }]);
    expect(ds.stays[0].admitTime).toBeNull();
    expect(ds.patients[0].age).toBeNull();
    expect(ds.patients[0].sex).toBe("未知");
    expect(ds.dataQuality?.missingAdmitTime).toBe(1);
  });

  it("sepsis-java 入科时间缺失为 null，观测用 epoch 小时轴", () => {
    const ds = mapSepsisJavaDataset(
      [{ id: "p1", encounterId: "e1", label: "样例", bed: "ICU-01", admittedAt: null }],
      new Map([["p1", { code: "OK", data: { items: [
        { parameterCode: "HR", value: 90, unit: "bpm", eventTime: "2026-01-02T00:00:00Z", qualityStatus: "valid" },
      ] } }]]),
    );
    expect(ds.stays[0].admitTime).toBeNull();
    expect(ds.observations[0].hour).toBe(
      Math.floor(new Date("2026-01-02T00:00:00Z").getTime() / 3600_000),
    );
  });
});

describe("统一绝对时间 asOf 截面", () => {
  it("不同入科时间的患者在同一 asOf 取同一绝对时刻数据", () => {
    const ds = mapSepsisJavaDataset(
      [
        { id: "a", encounterId: "ea", label: "甲", bed: "ICU-01", admittedAt: "2026-01-01T00:00:00Z" },
        { id: "b", encounterId: "eb", label: "乙", bed: "ICU-02", admittedAt: "2026-01-03T00:00:00Z" },
      ],
      new Map([
        ["a", { code: "OK", data: { items: [
          { parameterCode: "HR", value: 80, unit: "bpm", eventTime: "2026-01-03T12:00:00Z", qualityStatus: "valid" },
          { parameterCode: "HR", value: 140, unit: "bpm", eventTime: "2026-01-05T12:00:00Z", qualityStatus: "valid" },
        ] } }],
        ["b", { code: "OK", data: { items: [
          { parameterCode: "HR", value: 100, unit: "bpm", eventTime: "2026-01-03T12:00:00Z", qualityStatus: "valid" },
          { parameterCode: "HR", value: 60, unit: "bpm", eventTime: "2026-01-05T12:00:00Z", qualityStatus: "valid" },
        ] } }],
      ]),
    );
    const engine = new ClinicalEngine(ds);
    const asOf = new Date("2026-01-03T13:00:00Z");
    const overview = overviewFromEngine(engine, [], { asOf });
    expect(overview.asOf).toBe(asOf.toISOString());
    const byBed = new Map(overview.items.map((i) => [i.stay.bed, i]));
    // 同一绝对时刻 01-03 12:00 的心率，而不是各自入科后相同小时
    expect(byBed.get("ICU-01")?.snapshot.latest.hr).toBe(80);
    expect(byBed.get("ICU-02")?.snapshot.latest.hr).toBe(100);
    expect(byBed.get("ICU-01")?.losDays).toBe(3);
    expect(byBed.get("ICU-02")?.losDays).toBe(1);
  });
});

describe("身份映射：特殊字符与多次入科", () => {
  it("特殊字符清洗后不碰撞", () => {
    expect(internalPatientId("a/b")).not.toBe(internalPatientId("a_b"));
    expect(internalPatientId("a|b")).not.toBe(internalPatientId("a_b"));
    const mappings = buildIdentityMappings([
      { externalPatientId: "a/b", externalStayId: "e|1", bed: "ICU-01" },
      { externalPatientId: "a_b", externalStayId: "e_1", bed: "ICU-02" },
    ]);
    expect(new Set(mappings.map((m) => m.patientId)).size).toBe(2);
    expect(new Set(mappings.map((m) => m.stayId)).size).toBe(2);
  });

  it("同一患者多次入科多 stay 并存，历史不占床，当前 stay 选择正确", () => {
    const mappings = buildIdentityMappings([
      { externalPatientId: "p1", externalStayId: "old", bed: "ICU-01",
        admitTime: "2025-12-01T00:00:00Z", dischargeTime: "2025-12-05T00:00:00Z" },
      { externalPatientId: "p1", externalStayId: "new", bed: "ICU-02",
        admitTime: "2026-01-01T00:00:00Z" },
      { externalPatientId: "p2", externalStayId: "e2", bed: "ICU-01",
        admitTime: "2026-01-02T00:00:00Z" },
    ]);
    expect(mappings[0].patientId).toBe(mappings[1].patientId);
    expect(mappings[0].stayId).not.toBe(mappings[1].stayId);
    const stays = mappings.map((m) => ({
      id: m.stayId, admitTime: m.admitTime ?? null,
      dischargeTime: m.dischargeTime ?? null,
    }));
    expect(pickCurrentStay(stays.slice(0, 2))?.id).toBe(mappings[1].stayId);
  });

  it("同一患者两条在科 stay 冲突报错", () => {
    expect(() => buildIdentityMappings([
      { externalPatientId: "p1", externalStayId: "e1", bed: "ICU-01" },
      { externalPatientId: "p1", externalStayId: "e2", bed: "ICU-02" },
    ])).toThrow(/多条在科/);
  });

  it("预警映射与患者/住院映射内部 id 一致", () => {
    const alerts = mapSepsisJavaAlerts({ code: "OK", data: { items: [{
      id: "a1", patientId: "p|1", encounterId: "e|1", bed: "ICU-01",
      patientLabel: "样例", kind: "early_warning", severity: "high",
      status: "pending", reason: "样例", version: 1,
      createdAt: "2026-01-01T00:00:00Z",
    }] } });
    expect(alerts[0].patientId).toBe(internalPatientId("p|1"));
    expect(alerts[0].stayId).toBe(internalStayId("p|1", "e|1"));
  });
});

describe("观测映射：单位/编码/质量/异常值", () => {
  it("未知编码、未知单位、作废、未来、异常值剔除并计数，待确认不参与评分", () => {
    const ds = mapSepsisJavaDataset(
      [{ id: "p1", encounterId: "e1", label: "样例", bed: "ICU-01", admittedAt: "2026-01-01T00:00:00Z" }],
      new Map([["p1", { code: "OK", data: { items: [
        { parameterCode: "HR", value: 90, unit: "bpm", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
        { parameterCode: "UNKNOWN_X", value: 1, unit: "x", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
        { parameterCode: "MAP", value: 70, unit: "furlong", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
        { parameterCode: "SBP", value: 120, unit: "mmHg", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "invalid" },
        { parameterCode: "RR", value: 18, unit: "/min", eventTime: "2026-01-10T01:00:00Z", qualityStatus: "valid" },
        { parameterCode: "SPO2", value: 250, unit: "%", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid" },
        { parameterCode: "TEMP", value: 101.3, unit: "°F", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "unverified" },
        { parameterCode: "GCS", value: 9, unit: "分", eventTime: "2026-01-01T01:00:00Z", qualityStatus: "valid", clinicalUse: "context_only" },
      ] } }]]),
      { asOf: new Date("2026-01-02T00:00:00Z") },
    );
    expect(ds.observations.map((o) => o.code).sort()).toEqual(["gcs", "hr", "temp"]);
    expect(ds.dataQuality).toMatchObject({
      droppedUnknownCode: 1, droppedUnknownUnit: 1, droppedQuality: 1,
      droppedFutureTime: 1, droppedInvalidValue: 1, suspectQuality: 2,
    });
    const engine = new ClinicalEngine(ds);
    const snap = engine.snapshotAtAsOf(ds.stays[0], new Date("2026-01-01T02:00:00Z"));
    expect(snap.latest.hr).toBe(90);
    expect(snap.latest.temp).toBeNull(); // 待确认不参与
    expect(snap.latest.gcs).toBeNull(); // context_only 不参与
  });
});

describe("Java 后端权威评估映射", () => {
  it("sepsis-assessment 实际 DTO：qSOFA/engine/asOf，SOFA 不编造", () => {
    const a = mapBackendAssessment({ code: "OK", data: {
      schemaVersion: 2, patientId: "p1", encounterId: "e1",
      asOf: "2026-01-01T02:00:00Z", engine: "clinical-review-v2",
      available: true, screeningStatus: "review_required",
      screeningLabel: "需复核", qsofa: 2, missingFeatures: ["LACTATE"],
      findings: [{ code: "MAP", label: "MAP", value: 63, unit: "mmHg", reason: "低于阈值" }],
    } }, "p1", "e1");
    expect(a).toMatchObject({
      sepsis: true, sofa: null, qsofa: 2, ruleVersion: "clinical-review-v2",
      assessedAt: "2026-01-01T02:00:00.000Z",
    });
    expect(a.evidence.join(" ")).toContain("缺失：LACTATE");
  });

  it("数据不足时 sepsis 为 null 不冒充判定；模型未就绪明确不可用", () => {
    const a = mapBackendAssessment({ code: "OK", data: {
      screeningStatus: "insufficient_data", qsofa: null, available: false,
      message: "数据不足",
    } }, "p1");
    expect(a.sepsis).toBeNull();
    expect(a.qsofa).toBeNull();
    const model = mapModelStatus({ code: "OK", data: {
      modelStatus: "weight_missing", realModelRunning: false,
      clinicalUseAllowed: false, reason: "权重缺失",
    } });
    expect(model.available).toBe(false);
    expect(model.label).toBe("模型不可用");
  });
});

describe("分页与并发控制", () => {
  it("mapWithConcurrency 不超过上限", async () => {
    let active = 0; let peak = 0;
    const results = await mapWithConcurrency(
      Array.from({ length: 20 }, (_, i) => i), 5,
      async (i) => {
        active++; peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 2));
        active--; return i * 2;
      },
    );
    expect(peak).toBeLessThanOrEqual(5);
    expect(results[19]).toBe(38);
  });

  it("稳定幂等键：同意图同键，版本变化换键", () => {
    const k1 = stableIdempotencyKey("a1", "confirm", 3, "医生");
    expect(stableIdempotencyKey("a1", "confirm", 3, "医生")).toBe(k1);
    expect(stableIdempotencyKey("a1", "confirm", 4, "医生")).not.toBe(k1);
    expect(k1).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
  });
});

describe("sepsis-java 适配器模拟 HTTP（fixture，非联调）", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  function javaFetch(handler: (url: string, init?: RequestInit) => unknown) {
    return vi.fn(async (url: string, init?: RequestInit) => {
      const body = handler(url, init);
      if (body && typeof body === "object" && "__status" in body) {
        const status = (body as { __status: number }).__status;
        return { ok: false, status, json: async () => ({ code: "ERR", data: null }) };
      }
      return { ok: true, status: 200, json: async () => body };
    });
  }
  const envelope = (data: unknown) => ({ code: "OK", message: "成功", data });

  it("患者分页拉全 + ward-priority + models/status + 预警分页", async () => {
    vi.stubEnv("CLINICAL_API_KIND", "sepsis-java");
    const patient = (i: number) => ({
      id: `p${i}`, patientId: `p${i}`, encounterId: `e${i}`, label: `样例${i}`,
      bed: `ICU-${String(i).padStart(2, "0")}`, department: "ICU",
      admittedAt: "2026-01-01T00:00:00Z", simulated: false, version: 1,
      createdAt: "2026-01-01T00:00:00Z",
    });
    const fetchImpl = javaFetch((url) => {
      if (url.includes("/api/v1/patients?")) {
        const page = Number(new URL(url).searchParams.get("page"));
        const items = page === 0
          ? Array.from({ length: 100 }, (_, i) => patient(i + 1))
          : [patient(101)];
        return envelope({ items, total: 101, page, size: 100 });
      }
      if (url.includes("/clinical-data")) return envelope({ items: [], windowHours: 72 });
      if (url.includes("/quality/ward-priority")) {
        return envelope({ asOf: "2026-01-02T00:00:00Z", ruleVersion: "ward-review-queue-v1", cases: [] });
      }
      if (url.includes("/models/status")) {
        return envelope({ modelStatus: "weight_missing", realModelRunning: false, reason: "权重缺失" });
      }
      if (url.includes("/api/v1/alerts?")) return envelope({ items: [], total: 0, page: 0, size: 100 });
      return { __status: 404 };
    });
    const adapter = new HttpClinicalAdapter(
      "http://backend.example", "token-fixture", null,
      fetchImpl as unknown as typeof fetch,
    );
    const overview = await adapter.getOverview({ asOf: new Date("2026-01-02T00:00:00Z") });
    expect(overview.occupied).toBe(101);
    expect(overview.modelStatus?.available).toBe(false);
    expect(overview.asOf).toBe("2026-01-02T00:00:00.000Z");
  });

  it("空数据不报错；鉴权失败 403 与超时明确报错不回退", async () => {
    vi.stubEnv("CLINICAL_API_KIND", "sepsis-java");
    const emptyFetch = javaFetch((url) => {
      if (url.includes("/api/v1/patients?")) return envelope({ items: [], total: 0, page: 0, size: 100 });
      if (url.includes("/quality/ward-priority")) return envelope({ cases: [] });
      if (url.includes("/models/status")) return envelope({ realModelRunning: false });
      if (url.includes("/api/v1/alerts?")) return envelope({ items: [], total: 0, page: 0, size: 100 });
      return { __status: 404 };
    });
    const empty = new HttpClinicalAdapter(
      "http://backend.example", null, null, emptyFetch as unknown as typeof fetch,
    );
    expect((await empty.getOverview()).occupied).toBe(0);

    const forbidden = new HttpClinicalAdapter(
      "http://backend.example", null, null,
      javaFetch(() => ({ __status: 403 })) as unknown as typeof fetch,
    );
    await expect(forbidden.getOverview()).rejects.toMatchObject({ httpStatus: 403 });

    const timeoutFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted"); error.name = "AbortError";
          reject(error);
        });
      });
      throw new Error("unreachable");
    });
    vi.stubEnv("CLINICAL_API_TIMEOUT_MS", "10");
    const slow = new HttpClinicalAdapter(
      "http://backend.example", null, null, timeoutFetch as unknown as typeof fetch,
    );
    await expect(slow.getOverview()).rejects.toThrow(/超时/);
  });
});

describe("评分边界与异常输入", () => {
  it("SOFA/qSOFA 极端与缺失输入不产生 NaN", () => {
    const sofa = computeSofa({
      pfRatio: null, respiratorySupport: null, platelets: null,
      bilirubin: null, map: null,
      norepinephrineDose: null, epinephrineDose: null,
      dopamineDose: null, dobutamineDose: null,
      gcs: null, creatinine: null, urine: null,
    });
    expect(Number.isFinite(sofa.total)).toBe(true);
    expect(sofa.complete).toBe(false);
    const qsofa = computeQsofa({ rr: null, sbp: null, gcs: null });
    expect(qsofa.total).toBe(0);
    expect(qsofa.complete).toBe(false);
    expect(qsofa.highRisk).toBe(false);
  });
});
