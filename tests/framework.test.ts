import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as patientsGET } from "@/app/api/patients/route";
import { GET as alertsGET } from "@/app/api/alerts/route";
import { PATCH as alertPATCH } from "@/app/api/alerts/[id]/route";
import { POST as agentPOST } from "@/app/api/agent/route";
import { GET as observationsGET } from "@/app/api/patients/[id]/observations/route";
import { HttpClinicalAdapter } from "@/lib/adapters";
import {
  clinicalApiKind, datasourceStatus, timeoutEnvMs,
} from "@/lib/datasource";
import { loadSelected } from "@/lib/platform-data";
import { bedText, diagnosisText, nameText } from "@/lib/display-text";
import { buildDepartmentStats } from "@/lib/department-stats";

/**
 * 功能框架回归：路由参数校验/分页排序/错误码、缺失展示、
 * 深链患者不存在不换人、真实预警错误不被本地规则掩盖。
 * 全部为演示数据与契约 fixture，非真实联调。
 */
afterEach(() => vi.unstubAllEnvs());

describe("路由层契约", () => {
  it("patients 未知参数与 hour/asOf 冲突返回 400 带 code", async () => {
    const unknown = await patientsGET(
      new NextRequest("http://x/api/patients?bogus=1"));
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).code).toBe("bad_request");
    const conflict = await patientsGET(new NextRequest(
      "http://x/api/patients?hour=1&asOf=2026-01-01T00:00:00Z"));
    expect(conflict.status).toBe(400);
  });

  it("patients 分页与稳定排序可用", async () => {
    const res = await patientsGET(
      new NextRequest("http://x/api/patients?sort=bed&page=0&size=5"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patients).toHaveLength(5);
    expect(body.total).toBeGreaterThan(5);
    const beds = body.patients.map((p: { bed: string }) => p.bed);
    expect(beds).toEqual([...beds].sort());
  });

  it("alerts sort 参数校验与默认等级排序", async () => {
    const bad = await alertsGET(new NextRequest("http://x/api/alerts?sort=nope"));
    expect(bad.status).toBe(400);
    const res = await alertsGET(new NextRequest("http://x/api/alerts?size=100"));
    const body = await res.json();
    expect(body.sort).toBe("level");
    const rank = { high: 3, warn: 2, watch: 1, stable: 0 } as const;
    const levels = body.alerts.map((a: { level: keyof typeof rank }) => rank[a.level]);
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
  });

  it("observations 分页返回 total/page/size 且排序稳定", async () => {
    const res = await observationsGET(
      new NextRequest("http://x/api/patients/p01/observations?code=hr&page=1&size=10"),
      { params: Promise.resolve({ id: "p01" }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBeGreaterThan(10);
    expect(body.count).toBe(10);
    expect(body.page).toBe(1);
    const hours = body.observations.map((o: { hour: number }) => o.hour);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
  });

  it("预警解除必须填原因，handledBy 类型校验", async () => {
    const noReason = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH", body: JSON.stringify({ status: "resolved" }),
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    expect(noReason.status).toBe(400);
    const badActor = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH",
        body: JSON.stringify({ status: "acknowledged", handledBy: 123 }),
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    expect(badActor.status).toBe(400);
  });

  it("agent 入参类型与长度校验", async () => {
    const res = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      body: JSON.stringify({ patientId: 123, question: "x" }),
    }));
    expect(res.status).toBe(400);
    const long = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      body: JSON.stringify({ patientId: "p01", question: "问".repeat(2001) }),
    }));
    expect(long.status).toBe(400);
  });
});

describe("缺失与深链", () => {
  it("姓名/床位/诊断缺失中文展示不伪造", () => {
    expect(nameText(null)).toBe("姓名未知");
    expect(bedText(null)).toBe("床位未知");
    expect(diagnosisText("")).toBe("诊断未知");
    expect(nameText("张三")).toBe("张三");
  });

  it("深链患者不存在明确标记，不静默换成第一位", async () => {
    const bundle = await loadSelected("不存在的患者id");
    expect(bundle.patientNotFound).toBe("不存在的患者id");
    expect(bundle.selectedItem).toBeNull();
    expect(bundle.detail).toBeNull();
  });
});

describe("配置与真实错误不掩盖", () => {
  it("未探活不声称已连接；非法 kind 与超时配置校验", () => {
    vi.stubEnv("DATA_MODE", "real");
    vi.stubEnv("CLINICAL_API_BASE_URL", "http://backend.example");
    expect(datasourceStatus().state).toBe("unavailable");
    expect(datasourceStatus({ ok: true }).state).toBe("connected");
    vi.stubEnv("CLINICAL_API_KIND", "sepsis-jav");
    expect(() => clinicalApiKind()).toThrow(/CLINICAL_API_KIND/);
    vi.stubEnv("CLINICAL_API_TIMEOUT_MS", "abc");
    expect(timeoutEnvMs("CLINICAL_API_TIMEOUT_MS")).toBe(8000);
  });

  it("clinical 预警接口 403 上抛，404 才降级本地规则并标注 origin", async () => {
    vi.stubEnv("CLINICAL_API_KIND", "clinical");
    const dataset = {
      totalBeds: 1, patients: [{ externalPatientId: "e1", name: "样例" }],
      stays: [{
        externalStayId: "s1", externalPatientId: "e1", bed: "ICU-01",
        admitTime: "2026-01-01T08:00:00+08:00",
      }],
      observations: [], interventions: [],
    };
    const makeFetch = (alertStatus: number) => vi.fn(async (url: string) => ({
      ok: url.includes("/alerts") ? alertStatus === 200 : true,
      status: url.includes("/alerts") ? alertStatus : 200,
      json: async () => (url.includes("/alerts") ? {} : dataset),
    }));
    const forbidden = new HttpClinicalAdapter(
      "http://backend.example", null, null,
      makeFetch(403) as unknown as typeof fetch,
    );
    await expect(forbidden.getAlerts({})).rejects.toMatchObject({ httpStatus: 403 });
    const missing = new HttpClinicalAdapter(
      "http://backend.example", null, null,
      makeFetch(404) as unknown as typeof fetch,
    );
    const alerts = await missing.getAlerts({});
    expect(alerts.every((a) => a.origin === "local-rule")).toBe(true);
  });
});

describe("科室演示流量不为负", () => {
  it("转入/转出/出院均为非负整数", () => {
    const stats = buildDepartmentStats({
      mode: "demo", totalBeds: 14,
      patients: [{ patientId: "p01", bed: "ICU-01", medicalGroup: null, losDays: 2, risk: "high", sepsisTriggered: true, tags: [], pendingAlertCount: 1 }],
      alerts: [], qualityNote: "test",
    });
    for (const v of [stats.transfersIn, stats.transfersOut, stats.dischargesToday]) {
      expect(v).not.toBeNull();
      expect(v!).toBeGreaterThanOrEqual(0);
    }
  });
});
