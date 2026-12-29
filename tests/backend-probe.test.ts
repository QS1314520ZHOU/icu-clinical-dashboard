import { describe, expect, it, vi } from "vitest";
import { probeJavaBackend } from "@/lib/backend-probe";

describe("Java 后端探活", () => {
  it("未配置地址不探活", async () => {
    expect((await probeJavaBackend({})).state).toBe("not-configured");
  });
  it("可达且不回显地址令牌", async () => {
    const fetchFn = vi.fn(async (_url: string) => new Response("{}", { status: 200 }));
    const r = await probeJavaBackend(
      { CLINICAL_API_BASE_URL: "http://127.0.0.1:8081", CLINICAL_API_KIND: "sepsis-java", CLINICAL_API_TOKEN: "secret-token" },
      fetchFn as never);
    expect(r.state).toBe("reachable");
    expect(JSON.stringify(r)).not.toContain("8081");
    expect(JSON.stringify(r)).not.toContain("secret-token");
    expect(String(fetchFn.mock.calls[0][0])).toContain("/api/v1/system/health");
  });
  it("401 证明进程在但鉴权未通过", async () => {
    const fetchFn = vi.fn(async () => new Response("", { status: 401 }));
    const r = await probeJavaBackend(
      { CLINICAL_API_BASE_URL: "http://127.0.0.1:8081", CLINICAL_API_KIND: "sepsis-java" },
      fetchFn as never);
    expect(r.detail).toContain("鉴权未通过");
  });
  it("连不上报 unreachable 不抛错", async () => {
    const fetchFn = vi.fn(async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:8081"); });
    const r = await probeJavaBackend(
      { CLINICAL_API_BASE_URL: "http://127.0.0.1:8081", CLINICAL_API_KIND: "sepsis-java" },
      fetchFn as never);
    expect(r.state).toBe("unreachable");
    expect(JSON.stringify(r)).not.toContain("ECONNREFUSED");
  });
});

import { scrubForLog } from "@/lib/api-helpers";
describe("日志脱敏", () => {
  it("连接串与令牌不进日志", () => {
    const out = scrubForLog(new Error("connect mongodb://user:pw@host/db Bearer abc123 token=xyz"));
    expect(out).not.toContain("pw@host");
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("xyz");
  });
});
