import { describe, expect, it, vi, afterEach } from "vitest";
import { computeQsofa, computeSofa } from "@/lib/sofa";
import {
  electrolytesLowFlag, extubationRiskChecks, mnutricScore, pnDecisionCheck, refeedingRiskCheck,
} from "@/lib/nutrition-respiratory";
import { validateLlmDraft } from "@/lib/ai-features";
import { scrubSensitiveText } from "@/lib/ai-provider";
import { parseAsOf, scopeGuard } from "@/lib/api-helpers";
import { bundleCountdown } from "@/lib/clinical-checks";
import { mapJavaIcu05Summary } from "@/lib/quality-adapter";
import { validTime } from "@/lib/adapters/mapping";
import { HttpClinicalAdapter } from "@/lib/adapters";
import type { HostAuthorizationContext } from "@/lib/host-bridge";
import type { Intervention } from "@/lib/types";

describe("审计整改：异常值不算分不冒充正常", () => {
  it("SOFA/qSOFA NaN 与超范围按缺失，不给满分/完整", () => {
    const sofa = computeSofa({
      pfRatio: NaN, respiratorySupport: true, platelets: NaN, bilirubin: -1,
      map: NaN, norepinephrineDose: NaN, epinephrineDose: 0,
      dopamineDose: 0, dobutamineDose: 0, gcs: 99, creatinine: NaN, urine: null,
    });
    expect(sofa.complete).toBe(false);
    expect(sofa.subScores.every((s) => s.score === null || s.partial)).toBe(true);
    expect(sofa.subScores.map((s) => s.basis).join("")).not.toContain("NaN");
    const q = computeQsofa({ rr: NaN, sbp: NaN, gcs: 14.5 });
    expect(q.complete).toBe(false);
    expect(q.items.every((i) => i.hit === null)).toBe(true);
  });

  it("拔管液体平衡 NaN 未知、mNUTRIC 超范围不给假分、再喂养无效值不判平稳", () => {
    const checks = extubationRiskChecks({
      age: 60, ventHours: 10, cough: "强", secretions: "少",
      fluidBalance24: NaN, pfRatio: 300,
    });
    expect(checks.find((c) => c.label === "液体正平衡")?.level).toBe("unknown");
    expect(checks.map((c) => c.detail).join("")).not.toContain("NaN");
    expect(mnutricScore({
      age: 200, apache2: 999, sofa: 99, comorbidities: 2.5, preIcuDays: 1,
    }).score).toBeNull();
    expect(refeedingRiskCheck(
      { age: null, bmi: NaN, weightLossPct3m: -5, intakePctNormal: 999, diseaseSeverity: null },
      false,
    ).level).toBe("unknown");
  });

  it("电解质低限逐项阈值：钾 3.0 偏低不被 0.8 统一阈值漏报", () => {
    expect(electrolytesLowFlag(0.95, 3.0, 0.82)).toBe(true);
    expect(electrolytesLowFlag(0.95, 3.9, 0.82)).toBe(false);
    expect(electrolytesLowFlag(0.95, null, 0.82)).toBeNull();
  });

  it("全肠外不冒充肠内达标", () => {
    const check = pnDecisionCheck({
      icuDays: 10, route: "肠外", attainmentPct: 90, nrsScore: 3, parenteralPct: null,
    });
    expect(check.detail).toContain("全肠外");
    expect(check.detail).not.toContain("肠内达标");
  });

  it("Bundle 倒计时多巴酚丁胺不算升压药完成", () => {
    const interventions = [{
      id: "i1", stayId: "s1", type: "dobutamine", label: "多巴酚丁胺",
      startHour: 10, endHour: null, dose: 5, doseUnit: "µg/kg/min", note: "",
    }] as Intervention[];
    const result = bundleCountdown({
      episodeHour: 10, nowHour: 10.5, interventions, lactateHours: [10], mapLatest: 60,
    });
    const vaso = result.items.find((i) => i.code === "vasopressor");
    expect(vaso?.doneHour).toBeNull();
    expect(vaso?.status).toBe("due");
  });
});

describe("审计整改：AI 数字校验与脱敏", () => {
  it("中文数字后接左右/余/的水平同样校验", () => {
    expect(validateLlmDraft("乳酸三点五左右，待人工审核。", "乳酸 2.0 mmol/L").ok).toBe(false);
    expect(validateLlmDraft("心率一百二十余次，待人工审核。", "心率 80 次").ok).toBe(false);
    expect(validateLlmDraft("一般情况可，两侧呼吸音清，待人工审核。", "心率 80 次").ok).toBe(true);
  });

  it("点分隔电话/身份证/分组长数字脱敏，临床小数不受影响", () => {
    const out = scrubSensitiveText(
      "电话138.1234.5678 证件110101.19900101.1234 卡6222.0212.3456.7890 乳酸2.5");
    expect(out).not.toContain("138");
    expect(out).not.toContain("110101");
    expect(out).not.toContain("6222");
    expect(out).toContain("乳酸2.5");
  });
});

describe("审计整改：授权终检与时间解析", () => {
  it("stay 限定授权下资源 stay 缺失终检拒绝，预检不误伤", () => {
    const context = {
      state: "authorized", source: "host", demo: false,
      permissions: ["alert:write"], deptCodes: ["ICU"],
      patientId: "p1", stayId: "s1", subjectLabel: null, roleLabel: null,
      expiresAt: null, verifiedByBackend: true,
    } as HostAuthorizationContext;
    expect(scopeGuard(context, "p1", undefined)).toBeNull();
    expect(scopeGuard(context, "p1", undefined, { requireStay: true })?.status).toBe(403);
    expect(scopeGuard(context, "p1", "s1", { requireStay: true })).toBeNull();
    expect(scopeGuard(context, "p1", "s2", { requireStay: true })?.status).toBe(403);
  });

  it("asOf 非 Z 偏移非法日期/24:00 拒绝，合法偏移通过", () => {
    expect(parseAsOf("2026-02-31T00:00:00+08:00")).toBe("invalid");
    expect(parseAsOf("2026-01-01T24:00:00+08:00")).toBe("invalid");
    expect(parseAsOf("2026-01-01T00:00:00+15:00")).toBe("invalid");
    expect(parseAsOf("2026-01-01T08:00:00+08:00")).toBeInstanceOf(Date);
    expect(validTime("2026-02-31T00:00:00Z")).toBeNull();
    expect(validTime("2026-01-01T24:00:00Z")).toBeNull();
  });
});

describe("审计整改：质控版本与分页完整性", () => {
  it("Java ICU-05 无 ruleVersion 抑制完成率，pending 不进分母不变", () => {
    const s = mapJavaIcu05Summary({ data: {
      days: 7, strictDenominator: 4, formalCompleted: 3, formalIncomplete: 1,
      unknownCompletion: 0, pendingReview: 2, denominatorComplete: true,
    } });
    expect(s.rate).toBeNull();
    expect(s.denominator).toBe(4);
    expect(s.pendingReview).toBe(2);
  });

  afterEach(() => { vi.unstubAllEnvs(); });

  it("患者分页 total 缺失时满页继续翻页，不截断", async () => {
    vi.stubEnv("CLINICAL_API_KIND", "sepsis-java");
    const mk = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({
      id: `jp${from + i}`, encounterId: `je${from + i}`, label: "样例",
      bed: `B${from + i}`, admittedAt: "2026-01-01T00:00:00Z",
    }));
    const fetchFn = vi.fn(async (url: string) => {
      const json = (data: unknown) => ({
        ok: true, status: 200, headers: new Headers(),
        text: async () => JSON.stringify({ code: "OK", data }),
      });
      if (url.includes("/api/v1/patients?page=0")) return json({ items: mk(100, 0) });
      if (url.includes("/api/v1/patients?page=1")) return json({ items: mk(1, 100) });
      if (url.includes("/clinical-data")) return json({ items: [] });
      if (url.includes("/ward-priority")) return json({ cases: [] });
      if (url.includes("/models/status")) return json({ available: false });
      if (url.includes("/api/v1/alerts")) return json({ items: [], total: 0 });
      return { ok: false, status: 404, headers: new Headers(), text: async () => "{}" };
    });
    const adapter = new HttpClinicalAdapter(
      "http://backend.example", "token", "ICU",
      fetchFn as unknown as typeof fetch,
    );
    const overview = await adapter.getOverview();
    expect(overview.occupied).toBe(101);
  });
});
