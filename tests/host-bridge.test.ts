import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  PendingPermissionRequests, applyHostMessage, createHostHandshake,
  createHostMessage, departmentAccess, hasHostPermission, legacyHostContext,
  modeFooterText, pageAccess, parseAllowedOrigins,
  parseLegacySmartCareMessage, resolveHostTargetOrigin,
  uninitializedHostContext, validateHostMessage,
} from "@/lib/host-bridge";
import { authorizeHostRequest, verifyHostGrant } from "@/lib/host-session";
import { PATCH as alertPATCH } from "@/app/api/alerts/[id]/route";
import { GET as alertsGET } from "@/app/api/alerts/route";
import { POST as agentPOST } from "@/app/api/agent/route";
import {
  GET as sessionGET, POST as sessionPOST,
} from "@/app/api/host/session/route";
import { POST as permissionPOST } from "@/app/api/host/permission/route";

/**
 * 宿主授权框架回归：postMessage 协议校验、DEMO 模拟宿主、后端授权边界。
 * 本系统不自建用户/角色体系；真实模式未经后端验证不放行写操作。
 * 全部为协议 fixture 与演示数据，非真实宿主联调。
 */
afterEach(() => vi.unstubAllEnvs());

const HOST_ORIGIN = "https://host.example";
const validate = (raw: unknown, opts: Partial<Parameters<typeof validateHostMessage>[1]> = {}) =>
  validateHostMessage(raw, {
    origin: HOST_ORIGIN, allowedOrigins: [HOST_ORIGIN],
    sourceIsParent: true, ...opts,
  });

const hostInit = (payload: Record<string, unknown> = {}) => createHostMessage(
  "HOST_INIT",
  { permissions: ["page:read", "alert:write"], deptCodes: ["ICU"], ...payload },
);

describe("postMessage 协议校验", () => {
  it("合法 HOST_INIT 通过且归一化 payload", () => {
    const result = validate(hostInit({ patientId: "p01", grantToken: "grant-fixture" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.payload.permissions).toEqual(["page:read", "alert:write"]);
      expect(result.message.payload.deptCodes).toEqual(["ICU"]);
    }
  });

  it("非法 origin / 未配置白名单 / 非法 source 一律拒绝", () => {
    expect(validate(hostInit(), { origin: "https://evil.example" }))
      .toMatchObject({ ok: false, code: "origin_not_allowed" });
    expect(validate(hostInit(), { allowedOrigins: [] }))
      .toMatchObject({ ok: false, code: "origin_not_allowed" });
    expect(validate(hostInit(), { sourceIsParent: false }))
      .toMatchObject({ ok: false, code: "source_invalid" });
  });

  it("格式错误：namespace/版本/类型/方向/payload/大小", () => {
    expect(validate({ type: "HOST_INIT" }))
      .toMatchObject({ ok: false, code: "malformed" });
    expect(validate({ ...hostInit(), version: 2 }))
      .toMatchObject({ ok: false, code: "version_unsupported" });
    expect(validate({ ...hostInit(), type: "HACK" }))
      .toMatchObject({ ok: false, code: "type_unknown" });
    expect(validate(createHostMessage("READY")))
      .toMatchObject({ ok: false, code: "direction_invalid" });
    expect(validate(hostInit({ permissions: ["admin"] })))
      .toMatchObject({ ok: false, code: "payload_invalid" });
    expect(validate(hostInit({ subjectLabel: "x".repeat(20000) })))
      .toMatchObject({ ok: false, code: "too_large" });
    expect(validate(createHostMessage("NAVIGATE", { path: "https://evil.example" })))
      .toMatchObject({ ok: false, code: "payload_invalid" });
    expect(validate(createHostMessage("NAVIGATE", { path: "/alerts" })).ok).toBe(true);
  });

  it("重复消息与过期消息拒绝", () => {
    const message = hostInit();
    expect(validate(message, { seenRequestIds: new Set([message.requestId]) }))
      .toMatchObject({ ok: false, code: "duplicate_message" });
    const old = createHostMessage("HOST_INIT", {}, {
      timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
    });
    expect(validate(old)).toMatchObject({ ok: false, code: "expired_message" });
  });

  it("targetOrigin 只用白名单精确 origin，永不返回 *", () => {
    expect(resolveHostTargetOrigin({
      allowedOrigins: [HOST_ORIGIN], hint: "https://evil.example",
    })).toBe(HOST_ORIGIN);
    expect(resolveHostTargetOrigin({
      allowedOrigins: [HOST_ORIGIN, "https://other.example"],
      hint: "https://evil.example",
    })).toBeNull();
    expect(resolveHostTargetOrigin({ allowedOrigins: [], hint: HOST_ORIGIN }))
      .toBeNull();
    expect(parseAllowedOrigins("https://a.example, *, https://b.example/path, junk"))
      .toEqual(["https://a.example"]);
  });
});

describe("宿主授权状态机", () => {
  it("宿主未初始化无任何权限，页面不可访问（真实模式）", () => {
    const ctx = uninitializedHostContext();
    expect(hasHostPermission(ctx, "page:read")).toBe(false);
    expect(pageAccess(ctx, "real").allowed).toBe(false);
  });

  it("HOST_INIT 后按声明呈现权限但未后端验证；授权变更与过期清上下文", () => {
    const init = validate(hostInit({ grantToken: "grant-fixture" }));
    if (!init.ok) throw new Error("fixture 应通过校验");
    const applied = applyHostMessage(uninitializedHostContext(), init.message);
    expect(applied.context.state).toBe("authorized");
    expect(applied.context.verifiedByBackend).toBe(false);
    expect(applied.grantToken).toBe("grant-fixture");
    expect(hasHostPermission(applied.context, "alert:write")).toBe(true);

    const updated = validate(createHostMessage("AUTH_UPDATED", {
      permissions: ["page:read"], deptCodes: ["CCU"],
    }));
    if (!updated.ok) throw new Error("fixture 应通过校验");
    const changed = applyHostMessage(applied.context, updated.message);
    expect(hasHostPermission(changed.context, "alert:write")).toBe(false);
    expect(changed.context.deptCodes).toEqual(["CCU"]);

    const expired = validate(createHostMessage("AUTH_EXPIRED", { reason: "超时" }));
    if (!expired.ok) throw new Error("fixture 应通过校验");
    const cleared = applyHostMessage(changed.context, expired.message);
    expect(cleared.context.state).toBe("expired");
    expect(cleared.context.permissions).toEqual([]);
    expect(cleared.context.deptCodes).toEqual([]);
    expect(cleared.grantToken).toBeNull();
    expect(pageAccess(cleared.context, "real").allowed).toBe(false);
  });

  it("PERMISSION_RESULT 授予/收回，请求超时按未授予", () => {
    const init = validate(hostInit({ permissions: ["page:read"] }));
    if (!init.ok) throw new Error("fixture 应通过校验");
    const ctx = applyHostMessage(uninitializedHostContext(), init.message).context;
    const granted = validate(createHostMessage("PERMISSION_RESULT", {
      permission: "agent:use", granted: true,
    }));
    if (!granted.ok) throw new Error("fixture 应通过校验");
    const after = applyHostMessage(ctx, granted.message).context;
    expect(hasHostPermission(after, "agent:use")).toBe(true);

    const pending = new PendingPermissionRequests();
    pending.add("r1", "agent:use", 1000, 0);
    expect(pending.expire(500)).toEqual([]);
    expect(pending.expire(1500)).toEqual(["r1"]);
    expect(pending.resolve("r1")).toBeNull();
  });

  it("SmartCare 既有上下文只授予页面查看，不授予写权限", () => {
    const legacy = parseLegacySmartCareMessage({
      type: "SmartCare", account: "渝中(护士)",
      patient: { id: "p01", deptCode: "ICU" }, token: "ignored-fixture",
    });
    expect(legacy).toMatchObject({ patientId: "p01", deptCode: "ICU", roleLabel: "护士" });
    const ctx = legacyHostContext(legacy!);
    expect(hasHostPermission(ctx, "page:read")).toBe(true);
    expect(hasHostPermission(ctx, "alert:write")).toBe(false);
    expect(ctx.verifiedByBackend).toBe(false);
  });

  it("科室范围：跨科室拒绝，未知科室读写均不放行", () => {
    const init = validate(hostInit());
    if (!init.ok) throw new Error("fixture 应通过校验");
    const ctx = applyHostMessage(uninitializedHostContext(), init.message).context;
    expect(departmentAccess(ctx, "ICU", { write: true }).allowed).toBe(true);
    expect(departmentAccess(ctx, "CCU", { write: true }).allowed).toBe(false);
    expect(departmentAccess(ctx, null, { write: true }).allowed).toBe(false);
    // 未知科室不默认读取全部患者数据（后端读权限闭环）
    expect(departmentAccess(ctx, null, { write: false }).allowed).toBe(false);
  });

  it("iframe 刷新重握手：新 requestId 且状态回未初始化", () => {
    const first = createHostHandshake();
    const second = createHostHandshake();
    expect(second.requestId).not.toBe(first.requestId);
    expect(second.context.state).toBe("uninitialized");
    expect(second.context.permissions).toEqual([]);
  });
});

const demoRequest = (preset?: string, url = "http://x/api/host/permission") =>
  new Request(url, {
    headers: preset ? { "x-dashboard-demo-host": preset } : {},
  });

describe("DEMO 模拟宿主与后端授权边界", () => {
  it("模拟宿主预设权限矩阵（能力集/科室/过期）", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    expect((await authorizeHostRequest(demoRequest("full"), "alert:write")).context?.demo)
      .toBe(true);
    expect((await authorizeHostRequest(demoRequest("alert-write"), "alert:write")).error)
      .toBeUndefined();
    expect((await authorizeHostRequest(demoRequest("readonly"), "alert:write")).error?.status)
      .toBe(403);
    expect((await authorizeHostRequest(demoRequest("readonly"), "page:read", { write: false })).error)
      .toBeUndefined();
    expect((await authorizeHostRequest(demoRequest("quality"), "quality:read", { write: false })).error)
      .toBeUndefined();
    expect((await authorizeHostRequest(demoRequest("quality"), "agent:use")).error?.status)
      .toBe(403);
    // 其他科室预设：权限齐全但资源科室 ICU 不在范围内
    expect((await authorizeHostRequest(demoRequest("other-dept"), "alert:write")).error?.code)
      .toBe("host_department_denied");
    expect((await authorizeHostRequest(demoRequest("expired"), "page:read", { write: false })).error?.status)
      .toBe(401);
    expect((await authorizeHostRequest(demoRequest("no-such-preset"), "page:read")).error?.status)
      .toBe(400);
    // 改 deptCode 参数不能越权
    expect((await authorizeHostRequest(
      demoRequest("full", "http://x/api/patients?deptCode=CCU"), "page:read",
      { write: false },
    )).error?.code).toBe("host_department_denied");
  });

  it("只读模拟宿主预警处置 403；可处置预设成功且审计操作者为模拟宿主", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const list = await alertsGET(new NextRequest("http://x/api/alerts?size=1"));
    const alertId = (await list.json()).alerts[0].id as string;
    const readonly = await alertPATCH(
      new NextRequest(`http://x/api/alerts/${alertId}`, {
        method: "PATCH",
        headers: { "x-dashboard-demo-host": "readonly" },
        body: JSON.stringify({ status: "acknowledged" }),
      }),
      { params: Promise.resolve({ id: alertId }) },
    );
    expect(readonly.status).toBe(403);
    expect((await readonly.json()).code).toBe("host_permission_denied");

    const ok = await alertPATCH(
      new NextRequest(`http://x/api/alerts/${alertId}`, {
        method: "PATCH",
        headers: { "x-dashboard-demo-host": "alert-write" },
        body: JSON.stringify({ status: "acknowledged" }),
      }),
      { params: Promise.resolve({ id: alertId }) },
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).handledBy).toContain("DEMO");
  });

  it("mutation token 与宿主授权叠加：两者都须通过", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    vi.stubEnv("DASHBOARD_MUTATION_TOKEN", "token-fixture");
    const patch = (headers: Record<string, string>) => alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH", headers,
        body: JSON.stringify({ status: "bogus" }),
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    // 全权限但缺 token → 401；只读带正确 token → 403；全权限带正确 token → 过守卫到参数校验 400
    expect((await patch({ "x-dashboard-demo-host": "full" })).status).toBe(401);
    expect((await patch({
      "x-dashboard-demo-host": "readonly", "x-dashboard-token": "token-fixture",
    })).status).toBe(403);
    expect((await patch({
      "x-dashboard-demo-host": "full", "x-dashboard-token": "token-fixture",
    })).status).toBe(400);
  });

  it("真实模式无宿主授权写拒绝；有令牌但校验未接通明示拒绝", async () => {
    vi.stubEnv("DATA_MODE", "real");
    vi.stubEnv("HOST_AUTH_VERIFY_URL", "");
    const noGrant = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH", body: JSON.stringify({ status: "acknowledged" }),
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    expect(noGrant.status).toBe(401);
    expect((await noGrant.json()).code).toBe("host_auth_required");

    const unverified = await alertPATCH(
      new NextRequest("http://x/api/alerts/a1", {
        method: "PATCH",
        headers: { "x-host-grant-token": "grant-fixture" },
        body: JSON.stringify({ status: "acknowledged" }),
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    expect(unverified.status).toBe(403);
    expect((await unverified.json()).code).toBe("host_auth_not_configured");

    const agent = await agentPOST(new NextRequest("http://x/api/agent", {
      method: "POST",
      body: JSON.stringify({ patientId: "p01", question: "概述" }),
    }));
    expect(agent.status).toBe(401);

    const simulate = await sessionPOST(new NextRequest("http://x/api/host/session", {
      method: "POST", body: JSON.stringify({ preset: "full" }),
    }));
    expect(simulate.status).toBe(403);
  });

  it("宿主校验接口契约：验证通过带权限/科室，过期与结构错误拒绝", async () => {
    vi.stubEnv("HOST_AUTH_VERIFY_URL", "https://host.example/verify");
    const okFetch = vi.fn(async () => new Response(JSON.stringify({
      permissions: ["page:read", "alert:write"], deptCodes: ["ICU"],
      subjectLabel: "宿主操作者",
    }), { status: 200 })) as unknown as typeof fetch;
    const ok = await verifyHostGrant("grant-fixture", okFetch);
    expect(ok.context?.verifiedByBackend).toBe(true);
    expect(ok.context?.permissions).toContain("alert:write");

    const expiredFetch = vi.fn(async () => new Response(JSON.stringify({
      permissions: ["page:read"], deptCodes: ["ICU"],
      expiresAt: "2020-01-01T00:00:00Z",
    }), { status: 200 })) as unknown as typeof fetch;
    expect((await verifyHostGrant("grant-fixture", expiredFetch)).error?.status).toBe(401);

    const badFetch = vi.fn(async () => new Response(JSON.stringify({
      permissions: ["admin"], deptCodes: ["ICU"],
    }), { status: 200 })) as unknown as typeof fetch;
    expect((await verifyHostGrant("grant-fixture", badFetch)).error?.status).toBe(502);
  });

  it("session/permission 路由：DEMO 上下文标识与跨科室校验", async () => {
    vi.stubEnv("DATA_MODE", "demo");
    const session = await sessionGET(new NextRequest("http://x/api/host/session", {
      headers: { "x-dashboard-demo-host": "readonly" },
    }));
    const sessionBody = await session.json();
    expect(sessionBody.context.demo).toBe(true);
    expect(sessionBody.context.permissions).not.toContain("alert:write");
    expect(sessionBody.demoPresets.length).toBeGreaterThan(0);

    const switched = await sessionPOST(new NextRequest("http://x/api/host/session", {
      method: "POST", body: JSON.stringify({ preset: "quality" }),
    }));
    expect(switched.status).toBe(200);
    expect(switched.headers.get("set-cookie")).toContain("dashboard_demo_host=quality");

    const crossDept = await permissionPOST(new NextRequest("http://x/api/host/permission", {
      method: "POST",
      body: JSON.stringify({ permission: "alert:write", deptCode: "CCU" }),
    }));
    expect(crossDept.status).toBe(403);
    const sameDept = await permissionPOST(new NextRequest("http://x/api/host/permission", {
      method: "POST",
      body: JSON.stringify({ permission: "alert:write", deptCode: "ICU" }),
    }));
    expect(sameDept.status).toBe(200);
    expect((await sameDept.json()).allowed).toBe(true);
  });

  it("页脚文案按模式动态，真实模式不含演示模拟", () => {
    expect(modeFooterText("demo"))
      .toBe("规则评估（非机器学习模型）· 演示数据模拟生成");
    expect(modeFooterText("real"))
      .toBe("规则评估（非机器学习模型）· 真实数据以来源标识为准");
    expect(modeFooterText("real")).not.toContain("演示");
    expect(modeFooterText("real")).not.toContain("模拟");
    expect(modeFooterText("invalid")).toContain("配置错误");
  });
});
