import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as dataQualityGET } from "@/app/api/data-quality/route";
import { GET as departmentGET } from "@/app/api/department/route";
import { GET as riskGET } from "@/app/api/risk/route";
import { GET as timelineGET } from "@/app/api/timeline/route";
import { GET as replayGET } from "@/app/api/replay/route";
import { PATCH as alertPATCH } from "@/app/api/alerts/[id]/route";
import { POST as agentPOST } from "@/app/api/agent/route";

/**
 * API 路由契约：data-quality/department/risk/timeline/replay 的
 * 正常/未知参数/错误响应、DEMO-REAL 隔离、mutation token 守卫、并发一致。
 * 全部演示数据与未配置真实模式，非真实联调。
 */
afterEach(() => vi.unstubAllEnvs());

const req = (path: string) => new NextRequest(`http://x${path}`);

describe("GET /api/data-quality", () => {
  it("演示模式返回 DEMO 自检报告与联调状态", async () => {
    const res = await dataQualityGET(req("/api/data-quality"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.report.mode).toBe("demo");
    expect(body.report.state).toBe("demo");
    expect(body.report.checks.length).toBeGreaterThan(0);
    expect(Array.isArray(body.integration)).toBe(true);
  });
});

describe("未知参数与跨科室", () => {
  it("data-quality/department 未知参数 400，改 deptCode 跨科室 403", async () => {
    expect((await dataQualityGET(req("/api/data-quality?foo=1"))).status).toBe(400);
    expect((await departmentGET(req("/api/department?foo=1"))).status).toBe(400);
    expect((await departmentGET(req("/api/department?deptCode=OTHER"))).status).toBe(403);
    expect((await departmentGET(req("/api/department?deptCode=ICU"))).status).toBe(200);
  });
});

describe("GET /api/department", () => {
  it("演示模式返回科室聚合与质控趋势标注", async () => {
    const res = await departmentGET(req("/api/department"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stats.mode).toBe("demo");
    expect(body.stats.occupied).toBeGreaterThan(0);
    expect(body.qualityTrendLabel).toContain("DEMO");
  });
});

describe("GET /api/risk", () => {
  it("全科列表：模型未启用 prediction 为 null，不冒充概率", async () => {
    const res = await riskGET(req("/api/risk"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("demo");
    expect(body.method).toBe("trend-rule");
    expect(body.model.prediction).toBeNull();
    expect(body.patients.length).toBeGreaterThan(0);
    expect(body.patients[0].tasks.length).toBeGreaterThan(0);
  });

  it("单患者 + task 过滤只返回该任务", async () => {
    const list = await (await riskGET(req("/api/risk"))).json();
    const id = list.patients[0].id;
    const res = await riskGET(req(`/api/risk?patient=${id}&task=sepsis`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patient.id).toBe(id);
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0].code).toBe("sepsis");
  });

  it("未知 task/非法 patient 400，未知患者 404", async () => {
    expect((await riskGET(req("/api/risk?task=nope"))).status).toBe(400);
    const bad = await riskGET(req("/api/risk?patient=..%2Fetc"));
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe("bad_request");
    const missing = await riskGET(req("/api/risk?patient=不存在的患者"));
    // 非 ASCII id 先被格式校验拦截（400）或查无此人（404），均不得返回他人数据
    expect([400, 404]).toContain(missing.status);
    const missingAscii = await riskGET(req("/api/risk?patient=zz-no-such"));
    expect(missingAscii.status).toBe(404);
  });
});

describe("GET /api/timeline", () => {
  it("正常返回事件与分页字段", async () => {
    const res = await timelineGET(req("/api/timeline?patient=p01&size=5"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patient.id).toBe("p01");
    expect(body.count).toBeLessThanOrEqual(5);
    expect(body.total).toBeGreaterThan(0);
    expect(body.events).toHaveLength(body.count);
  });

  it("无数据范围返回空列表而非错误", async () => {
    const res = await timelineGET(
      req("/api/timeline?patient=p01&fromHour=9999&toHour=10000"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(0);
    expect(body.events).toEqual([]);
  });

  it("未知参数/缺 patient/坏 category/范围倒置 400，未知患者 404", async () => {
    const cases = [
      "/api/timeline?patient=p01&bogus=1",
      "/api/timeline",
      "/api/timeline?patient=p01&category=nope",
      "/api/timeline?patient=p01&fromHour=10&toHour=1",
      "/api/timeline?patient=p01&from=not-a-date",
      "/api/timeline?patient=p01&size=0",
    ];
    for (const path of cases) {
      const res = await timelineGET(req(path));
      expect(res.status, path).toBe(400);
      expect((await res.json()).code).toBe("bad_request");
    }
    expect((await timelineGET(req("/api/timeline?patient=zz-no-such"))).status)
      .toBe(404);
  });
});

describe("GET /api/replay", () => {
  it("正常返回截面快照，超范围 hour 钳制到 maxHour", async () => {
    const res = await replayGET(req("/api/replay?hour=0"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hour).toBe(0);
    expect(Array.isArray(body.items)).toBe(true);
    const clamped = await (await replayGET(req("/api/replay?hour=99999"))).json();
    expect(clamped.hour).toBe(clamped.maxHour);
  });

  it("坏 hour/asOf 返回 400 带 code", async () => {
    for (const path of ["/api/replay?hour=-1", "/api/replay?hour=1.5",
      "/api/replay?asOf=not-a-date"]) {
      const res = await replayGET(req(path));
      expect(res.status, path).toBe(400);
      expect((await res.json()).code).toBe("bad_request");
    }
  });
});

describe("DEMO/REAL 隔离：real 无宿主授权 401 且不泄漏种子", () => {
  it("五路由均 401（受保护只读先授权），响应不含演示患者与 demo 模式", async () => {
    const demo = await (await riskGET(req("/api/risk"))).json();
    const demoName: string = demo.patients[0].name;
    expect(demoName).toBeTruthy();

    vi.stubEnv("DATA_MODE", "real");
    vi.stubEnv("CLINICAL_API_BASE_URL", "");
    const calls: [string, () => Promise<Response>][] = [
      ["data-quality", () => dataQualityGET(req("/api/data-quality"))],
      ["department", () => departmentGET(req("/api/department"))],
      ["risk", () => riskGET(req("/api/risk"))],
      ["timeline", () => timelineGET(req("/api/timeline?patient=p01"))],
      ["replay", () => replayGET(req("/api/replay?hour=0"))],
    ];
    for (const [name, call] of calls) {
      const res = await call();
      const text = await res.text();
      expect(res.status, name).toBe(401);
      expect(text, name).not.toContain(demoName);
      expect(text, name).not.toContain('"mode":"demo"');
      expect(text, name).not.toContain("p01");
    }
  });
});

// 权限口径：本系统不自建用户/角色/SSO，身份与操作权限由宿主
// iframe+postMessage 确认（DEMO 为模拟宿主授权上下文）；此处只测
// mutation token 守卫本身，不对自建角色体系作任何断言。
describe("mutation token 守卫（宿主授权上下文下）", () => {
  const patch = (headers: Record<string, string>) => alertPATCH(
    new NextRequest("http://x/api/alerts/zz-no-such-alert", {
      method: "PATCH",
      headers: { "x-dashboard-host-context": "demo-host-authorized", ...headers },
      body: JSON.stringify({ status: "acknowledged", handledBy: "测试医生" }),
    }),
    { params: Promise.resolve({ id: "zz-no-such-alert" }) },
  );

  it("配置 token 时无/错 token 拒绝，正确 token 放行（以守卫为准）", async () => {
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "test-token-123");
    const noToken = await patch({});
    expect(noToken.status).toBe(401);
    expect((await noToken.json()).code).toBe("unauthorized");
    expect((await patch({ "x-dashboard-token": "wrong" })).status).toBe(401);
    // 正确 token 放行到业务层：预警不存在 404（不实际改动任何预警）
    const ok = await patch({ "x-dashboard-token": "test-token-123" });
    expect(ok.status).toBe(404);
  });

  it("agent POST 同样受守卫：无 token 401，正确 token 进入参数校验", async () => {
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "test-token-123");
    const body = JSON.stringify({ patientId: 123, question: "x" });
    const noToken = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      headers: { "x-dashboard-host-context": "demo-host-authorized" },
      body,
    }));
    expect(noToken.status).toBe(401);
    const ok = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      headers: {
        "x-dashboard-host-context": "demo-host-authorized",
        "x-dashboard-token": "test-token-123",
      },
      body,
    }));
    expect(ok.status).toBe(400); // 已过守卫，死于参数校验
  });
});

describe("并发请求结果一致", () => {
  it("同接口并发 8 次结果一致（除墙钟检查时刻外）", async () => {
    // 仅剔除墙钟时刻字段（checkedAt/asOf），业务内容须逐字一致
    const strip = (body: unknown): string => JSON.stringify(body, (key, value) =>
      key === "checkedAt" || key === "asOf" ? undefined : value);
    const suites: [string, () => Promise<Response>][] = [
      ["data-quality", () => dataQualityGET(req("/api/data-quality"))],
      ["department", () => departmentGET(req("/api/department"))],
      ["risk", () => riskGET(req("/api/risk?patient=p01"))],
      ["timeline", () => timelineGET(req("/api/timeline?patient=p01&size=20"))],
      ["replay", () => replayGET(req("/api/replay?hour=10"))],
    ];
    for (const [name, call] of suites) {
      const bodies = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const res = await call();
          expect(res.status, name).toBe(200);
          return strip(await res.json());
        }),
      );
      expect(new Set(bodies).size, name).toBe(1);
    }
  });
});

describe("历史 stay API 参数", () => {
  it("详情/评分/观测按 stay 切换，无效 stay 404", async () => {
    const { GET: detailGET } = await import("@/app/api/patients/[id]/route");
    const { GET: scoresGET } = await import("@/app/api/patients/[id]/scores/route");
    const { GET: obsGET } = await import("@/app/api/patients/[id]/observations/route");
    const params = Promise.resolve({ id: "p04" });
    const detail = await detailGET(req("/api/patients/p04?stay=s04-h1"), { params });
    expect(detail.status).toBe(200);
    expect((await detail.json()).stay.id).toBe("s04-h1");
    const scores = await scoresGET(req("/api/patients/p04/scores?stay=s04-h1"), { params });
    expect(scores.status).toBe(200);
    expect((await scores.json()).stayId).toBe("s04-h1");
    const obs = await obsGET(req("/api/patients/p04/observations?stay=s04-h1&code=hr"), { params });
    expect(obs.status).toBe(200);
    const obsBody = await obs.json();
    expect(obsBody.observations.every((o: { stayId: string }) => o.stayId === "s04-h1")).toBe(true);
    const bad = await detailGET(req("/api/patients/p04?stay=s01"), { params });
    expect(bad.status).toBe(404);
  });
});
