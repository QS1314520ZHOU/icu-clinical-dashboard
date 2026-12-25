import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as patientsGET } from "@/app/api/patients/route";
import { GET as patientGET } from "@/app/api/patients/[id]/route";
import { GET as scoresGET } from "@/app/api/patients/[id]/scores/route";
import { GET as observationsGET } from "@/app/api/patients/[id]/observations/route";
import { GET as alertsGET } from "@/app/api/alerts/route";
import { PATCH as alertPATCH } from "@/app/api/alerts/[id]/route";
import { GET as riskGET } from "@/app/api/risk/route";
import { GET as timelineGET } from "@/app/api/timeline/route";
import { GET as replayGET } from "@/app/api/replay/route";
import { GET as qualityGET } from "@/app/api/quality/route";
import { GET as departmentGET } from "@/app/api/department/route";
import { GET as dataQualityGET } from "@/app/api/data-quality/route";
import { GET as streamGET } from "@/app/api/realtime/stream/route";

/**
 * 宿主授权后端读权限闭环：全部调用真实 API Route Handler。
 * 宿主校验服务与临床后端均为可控模拟（mock fetch），验证的是
 * 服务端校验逻辑，不是真实医院宿主联调；DEMO 为模拟宿主预设。
 */

const ALL_PERMISSIONS = [
  "page:read", "alert:read", "alert:write", "agent:use", "quality:read",
];

interface Grant {
  permissions: string[];
  deptCodes: string[];
  patientId?: string;
  stayId?: string;
  expiresAt?: string;
}

/** 可控模拟宿主：令牌 → 授权结果；撤销/过期/超时/坏 JSON 均可模拟 */
const hostState = {
  grants: new Map<string, Grant>(),
  verifyCalls: 0,
  mode: "normal" as "normal" | "timeout" | "invalid-json" | "http-500",
};

const now = Date.now();
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const DATASET = {
  totalBeds: 2,
  patients: [
    { externalPatientId: "e1", name: "模拟患者甲", sex: "男", diagnosis: "模拟诊断" },
    { externalPatientId: "e2", name: "模拟患者乙", sex: "女", diagnosis: "模拟诊断" },
  ],
  stays: [
    {
      externalStayId: "s1-old", externalPatientId: "e1", bed: "ICU-09",
      admitTime: iso(-20 * 86400_000), dischargeTime: iso(-15 * 86400_000),
    },
    {
      externalStayId: "s1", externalPatientId: "e1", bed: "ICU-01",
      admitTime: iso(-2 * 86400_000),
    },
    {
      externalStayId: "s2", externalPatientId: "e2", bed: "ICU-02",
      admitTime: iso(-86400_000),
    },
  ],
  observations: [
    { externalStayId: "s1", code: "hr", time: iso(-3600_000), value: 88, unit: "bpm" },
    { externalStayId: "s1", code: "map", time: iso(-3600_000), value: 72, unit: "mmHg" },
    { externalStayId: "s2", code: "hr", time: iso(-3600_000), value: 95, unit: "bpm" },
  ],
  interventions: [],
};

const router = vi.fn(async (url: string, init?: RequestInit) => {
  const href = String(url);
  if (href.startsWith("https://host.example/verify")) {
    hostState.verifyCalls++;
    if (hostState.mode === "timeout") {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    }
    if (hostState.mode === "invalid-json") {
      return new Response("not-json", { status: 200 });
    }
    if (hostState.mode === "http-500") {
      return new Response("{}", { status: 500 });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as { grantToken?: string };
    const grant = body.grantToken ? hostState.grants.get(body.grantToken) : undefined;
    if (!grant) return new Response("{}", { status: 401 });
    return Response.json(grant);
  }
  if (href.includes("/api/clinical/dataset")) return Response.json(DATASET);
  if (href.includes("/api/clinical/alerts")) {
    return new Response("{}", { status: 404 }); // 未提供预警接口 → 本地规则标注
  }
  return new Response("{}", { status: 404 });
});

function stubRealMode() {
  vi.stubEnv("DATA_MODE", "real");
  vi.stubEnv("HOST_AUTH_VERIFY_URL", "https://host.example/verify");
  vi.stubEnv("HOST_AUTH_VERIFY_TIMEOUT_MS", "50");
  vi.stubEnv("CLINICAL_DEPT_CODE", "ICU");
  vi.stubEnv("CLINICAL_API_BASE_URL", "https://clinical.example");
  vi.stubEnv("CLINICAL_API_KIND", "clinical");
  vi.stubEnv("CLINICAL_API_TOKEN", "");
  vi.stubEnv("QUALITY_API_BASE_URL", "");
  vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
  vi.stubEnv("MONGODB_URI", "");
}

const req = (path: string, token?: string, headers: Record<string, string> = {}) =>
  new NextRequest(`http://x${path}`, {
    headers: {
      ...(token ? { "x-host-grant-token": token } : {}),
      ...headers,
    },
  });

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  hostState.grants = new Map([
    ["full-token", { permissions: ALL_PERMISSIONS, deptCodes: ["ICU"] }],
    ["readonly-token", { permissions: ["page:read", "alert:read"], deptCodes: ["ICU"] }],
    ["other-dept-token", { permissions: ALL_PERMISSIONS, deptCodes: ["CCU"] }],
    ["expired-token", {
      permissions: ALL_PERMISSIONS, deptCodes: ["ICU"],
      expiresAt: iso(-3600_000),
    }],
  ]);
  hostState.verifyCalls = 0;
  hostState.mode = "normal";
  vi.stubGlobal("fetch", router);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** 以全权限令牌读取患者列表，取得内部患者/stay id（不猜测映射结果） */
async function discoverIds() {
  const list = await (await patientsGET(req("/api/patients", "full-token"))).json();
  const first = list.patients[0];
  const second = list.patients[1];
  const detail = await (await patientGET(
    req(`/api/patients/${first.id}`, "full-token"), withId(first.id),
  )).json();
  return {
    patientA: first.id as string,
    patientB: second.id as string,
    stayA: detail.stay.id as string,
    otherStayA: (detail.stays as { id: string }[])
      .find((s) => s.id !== detail.stay.id)!.id,
  };
}

describe("真实模式无宿主令牌：患者数据 GET 全部 401", () => {
  beforeEach(stubRealMode);

  it("患者列表/详情/监测/评分无令牌 401", async () => {
    expect((await patientsGET(req("/api/patients"))).status).toBe(401);
    expect((await patientGET(req("/api/patients/p1"), withId("p1"))).status).toBe(401);
    expect((await observationsGET(
      req("/api/patients/p1/observations"), withId("p1"),
    )).status).toBe(401);
    expect((await scoresGET(
      req("/api/patients/p1/scores"), withId("p1"),
    )).status).toBe(401);
  });

  it("预警/风险/时间轴/回放无令牌 401", async () => {
    expect((await alertsGET(req("/api/alerts"))).status).toBe(401);
    expect((await riskGET(req("/api/risk"))).status).toBe(401);
    expect((await timelineGET(req("/api/timeline?patient=p1"))).status).toBe(401);
    expect((await replayGET(req("/api/replay?hour=0"))).status).toBe(401);
  });

  it("质控/科室/数据质量无令牌 401（省略 deptCode 不能绕过）", async () => {
    expect((await qualityGET(req("/api/quality"))).status).toBe(401);
    expect((await departmentGET(req("/api/department"))).status).toBe(401);
    expect((await dataQualityGET(req("/api/data-quality"))).status).toBe(401);
    expect((await streamGET(req("/api/realtime/stream"))).status).toBe(401);
  });

  it("令牌放在 URL 中拒绝，响应不回显令牌", async () => {
    const res = await patientsGET(
      req("/api/patients?grantToken=full-token", "full-token"),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("full-token");
  });
});

describe("真实模式有效令牌与范围校验（模拟宿主校验）", () => {
  beforeEach(stubRealMode);

  it("有效令牌且科室匹配：列表/详情/预警/科室/数据质量允许读取", async () => {
    const list = await patientsGET(req("/api/patients", "full-token"));
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(body.patients).toHaveLength(2);
    const id = body.patients[0].id;
    expect((await patientGET(
      req(`/api/patients/${id}`, "full-token"), withId(id),
    )).status).toBe(200);
    expect((await alertsGET(req("/api/alerts", "full-token"))).status).toBe(200);
    expect((await departmentGET(req("/api/department", "full-token"))).status).toBe(200);
    expect((await dataQualityGET(req("/api/data-quality", "full-token"))).status).toBe(200);
    // 质控规则源未接通为 503，但已通过授权（非 401/403）
    expect((await qualityGET(req("/api/quality", "full-token"))).status).toBe(503);
    // 逐请求服务端校验，不缓存授权
    expect(hostState.verifyCalls).toBeGreaterThanOrEqual(6);
  });

  it("只读权限可读不可处置预警", async () => {
    expect((await patientsGET(req("/api/patients", "readonly-token"))).status).toBe(200);
    expect((await alertsGET(req("/api/alerts", "readonly-token"))).status).toBe(200);
    const patch = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH",
        headers: { "x-host-grant-token": "readonly-token" },
        body: JSON.stringify({ status: "acknowledged" }),
      }),
      withId("a1"),
    );
    expect(patch.status).toBe(403);
    // 只读无 quality:read，质控拒绝
    expect((await qualityGET(req("/api/quality", "readonly-token"))).status).toBe(403);
  });

  it("其他科室授权访问 ICU 资源 403", async () => {
    const { patientA } = await discoverIds();
    expect((await patientsGET(req("/api/patients", "other-dept-token"))).status).toBe(403);
    expect((await patientGET(
      req(`/api/patients/${patientA}`, "other-dept-token"), withId(patientA),
    )).status).toBe(403);
    expect((await departmentGET(
      req("/api/department", "other-dept-token"),
    )).status).toBe(403);
  });

  it("患者限定授权：其他患者 403，列表只见授权患者，聚合拒绝", async () => {
    const { patientA, patientB } = await discoverIds();
    hostState.grants.set("patient-token", {
      permissions: ALL_PERMISSIONS, deptCodes: ["ICU"], patientId: patientA,
    });
    expect((await patientGET(
      req(`/api/patients/${patientA}`, "patient-token"), withId(patientA),
    )).status).toBe(200);
    expect((await patientGET(
      req(`/api/patients/${patientB}`, "patient-token"), withId(patientB),
    )).status).toBe(403);
    expect((await scoresGET(
      req(`/api/patients/${patientB}/scores`, "patient-token"), withId(patientB),
    )).status).toBe(403);
    expect((await timelineGET(
      req(`/api/timeline?patient=${patientB}`, "patient-token"),
    )).status).toBe(403);
    const list = await (await patientsGET(req("/api/patients", "patient-token"))).json();
    expect(list.patients.map((p: { id: string }) => p.id)).toEqual([patientA]);
    expect((await departmentGET(req("/api/department", "patient-token"))).status).toBe(403);
    expect((await qualityGET(req("/api/quality", "patient-token"))).status).toBe(403);
    expect((await dataQualityGET(
      req("/api/data-quality", "patient-token"),
    )).status).toBe(403);
  });

  it("stay 限定授权：其他住院记录 403，授权 stay 可读且不透出其他 stay", async () => {
    const { patientA, stayA, otherStayA } = await discoverIds();
    hostState.grants.set("stay-token", {
      permissions: ALL_PERMISSIONS, deptCodes: ["ICU"],
      patientId: patientA, stayId: stayA,
    });
    const ok = await patientGET(
      req(`/api/patients/${patientA}?stay=${stayA}`, "stay-token"), withId(patientA),
    );
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.stays.map((s: { id: string }) => s.id)).toEqual([stayA]);
    expect((await patientGET(
      req(`/api/patients/${patientA}?stay=${otherStayA}`, "stay-token"),
      withId(patientA),
    )).status).toBe(403);
    expect((await observationsGET(
      req(`/api/patients/${patientA}/observations?stay=${otherStayA}`, "stay-token"),
      withId(patientA),
    )).status).toBe(403);
  });

  it("修改 deptCode 不能扩大范围，省略 deptCode 不能绕过", async () => {
    expect((await departmentGET(
      req("/api/department?deptCode=CCU", "full-token"),
    )).status).toBe(403);
    expect((await dataQualityGET(
      req("/api/data-quality?deptCode=CCU", "full-token"),
    )).status).toBe(403);
    expect((await qualityGET(
      req("/api/quality?deptCode=CCU", "full-token"),
    )).status).toBe(403);
    // 患者列表携带越权 deptCode 在授权层即拒绝，不返回数据
    const list = await patientsGET(req("/api/patients?deptCode=CCU", "full-token"));
    expect(list.status).toBe(403);
    expect(await list.text()).not.toContain("模拟患者");
    // 无参数仍按资源科室校验：其他科室授权无参数也拒绝
    expect((await departmentGET(
      req("/api/department", "other-dept-token"),
    )).status).toBe(403);
  });

  it("资源科室未知（未配置 CLINICAL_DEPT_CODE）拒绝读取，不默认全科", async () => {
    vi.stubEnv("CLINICAL_DEPT_CODE", "");
    const res = await patientsGET(req("/api/patients", "full-token"));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("host_department_denied");
  });

  it("校验服务超时/无效 JSON/500 均拒绝", async () => {
    hostState.mode = "timeout";
    expect((await patientsGET(req("/api/patients", "full-token"))).status).toBe(502);
    hostState.mode = "invalid-json";
    expect((await patientsGET(req("/api/patients", "full-token"))).status).toBe(502);
    hostState.mode = "http-500";
    expect((await patientsGET(req("/api/patients", "full-token"))).status).toBe(502);
  });

  it("授权过期拒绝；撤销后再次请求拒绝（逐请求校验）", async () => {
    expect((await patientsGET(req("/api/patients", "expired-token"))).status).toBe(401);
    expect((await patientsGET(req("/api/patients", "full-token"))).status).toBe(200);
    hostState.grants.delete("full-token"); // 宿主撤销
    expect((await patientsGET(req("/api/patients", "full-token"))).status).toBe(401);
  });

  it("真实模式不回退 DEMO：无令牌响应无演示患者，模拟预设头无效", async () => {
    const res = await patientsGET(req("/api/patients", undefined, {
      "x-dashboard-demo-host": "full",
    }));
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toContain("模拟患者");
    expect(text).not.toContain('"mode":"demo"');
  });
});

describe("DEMO 模拟宿主预设", () => {
  beforeEach(() => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
  });
  const demoReq = (path: string, preset: string) =>
    req(path, undefined, { "x-dashboard-demo-host": preset });

  it("全权限预设正常读取", async () => {
    expect((await patientsGET(demoReq("/api/patients", "full"))).status).toBe(200);
    expect((await alertsGET(demoReq("/api/alerts", "full"))).status).toBe(200);
    expect((await qualityGET(demoReq("/api/quality", "full"))).status).toBe(200);
    expect((await departmentGET(demoReq("/api/department", "full"))).status).toBe(200);
    expect((await dataQualityGET(demoReq("/api/data-quality", "full"))).status).toBe(200);
  });

  it("只读预设允许只读、拒绝写入与质控", async () => {
    expect((await patientsGET(demoReq("/api/patients", "readonly"))).status).toBe(200);
    expect((await alertsGET(demoReq("/api/alerts", "readonly"))).status).toBe(200);
    expect((await qualityGET(demoReq("/api/quality", "readonly"))).status).toBe(403);
    const patch = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH",
        headers: { "x-dashboard-demo-host": "readonly" },
        body: JSON.stringify({ status: "acknowledged" }),
      }),
      withId("a1"),
    );
    expect(patch.status).toBe(403);
  });

  it("其他科室预设拒绝访问 ICU 资源（含省略 deptCode）", async () => {
    expect((await patientsGET(demoReq("/api/patients", "other-dept"))).status).toBe(403);
    expect((await alertsGET(demoReq("/api/alerts", "other-dept"))).status).toBe(403);
    expect((await departmentGET(demoReq("/api/department", "other-dept"))).status).toBe(403);
    expect((await dataQualityGET(
      demoReq("/api/data-quality", "other-dept"),
    )).status).toBe(403);
    expect((await qualityGET(demoReq("/api/quality", "other-dept"))).status).toBe(403);
    expect((await riskGET(demoReq("/api/risk", "other-dept"))).status).toBe(403);
    expect((await replayGET(demoReq("/api/replay?hour=0", "other-dept"))).status).toBe(403);
  });

  it("会话过期预设拒绝读取", async () => {
    expect((await patientsGET(demoReq("/api/patients", "expired"))).status).toBe(401);
  });
});
