import { describe, expect, it } from "vitest";
import { getQualityAdapter, mapJavaIcu05Summary, qualityConfigured } from "../lib/quality-adapter";

const body = (over: Record<string, unknown> = {}) => ({
  code: "OK",
  data: {
    ruleVersion: "ICU-05 v3", days: 7, screened: 10,
    strictDenominator: 4, formalCompleted: 3, formalIncomplete: 1,
    unknownCompletion: 0, pendingReview: 2, notEvaluable: 1,
    dataMissing: 0, rawDenominator: 10, excluded: 1,
    denominatorComplete: true,
    windows: [{ key: "1h", met: 3, notMet: 1, unknown: 0, inProgress: 0 }],
    cases: [{
      patientId: "p1", bed: "3", label: "张某", candidateStatus: "confirmed",
      windows: [{ key: "1h", state: "met" }], failReasons: [],
    }, {
      patientId: "p2", bed: "5", label: "李某", candidateStatus: "pending_review",
      windows: [], failReasons: [],
    }],
    ...over,
  },
});

describe("Java ICU-05 汇总映射（单服务，无 quality Python）", () => {
  it("严格分母：pending 不进分母，完成率=完成/严格分母", () => {
    const s = mapJavaIcu05Summary(body());
    expect(s.source).toBe("sepsis-java");
    expect(s.denominator).toBe(4);
    expect(s.pendingReview).toBe(2);
    expect(s.rate).toBe(75);
    expect(s.rateStatus).toBe("ok");
    expect(s.patients[1].candidateStatus).toBe("pending_review");
  });
  it("分母 0 不可评估不显 0%", () => {
    const s = mapJavaIcu05Summary(body({
      strictDenominator: 0, formalCompleted: 0, formalIncomplete: 0,
    }));
    expect(s.rate).toBeNull();
    expect(s.rateStatus).toBe("not_evaluable_zero_denominator");
  });
  it("来源不完整抑制完成率", () => {
    const s = mapJavaIcu05Summary(body({ denominatorComplete: false }));
    expect(s.rate).toBeNull();
    expect(s.rateSuppressed).toBe(true);
  });
});

describe("质控后端选择", () => {
  it("非 sepsis-java 后端不走 Java 内算、不声称已配置", () => {
    const old = { ...process.env };
    try {
      delete process.env.QUALITY_API_BASE_URL;
      process.env.CLINICAL_API_BASE_URL = "http://127.0.0.1:8081";
      process.env.CLINICAL_API_KIND = "patient-card";
      expect(getQualityAdapter()).toBeNull();
      expect(qualityConfigured()).toBe(false);
      process.env.CLINICAL_API_KIND = "sepsis-java";
      expect(getQualityAdapter()).not.toBeNull();
      expect(qualityConfigured()).toBe(true);
    } finally { process.env = old; }
  });
});
