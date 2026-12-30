import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapQualitySummary } from "@/lib/quality-adapter";
import {
  classifyAdmissionStatus, mapClinicalDataset, mapPatientCardDashboard,
  mapSepsisJavaDataset,
} from "@/lib/adapters/mapping";
import { buildDataQualityReport } from "@/lib/data-quality";
import { cleanDeptCodes, cleanGroupLabel, isDirtyDeptCode } from "@/lib/dept-code";
import { buildDepartmentStats } from "@/lib/department-stats";
import { deploymentCheck } from "@/lib/deployment-check";
import { computeSofa } from "@/lib/sofa";
import { buildWorkspace, classifySepsisStatus } from "@/lib/workspace-data";
import type { IcuStay, Observation, Patient } from "@/lib/types";

/**
 * 落地准备 A 类防御测试：fixture 按审计聚合数字构造（无 PII）——
 * ICU-05 源表 153 行中脏 dept_code 57 行、零分母违规 8 行、
 * formal_* 仅 9 行；在院 124 vs 127 差 3 人；bedside 未来 966 条；
 * 源库滞后 31~39 天。只验证代码防御，不声称真实联调。
 */

const quality = (row: Record<string, unknown>) => mapQualitySummary({
  indicators: [{ code: "ICU-05-1h", ...row }],
  detail: { period: "2026-12", patients: [] },
  trend: [],
});

describe("M3 quality 防御：脏行/零分母/无 formal_*/无 ruleVersion", () => {
  it("脏 dept_code 汇总行（占位串逗号拼接）抑制完成率不计入正式统计", () => {
    const s = quality({
      dept_code: "配置时认真选择正确的科室,3439,2927",
      denominator: 177, numerator: 1, value: 0.6, data_available: true,
      candidate_mode: "active", pending_review_count: 687,
    });
    expect(s.rate).toBeNull();
    expect(s.rateSuppressed).toBe(true);
    expect(s.rateStatus).toBe("data_quality_violation");
    expect(s.denominator).toBeNull();
    expect(s.dataQualityIssues.join("")).toContain("dept_code");
    // 原始分母保留区隔展示，不与正式分母混同
    expect(s.sourceDenominator).toBe(177);
  });

  it("零分母违规行 denominator=0&value=0&data_available=true 不显 0%", () => {
    const s = quality({
      dept_code: "3439", denominator: 0, numerator: 0, value: 0,
      data_available: true, candidate_mode: "active",
      pending_review_count: 0, excluded_den: 0,
      high_probability_count: 0, probable_count: 0,
    });
    expect(s.rate).toBeNull();
    expect(s.rateStatus).toBe("not_evaluable_zero_denominator");
    expect(s.rateNote).toContain("不可评估");
    expect(s.dataQualityIssues.join("")).toContain("违规行");
  });

  it("无 formal_* 旧响应：口径未证实明示，active 歧义仍抑制", () => {
    const s = quality({
      denominator: 155, numerator: 2, value: 1.3, data_available: true,
      candidate_mode: "active", pending_review_count: 50,
    });
    expect(s.rate).toBeNull();
    expect(s.rateStatus).toBe("incomplete_breakdown");
    expect(s.dataQualityIssues.join("")).toContain("formal_*");
    expect(s.missingFields.join("")).toContain("规则版本");
  });

  it("shadow 旧口径率保留但标 legacy_unverified，不冒充严格分项", () => {
    const s = quality({
      denominator: 15, numerator: 10, candidate_mode: "shadow",
      pending_review_count: 5,
    });
    expect(s.rate).toBeCloseTo(66.7);
    expect(s.rateStatus).toBe("legacy_unverified");
    expect(s.pendingReview).toBe(5);
  });

  it("严格分项齐全但无 ruleVersion：完成率不可追溯抑制", () => {
    const s = quality({
      strictDenominator: 10, formalCompleted: 7, formalIncomplete: 3,
      pendingReview: 4, notEvaluable: 2, dataMissing: 1,
      rawDenominator: 17, denominatorComplete: true,
    });
    expect(s.rate).toBeNull();
    expect(s.rateSuppressed).toBe(true);
    expect(s.rateStatus).toBe("incomplete_breakdown");
    expect(s.denominator).toBe(10);
    expect(s.pendingReview).toBe(4);
  });

  it("严格分项齐全且有 ruleVersion：rateStatus ok，原始/正式分母分开", () => {
    const s = quality({
      strictDenominator: 10, formalCompleted: 7, formalIncomplete: 3,
      pendingReview: 4, notEvaluable: 2, dataMissing: 1,
      rawDenominator: 17, denominatorComplete: true,
      ruleVersion: "TEST-v1",
    });
    expect(s.rate).toBe(70);
    expect(s.rateStatus).toBe("ok");
    expect(s.rawDenominator).toBe(17);
    expect(s.denominator).toBe(10);
  });

  it("data_available=false 仍带数值抑制", () => {
    const s = quality({
      denominator: 10, numerator: 5, value: 50, data_available: false,
      candidate_mode: "shadow", pending_review_count: 0,
    });
    expect(s.rate).toBeNull();
    expect(s.rateStatus).toBe("data_quality_violation");
  });
});

describe("M5/M20 时间与新鲜度", () => {
  const patients = [{
    id: "p1", encounterId: "e1", label: "样例", bed: "ICU-01",
    admittedAt: "2026-11-01T00:00:00Z",
  }];
  const obs = (items: Record<string, unknown>[]) => new Map([["p1", {
    code: "OK", data: { items },
  }]]);

  it("未来观测默认截面剔除计数（bedside 未来 966 条类）", () => {
    const items = Array.from({ length: 966 }, (_, i) => ({
      parameterCode: "HR", value: 80, unit: "bpm",
      eventTime: new Date(Date.UTC(2030, 10, 3) - i * 3600_000).toISOString(),
      qualityStatus: "valid",
    }));
    items.push({
      parameterCode: "HR", value: 82, unit: "bpm",
      eventTime: "2026-11-17T00:00:00Z", qualityStatus: "valid",
    });
    const ds = mapSepsisJavaDataset(patients, obs(items), {
      asOf: new Date("2026-12-25T00:00:00Z"),
    });
    expect(ds.observations).toHaveLength(1);
    expect(ds.dataQuality?.droppedFutureTime).toBe(966);
  });

  it("异常早时间（2000-01-09 类）剔除计数，不参与趋势", () => {
    const ds = mapSepsisJavaDataset(patients, obs([
      {
        parameterCode: "HR", value: 80, unit: "bpm",
        eventTime: "2000-01-09T00:00:00Z", qualityStatus: "valid",
      },
      {
        parameterCode: "HR", value: 82, unit: "bpm",
        eventTime: "2026-11-17T00:00:00Z", qualityStatus: "valid",
      },
    ]), { asOf: new Date("2026-12-25T00:00:00Z") });
    expect(ds.observations).toHaveLength(1);
    expect(ds.dataQuality?.droppedInvalidTime).toBe(1);
  });

  it("新鲜度标识：滞后 38 天标陈旧，最新观测时间显式", () => {
    const patient: Patient = {
      id: "p1", name: "样例", age: 60, sex: "男", diagnosis: "肺炎",
    };
    const stay: IcuStay = {
      id: "s1", patientId: "p1", bed: "ICU-01",
      admitTime: "2026-11-01T00:00:00Z", archetype: "fixture",
    };
    const staleObs: Observation[] = [{
      stayId: "s1", code: "hr", hour: 0, time: "2026-11-17T00:00:00Z",
      value: 80, unit: "bpm", source: "real",
    }];
    const report = buildDataQualityReport({
      mode: "real", patients: [patient], stays: [stay],
      observations: staleObs, asOf: new Date("2026-12-25T00:00:00Z"),
    });
    expect(report.freshnessState).toBe("stale");
    expect(report.latestObservationTime).toBe("2026-11-17T00:00:00.000Z");
    expect(report.lagMinutes).toBe(38 * 24 * 60);
    expect(report.freshnessLabel).toContain("不作当前值");
    expect(report.state).toBe("degraded");

    const fresh = buildDataQualityReport({
      mode: "real", patients: [patient], stays: [stay],
      observations: [{ ...staleObs[0], time: "2026-12-24T23:30:00Z" }],
      asOf: new Date("2026-12-25T00:00:00Z"),
    });
    expect(fresh.freshnessState).toBe("current");
    const none = buildDataQualityReport({
      mode: "real", patients: [patient], stays: [stay],
      observations: [], asOf: new Date("2026-12-25T00:00:00Z"),
    });
    expect(none.freshnessState).toBe("no_data");
    expect(none.latestObservationTime).toBeNull();
  });
});

describe("M4/M16 在院状态与科室脏值", () => {
  it("124 admitted + invalid/wait_admitted 3 行只计 124，剔除计数", () => {
    const rows = [
      ...Array.from({ length: 124 }, (_, i) => ({
        id: `p${i}`, patientId: `p${i}`, name: "样例", gender: "男",
        age: 60, hisBed: `B${i}`, status: "admitted",
        icuAdmissionTime: "2026-12-01T00:00:00Z",
      })),
      { id: "x1", patientId: "x1", status: "invalid" },
      { id: "x2", patientId: "x2", status: "wait_admitted" },
      { id: "x3", patientId: "x3", status: "wait_admitted" },
      { id: "x4", patientId: "x4", status: "invaild" },
    ];
    const ds = mapPatientCardDashboard(rows, 161, {
      asOf: new Date("2026-12-25T00:00:00Z"),
    });
    expect(ds.stays.filter((s) => !s.dischargeTime)).toHaveLength(124);
    expect(ds.dataQuality?.droppedNonAdmittedRows).toBe(4);
  });

  it("未知状态 valid 保留计数警告；discharged 有出科时间为历史", () => {
    expect(classifyAdmissionStatus({ status: "valid" }, null)).toBe("unknown");
    expect(classifyAdmissionStatus(
      { status: "discharged" }, "2026-12-01T00:00:00Z",
    )).toBe("historical");
    expect(classifyAdmissionStatus({ status: "discharged" }, null))
      .toBe("non_admitted");
    expect(classifyAdmissionStatus({}, null)).toBe("absent");
    const ds = mapClinicalDataset({
      patients: [{ externalPatientId: "p1", age: 60, sex: "男" }],
      stays: [{
        externalStayId: "s1", externalPatientId: "p1", bed: "ICU-01",
        admitTime: "2026-12-01T00:00:00Z", status: "valid",
      }],
      observations: [], interventions: [],
    }, { asOf: new Date("2026-12-25T00:00:00Z") });
    expect(ds.stays).toHaveLength(1);
    expect(ds.dataQuality?.unknownAdmissionStatusRows).toBe(1);
  });

  it("科室编码脏值判定：干净逗号串合法，占位串整串脏", () => {
    expect(isDirtyDeptCode("3439,2927")).toBe(false);
    expect(isDirtyDeptCode("JJL000282")).toBe(false);
    expect(isDirtyDeptCode("配置时认真选择正确的科室,3439")).toBe(true);
    expect(isDirtyDeptCode("配置时认真选择正确的科室")).toBe(true);
    expect(cleanDeptCodes(["3439", "配置时认真选择正确的科室", "3439", "2927"]))
      .toEqual(["3439", "2927"]);
    expect(cleanGroupLabel("配置时认真选择正确的科室")).toBeNull();
    expect(cleanGroupLabel("重症一区")).toBe("重症一区");
  });

  it("科室统计脏医疗组标未知计数，CRRT 真实未知不显 0", () => {
    const stats = buildDepartmentStats({
      mode: "real", totalBeds: 161, alerts: [], qualityNote: "test",
      patients: [
        {
          patientId: "p1", bed: "B1", medicalGroup: "配置时认真选择正确的科室",
          losDays: 3, risk: "stable", sepsisTriggered: false,
          tags: [], pendingAlertCount: 0,
        },
        {
          patientId: "p2", bed: "B2", medicalGroup: "重症一区",
          losDays: 5, risk: "stable", sepsisTriggered: false,
          tags: [], pendingAlertCount: 0,
        },
      ],
    });
    expect(stats.unknownGroupPatients).toBe(1);
    expect(stats.groups.map((g) => g.group)).toContain("医疗组未知");
    expect(stats.operations.find((o) => o.label === "CRRT")?.count).toBeNull();
  });
});

describe("M6/M11/M13/M15 缺失显资料不足", () => {
  it("SOFA 子项稀疏：partial 下限、缺失器官单列、不完整", () => {
    const sofa = computeSofa({
      pfRatio: 150, respiratorySupport: null, platelets: null,
      bilirubin: null, map: 80,
      norepinephrineDose: null, epinephrineDose: null,
      dopamineDose: null, dobutamineDose: null,
      gcs: null, creatinine: null, urine: null,
    });
    expect(sofa.complete).toBe(false);
    expect(sofa.missingOrgans).toEqual(
      expect.arrayContaining(["凝血", "肝", "中枢", "肾"]),
    );
    expect(sofa.partialOrgans).toEqual(
      expect.arrayContaining(["呼吸", "心血管"]),
    );
    expect(sofa.subScores.find((s) => s.organ === "cns")?.score).toBeNull();
  });

  const workspace = (series: Record<string, { hour: number; value: number }[]>) =>
    buildWorkspace({
      mode: "real",
      patient: { id: "p1", name: "样例", age: 60, sex: "男", diagnosis: null },
      stay: {
        id: "s1", patientId: "p1", bed: "ICU-01",
        admitTime: "2026-12-01T00:00:00Z", archetype: "real",
      },
      series, interventions: [], latestHour: 47,
    });

  it("GCS 缺失未知不显 15；RASS/疼痛/Braden 未接入恒未知", () => {
    const ws = workspace({});
    const byKey = Object.fromEntries(
      ws.scoreAvailability.map((s) => [s.key, s]),
    );
    expect(byKey.gcs.value).toBeNull();
    expect(byKey.gcs.status).toBe("unknown");
    for (const key of ["rass", "pain", "braden"]) {
      expect(byKey[key].value).toBeNull();
      expect(byKey[key].status).toBe("not_connected");
    }
    expect(ws.unavailable.join("")).toContain("CRRT");
    expect(ws.unavailable.join("")).toContain("结构化事件未接入");
  });

  it("脓毒症结构化缺失：后端不可用显数据不足，不判未触发", () => {
    const result = classifySepsisStatus({
      triggered: false, paired: false, hasEpisode: false,
      sofaComplete: false, missing: ["SOFA"], earlyWarningLevel: "stable",
      backendSepsis: null,
    });
    expect(result.status).toBe("insufficient");
  });
});

describe("M12 出入量防回归", () => {
  it("真实模式入量/平衡未接入，尿量覆盖按实测小时不冒充满覆盖", () => {
    const ws = buildWorkspace({
      mode: "real",
      patient: { id: "p1", name: "样例", age: 60, sex: "男", diagnosis: null },
      stay: {
        id: "s1", patientId: "p1", bed: "ICU-01",
        admitTime: "2026-12-01T00:00:00Z", archetype: "real",
      },
      series: {
        urine: [
          { hour: 44, value: 30 }, { hour: 45, value: 40 },
          { hour: 46, value: 50 },
        ],
      },
      interventions: [], latestHour: 47,
    });
    expect(ws.fluidTotals.intake24).toBeNull();
    expect(ws.fluidTotals.output24).toBeNull();
    expect(ws.fluidTotals.balance24).toBeNull();
    expect(ws.fluidTotals.urine24).toBe(120);
    expect(ws.fluidTotals.coverageHours).toBe(3);
    expect(ws.fluids.every((f) => f.intake === null && f.balance === null))
      .toBe(true);
  });

  it("patient-card 24h 出入量汇总不拆造小时观测", () => {
    const ds = mapPatientCardDashboard([{
      id: "p1", patientId: "p1", name: "样例", gender: "男", age: 60,
      hisBed: "B1", status: "admitted",
      icuAdmissionTime: "2026-12-01T00:00:00Z",
      ioInMl: 2000, ioOutMl: 1500, urineMl: 1200, ioBalanceMl: 500,
      ioWindowStart: "2026-12-24T00:00:00Z",
      ioWindowEnd: "2026-12-25T00:00:00Z",
    }], 161, { asOf: new Date("2026-12-25T00:00:00Z") });
    expect(ds.observations).toHaveLength(0);
  });
});

describe("部署准备：env 完整性与启动自检", () => {
  it(".env.example 与代码实际读取 env 一一对应、无真实值", () => {
    const root = process.cwd();
    const example = readFileSync(join(root, ".env.example"), "utf8");
    const exampleKeys = new Set(
      [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]),
    );
    const codeKeys = new Set<string>();
    const scan = (dir: string) => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = readFileSync(join(root, path), "utf8");
          for (const m of text.matchAll(
            /process\.env\.([A-Z][A-Z0-9_]+)|timeoutEnvMs\("([A-Z][A-Z0-9_]+)"|env\.([A-Z][A-Z0-9_]+)/g,
          )) {
            codeKeys.add(m[1] ?? m[2] ?? m[3]);
          }
        }
      }
    };
    for (const dir of ["lib", "app", "scripts", "components"]) scan(dir);
    // deployment-check 以字符串键检查配置，同样计入代码读取
    const deploy = readFileSync(join(root, "lib/deployment-check.ts"), "utf8");
    for (const m of deploy.matchAll(/"([A-Z][A-Z0-9_]+)"/g)) {
      if (exampleKeys.has(m[1])) codeKeys.add(m[1]);
    }
    expect([...codeKeys].filter((k) => !exampleKeys.has(k))).toEqual([]);
    // Java 后端变量随单包同一 .env 注入，dashboard 代码不读取，单独列明
    const javaKeys = new Set(["DOCTOR_PASSWORD", "NURSE_PASSWORD", "QUALITY_PASSWORD",
      "SMARTCARE_MONGO_URI", "SMARTCARE_MONGO_USERNAME", "SMARTCARE_MONGO_PASSWORD",
      "SMARTCARE_MONGO_AUTH_SOURCE", "DATACENTER_MONGO_URI", "DATACENTER_MONGO_USERNAME",
      "DATACENTER_MONGO_PASSWORD", "DATACENTER_MONGO_AUTH_SOURCE",
      "SPRING_DATA_MONGODB_URI", "AUTHORIZED_DEPARTMENT", "DEMO_MODE", "CLINICAL_SOURCE_MODE",
      "SOURCE_REQUIRE_READ_ONLY_ACCOUNT", "SOURCE_ALLOW_NO_AUTH"]);
    expect([...exampleKeys].filter((k) => !codeKeys.has(k) && !javaKeys.has(k))).toEqual([]);
    expect([...javaKeys].filter((k) => !exampleKeys.has(k))).toEqual([]);
    expect(example).not.toMatch(/mongodb(\+srv)?:\/\/[^<\s]*:[^<\s@]+@/);
  });

  it("自检：demo 通过；real 缺必填阻断；齐全降级提示且不泄露值", () => {
    expect(deploymentCheck({ DATA_MODE: "demo" }).state).toBe("ok");
    const missing = deploymentCheck({ DATA_MODE: "real" });
    expect(missing.state).toBe("unconfigured");
    expect(missing.blockers).toContain("CLINICAL_API_BASE_URL");
    expect(missing.blockers).toContain("HOST_AUTH_VERIFY_URL");

    const secret = "TEST-SECRET-VALUE";
    const full = deploymentCheck({
      DATA_MODE: "real",
      CLINICAL_API_BASE_URL: "https://clinical.internal.example",
      CLINICAL_API_KIND: "patient-card",
      CLINICAL_DEPT_CODE: "3439",
      CLINICAL_API_TOKEN: secret,
      HOST_ALLOWED_ORIGINS: "https://host.internal.example",
      HOST_AUTH_VERIFY_URL: "https://host.internal.example/verify",
    });
    expect(full.state).toBe("degraded");
    expect(full.blockers).toEqual([]);
    expect(JSON.stringify(full)).not.toContain(secret);
    expect(JSON.stringify(full)).not.toContain("clinical.internal.example");

    const dirty = deploymentCheck({
      DATA_MODE: "real",
      CLINICAL_API_BASE_URL: "https://clinical.internal.example",
      CLINICAL_API_KIND: "patient-card",
      CLINICAL_DEPT_CODE: "配置时认真选择正确的科室",
      HOST_ALLOWED_ORIGINS: "https://host.internal.example",
      HOST_AUTH_VERIFY_URL: "https://host.internal.example/verify",
    });
    expect(dirty.blockers).toContain("CLINICAL_DEPT_CODE");
    expect(deploymentCheck({ DATA_MODE: "bogus" }).state).toBe("invalid");
  });
});
