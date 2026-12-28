import React, { createElement } from "react";

(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import {
  AlertsPageClient, DepartmentPageClient, OverviewPageClient,
  PatientPageClient, QualityPageClient, SelectedPageClient,
  TimelinePageClient,
} from "@/components/AuthorizedPages";
import { AuthorizedGate } from "@/components/AuthorizedData";
import ReplayBoard from "@/components/ReplayBoard";
import {
  LoadGuard, authFingerprint, canLoadHostData, hostFetchJson,
} from "@/lib/host-data";
import {
  demoHostContext, demoHostPreset, effectiveHostContext,
  uninitializedHostContext, type HostAuthorizationContext,
} from "@/lib/host-bridge";
import { GET as patientsGET } from "@/app/api/patients/route";
import { GET as patientGET } from "@/app/api/patients/[id]/route";
import { POST as agentPOST } from "@/app/api/agent/route";

/**
 * SSR 数据出口整改验收：页面骨架不含患者数据、授权后经受保护 API 加载、
 * 过期/撤销清数据、旧请求不回写、Agent stay 范围。
 * 页面用真实组件 renderToString（SSR 输出）；API 用真实 Route Handler；
 * 宿主校验/临床后端/AI 为可控模拟，非真实医院联调。
 */

const SEED_MARKERS = [
  "王建国", "李秀英", "张伟", "刘芳",
  "肺部感染、脓毒性休克", "重症肺炎、ARDS", "ICU-01", "ICU-02",
];

function expectNoPatientData(html: string, label: string) {
  for (const marker of SEED_MARKERS) {
    expect(html, `${label} 不得含患者数据 ${marker}`).not.toContain(marker);
  }
  expect(html, `${label} 不得含 SOFA 数值`).not.toMatch(/SOFA\s*[≥]?\d/);
}

const authorizedContext = (
  overrides: Partial<HostAuthorizationContext> = {},
): HostAuthorizationContext => ({
  ...demoHostContext(demoHostPreset("full")!),
  demo: false, source: "host", ...overrides,
});

describe("1/2 未授权页面 HTML/RSC 骨架无患者数据", () => {
  it("全部页面客户端组件 SSR 输出只有骨架", () => {
    const pages: [string, ReturnType<typeof createElement>][] = [
      ["总览", createElement(OverviewPageClient)],
      ["监护", createElement(SelectedPageClient, { kind: "monitor" })],
      ["检验", createElement(SelectedPageClient, { kind: "labs" })],
      ["器官", createElement(SelectedPageClient, { kind: "organ" })],
      ["脓毒症", createElement(SelectedPageClient, { kind: "sepsis" })],
      ["风险", createElement(SelectedPageClient, { kind: "risk" })],
      ["AI", createElement(SelectedPageClient, { kind: "ai" })],
      ["营养", createElement(SelectedPageClient, { kind: "nutrition" })],
      ["呼吸治疗", createElement(SelectedPageClient, { kind: "respiratory" })],
      ["时间轴", createElement(TimelinePageClient, {
        fromHour: null, toHour: null,
      })],
      ["患者工作台", createElement(PatientPageClient, { id: "p01" })],
      ["预警", createElement(AlertsPageClient, {
        initialPatientId: null, initialAlertId: null,
      })],
      ["质控", createElement(QualityPageClient)],
      ["科室", createElement(DepartmentPageClient)],
      ["回放", createElement(ReplayBoard)],
    ];
    for (const [label, el] of pages) {
      const html = renderToString(el);
      expectNoPatientData(html, label);
      expect(html, `${label} 应显示等待授权`).toMatch(/等待宿主授权|未授权/);
    }
  });

  it("app 页面/layout 源码不再直调患者数据装配（SSR 出口清零）", () => {
    const root = path.resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== "api") walk(full);
        else if (entry.name.endsWith(".tsx")) files.push(full);
      }
    };
    walk(path.join(root, "app"));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const banned of [
        "platform-data", "platform-services", "getAdapter",
        "getOverview", "getPatientDetail", "getDataQualityReport",
        "loadSelected", "loadPatient", "loadQuality", "loadDepartment",
        "generateMetadata", "generateStaticParams",
      ]) {
        expect(source, `${path.relative(root, file)} 不得含 ${banned}`)
          .not.toContain(banned);
      }
    }
  });

  it("令牌不落浏览器持久化存储，患者请求禁止共享缓存", () => {
    const root = path.resolve(__dirname, "..");
    for (const dir of ["app", "components", "lib"]) {
      const walk = (d: string) => {
        for (const entry of readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.(ts|tsx)$/.test(entry.name)) {
            const source = readFileSync(full, "utf8");
            expect(source, `${full} 不得用 localStorage`)
              .not.toContain("localStorage");
            expect(source, `${full} 不得用 sessionStorage`)
              .not.toContain("sessionStorage");
          }
        }
      };
      walk(path.join(root, dir));
    }
  });
});

describe("3 未授权不调用患者数据 API", () => {
  it("未初始化/过期/无权限均不可加载", () => {
    expect(canLoadHostData(uninitializedHostContext(), "page:read")).toBe(false);
    expect(canLoadHostData(
      demoHostContext(demoHostPreset("expired")!), "page:read")).toBe(false);
    expect(canLoadHostData(
      authorizedContext({ permissions: ["alert:read"] }), "page:read"))
      .toBe(false);
    expect(canLoadHostData(authorizedContext(), "page:read")).toBe(true);
  });

  it("未授权渲染不发起 fetch", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    renderToString(createElement(OverviewPageClient));
    renderToString(createElement(ReplayBoard));
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("hostFetchJson 令牌只走请求头且 no-store", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return Response.json({ ok: true });
    });
    await hostFetchJson("/api/patients?size=100", {
      grantToken: "secret-token", fetchFn: fetchFn as typeof fetch,
    });
    expect(seen[0].url).not.toContain("secret-token");
    expect(seen[0].init?.cache).toBe("no-store");
    expect((seen[0].init?.headers as Record<string, string>)["x-host-grant-token"])
      .toBe("secret-token");
  });
});

describe("5/6/7 过期撤销清数据、旧请求不回写、科室切换无残留", () => {
  it("授权过期后上下文清权限且指纹变化", () => {
    const before = authorizedContext({
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const after = effectiveHostContext(before, Date.now() + 120_000);
    expect(after.state).toBe("expired");
    expect(after.permissions).toEqual([]);
    expect(canLoadHostData(after, "page:read")).toBe(false);
    expect(authFingerprint(after, null))
      .not.toBe(authFingerprint(before, "tok"));
  });

  it("Gate 在 waiting 状态不渲染已加载患者数据", () => {
    const ready = renderToString(createElement(AuthorizedGate, {
      state: {
        status: "ready", data: { name: "王建国" }, error: null,
        fingerprint: "a", deniedReason: "",
      },
      children: (d: unknown) => createElement("div", null, (d as { name: string }).name),
    }));
    expect(ready).toContain("王建国");
    const waiting = renderToString(createElement(AuthorizedGate, {
      state: {
        status: "waiting", data: null, error: null,
        fingerprint: "b", deniedReason: "宿主会话已过期，患者数据已清空",
      },
      children: (d: unknown) => createElement("div", null, (d as { name: string }).name),
    }));
    expect(waiting).not.toContain("王建国");
    expect(waiting).toContain("已清空");
  });

  it("撤销后旧代次响应不得回写", () => {
    const guard = new LoadGuard();
    const genBeforeRevoke = guard.begin();
    guard.invalidate(); // 撤销/过期
    expect(guard.isCurrent(genBeforeRevoke)).toBe(false);
    const genAfter = guard.begin(); // 重新授权
    expect(guard.isCurrent(genAfter)).toBe(true);
    expect(guard.isCurrent(genBeforeRevoke)).toBe(false);
  });

  it("科室切换指纹变化，旧科室数据代次作废", () => {
    const icu = authorizedContext({ deptCodes: ["ICU"] });
    const ccu = authorizedContext({ deptCodes: ["CCU"] });
    expect(authFingerprint(icu, "tok")).not.toBe(authFingerprint(ccu, "tok"));
    const guard = new LoadGuard();
    const oldGen = guard.begin();
    guard.begin(); // 科室切换触发新加载
    expect(guard.isCurrent(oldGen)).toBe(false);
  });
});

// ---------------------------------------------------------- 真实 Handler

const ALL_PERMISSIONS = [
  "page:read", "alert:read", "alert:write", "agent:use", "quality:read",
];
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
    { externalStayId: "s2", code: "hr", time: iso(-3600_000), value: 95, unit: "bpm" },
  ],
  interventions: [],
};

const grants = new Map<string, Record<string, unknown>>();
const aiCalls: Record<string, unknown>[] = [];

const router = vi.fn(async (url: string, init?: RequestInit) => {
  const href = String(url);
  if (href.startsWith("https://host.example/verify")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { grantToken?: string };
    const grant = body.grantToken ? grants.get(body.grantToken) : undefined;
    if (!grant) return new Response("{}", { status: 401 });
    return Response.json(grant);
  }
  if (href.includes("/api/clinical/dataset")) return Response.json(DATASET);
  if (href.includes("/api/clinical/alerts")) return new Response("{}", { status: 404 });
  if (href.startsWith("https://ai.example/")) {
    aiCalls.push(JSON.parse(String(init?.body ?? "{}")));
    return Response.json({
      answer: "模拟回答", citations: ["模拟来源"], model: "mock",
    });
  }
  return new Response("{}", { status: 404 });
});

const req = (path: string, token?: string, init: RequestInit = {}) =>
  new NextRequest(`http://x${path}`, {
    ...init, signal: init.signal ?? undefined,
    headers: {
      ...(token ? { "x-host-grant-token": token } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

function stubRealMode() {
  vi.stubEnv("DATA_MODE", "real");
  vi.stubEnv("HOST_AUTH_VERIFY_URL", "https://host.example/verify");
  vi.stubEnv("CLINICAL_DEPT_CODE", "ICU");
  vi.stubEnv("CLINICAL_API_BASE_URL", "https://clinical.example");
  vi.stubEnv("CLINICAL_API_KIND", "clinical");
  vi.stubEnv("CLINICAL_API_TOKEN", "");
  vi.stubEnv("QUALITY_API_BASE_URL", "");
  vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
  vi.stubEnv("MONGODB_URI", "");
  vi.stubEnv("AGENT_API_BASE_URL", "https://ai.example");
  vi.stubEnv("AI_ALLOW_EXTERNAL_ENDPOINT", "true");
  vi.stubEnv("AI_DEMO_PROVIDER", "");
}

async function discoverIds(token = "full-token") {
  const list = await (await patientsGET(req("/api/patients", token))).json();
  const [a, b] = list.patients;
  const detail = await (await patientGET(
    req(`/api/patients/${a.id}`, token), withId(a.id))).json();
  const detailB = await (await patientGET(
    req(`/api/patients/${b.id}`, token), withId(b.id))).json();
  return {
    patientA: a.id as string, patientB: b.id as string,
    stayA: detail.stay.id as string,
    otherStayA: (detail.stays as { id: string }[])
      .find((s) => s.id !== detail.stay.id)!.id,
    stayB: detailB.stay.id as string,
  };
}

describe("4/8/9/10/12 真实模式授权后加载与范围（模拟宿主校验）", () => {
  beforeEach(() => {
    grants.clear();
    grants.set("full-token", { permissions: ALL_PERMISSIONS, deptCodes: ["ICU"] });
    aiCalls.length = 0;
    vi.stubGlobal("fetch", router);
    stubRealMode();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("4 授权成功后列表含 items、详情含 series 供页面装配", async () => {
    const listRes = await patientsGET(req("/api/patients?size=100", "full-token"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list.items).toHaveLength(2);
    expect(list.items[0].snapshot).toBeTruthy();
    const id = list.patients[0].id;
    const detailRes = await patientGET(
      req(`/api/patients/${id}`, "full-token"), withId(id));
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.series).toBeTruthy();
    expect(detail.scoreHistory).toBeTruthy();
    expect(detail.maxHour).toBeTypeOf("number");
  });

  it("8 患者限定授权不能查看其他患者", async () => {
    const { patientA, patientB } = await discoverIds();
    grants.set("patient-token", {
      permissions: ALL_PERMISSIONS, deptCodes: ["ICU"], patientId: patientA,
    });
    expect((await patientGET(
      req(`/api/patients/${patientB}`, "patient-token"), withId(patientB),
    )).status).toBe(403);
    const list = await (await patientsGET(
      req("/api/patients", "patient-token"))).json();
    expect(list.patients.map((p: { id: string }) => p.id)).toEqual([patientA]);
    expect(list.items.map((i: { patient: { id: string } }) => i.patient.id))
      .toEqual([patientA]);
  });

  it("9/10 stay-only 授权不能经 Agent 绕过，Provider 不收原始标识", async () => {
    const { patientA, patientB, stayA, otherStayA, stayB } = await discoverIds();
    grants.set("stay-token", {
      permissions: ALL_PERMISSIONS, deptCodes: ["ICU"], stayId: stayA,
    });
    const ask = (body: Record<string, unknown>) => agentPOST(req(
      "/api/agent", "stay-token",
      { method: "POST", body: JSON.stringify(body) },
    ));
    // 正确患者 + 授权 stay：放行；旧 Agent 服务只收脱敏问题与
    // 服务端组装上下文，不收 patientId/stayId 原始标识
    const ok = await ask({ patientId: patientA, question: "概况" });
    expect(ok.status).toBe(200);
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0].stayId).toBeUndefined();
    expect(aiCalls[0].patientId).toBeUndefined();
    expect(JSON.stringify(aiCalls[0])).not.toContain(stayA);
    expect(JSON.stringify(aiCalls[0])).not.toContain(patientA);
    expect(aiCalls[0].context).toBeTruthy();
    // 其他患者冒用授权 stay：对应关系不成立，拒绝且不调用 Provider
    const wrongPatient = await ask({ patientId: patientB, question: "概况" });
    expect(wrongPatient.status).toBe(403);
    // 请求其他 stay（历史/他人）：拒绝
    expect((await ask({
      patientId: patientA, stayId: otherStayA, question: "概况",
    })).status).toBe(403);
    expect((await ask({
      patientId: patientA, stayId: stayB, question: "概况",
    })).status).toBe(403);
    expect(aiCalls).toHaveLength(1);
  });

  it("10 无 stay 限定但请求 stay 时同样确认对应关系", async () => {
    const { patientA, patientB, stayB } = await discoverIds();
    const ask = (body: Record<string, unknown>) => agentPOST(req(
      "/api/agent", "full-token",
      { method: "POST", body: JSON.stringify(body) },
    ));
    expect((await ask({
      patientId: patientA, stayId: stayB, question: "概况",
    })).status).toBe(403);
    expect(aiCalls).toHaveLength(0);
    const ok = await ask({
      patientId: patientB, stayId: stayB, question: "概况",
    });
    expect(ok.status).toBe(200);
    expect(aiCalls[0].stayId).toBeUndefined();
    expect(JSON.stringify(aiCalls[0])).not.toContain(stayB);
  });

  it("12 REAL 模式无令牌不回退 DEMO 数据", async () => {
    const res = await patientsGET(req("/api/patients"));
    expect(res.status).toBe(401);
    const text = await res.text();
    for (const marker of SEED_MARKERS) expect(text).not.toContain(marker);
  });
});

describe("11 DEMO 模式保持功能（模拟宿主授权后加载）", () => {
  beforeEach(() => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("MONGODB_URI", "");
    vi.stubEnv("AGENT_API_BASE_URL", "");
    vi.stubEnv("AI_DEMO_PROVIDER", "1");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("DEMO 全权限预设列表/详情可加载且标 DEMO", async () => {
    const listRes = await patientsGET(req("/api/patients?size=100"));
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list.datasource.mode).toBe("demo");
    expect(list.items.length).toBeGreaterThan(0);
    const id = list.patients[0].id;
    const detail = await (await patientGET(
      req(`/api/patients/${id}`), withId(id))).json();
    expect(detail.series).toBeTruthy();
  });

  it("DEMO 过期预设拒绝读取", async () => {
    const res = await patientsGET(req("/api/patients", undefined, {
      headers: { "x-dashboard-demo-host": "expired" },
    }));
    expect(res.status).toBe(401);
  });

  it("DEMO Agent 限定已验证 stay，错误 stay 拒绝", async () => {
    const list = await (await patientsGET(req("/api/patients?size=100"))).json();
    const [a, b] = list.patients;
    const detailA = await (await patientGET(
      req(`/api/patients/${a.id}`), withId(a.id))).json();
    const detailB = await (await patientGET(
      req(`/api/patients/${b.id}`), withId(b.id))).json();
    const ask = (body: Record<string, unknown>) => agentPOST(req(
      "/api/agent", undefined,
      { method: "POST", body: JSON.stringify(body) },
    ));
    const ok = await ask({
      patientId: a.id, stayId: detailA.stay.id, question: "概况",
    });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.answer).not.toContain(detailA.stay.id);
    expect(okBody.answer).toContain("演示");
    const wrong = await ask({
      patientId: a.id, stayId: detailB.stay.id, question: "概况",
    });
    expect(wrong.status).toBe(403);
  });
});
