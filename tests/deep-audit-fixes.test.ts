import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { authFingerprint, hostFetchJson } from "@/lib/host-data";
import type { HostAuthorizationContext } from "@/lib/host-bridge";
import { handleAdapterError } from "@/lib/api-helpers";
import {
  DatasourceUnavailableError, realDatasourceStatus,
} from "@/lib/datasource";
import { persistAlertStatus, readAlertAudit } from "@/lib/alert-store";
import { downsamplePoints } from "@/components/SeriesChart";
import type { Alert } from "@/lib/types";

const ctx = (over: Partial<HostAuthorizationContext> = {}):
HostAuthorizationContext => ({
  state: "authorized", source: "host", demo: false,
  permissions: ["page:read"], deptCodes: ["ICU"],
  patientId: null, stayId: null,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  ...over,
} as HostAuthorizationContext);

describe("深查修复回归", () => {
  it("令牌续期不改变授权指纹，权限变化才改变", () => {
    const a = ctx();
    const renewed = ctx({
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(authFingerprint(renewed, "new-token"))
      .toBe(authFingerprint(a, "old-token"));
    expect(authFingerprint(ctx({ permissions: ["alert:read"] }), "t"))
      .not.toBe(authFingerprint(a, "t"));
  });

  it("hostFetchJson 200 非 JSON 对象响应按格式异常抛错，不返回 null", async () => {
    const fetchFn = vi.fn(async () => new Response("not-json", { status: 200 }));
    await expect(hostFetchJson("/api/patients", {
      grantToken: null, fetchFn: fetchFn as typeof fetch,
    })).rejects.toMatchObject({ code: "bad_response" });
  });

  it("上游 404/401 映射 502 不冒充患者不存在，503/409 保留", async () => {
    for (const [upstream, expected] of [[404, 502], [401, 502], [503, 503], [409, 409]] as const) {
      const res = handleAdapterError(new DatasourceUnavailableError(
        realDatasourceStatus("unavailable", "上游故障"), upstream));
      expect(res.status).toBe(expected);
      const body = await res.json();
      expect(body.code).toBe("datasource_unavailable");
    }
  });

  it("未知异常 500 通用文案，不直出内部 message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = handleAdapterError(new Error("/srv/secret/path broke"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).not.toContain("/srv/secret");
    spy.mockRestore();
  });

  it("预警同状态重复处置幂等，不重复审计", () => {
    const dir = mkdtempSync(join(tmpdir(), "icu-alerts-"));
    const path = join(dir, "alerts.json");
    const alert = {
      id: "a1", status: "pending", hour: 1, level: "high", history: [],
    } as unknown as Alert;
    persistAlertStatus(alert, "acknowledged", "张医生", path);
    persistAlertStatus(alert, "acknowledged", "张医生", path);
    expect(readAlertAudit(path)).toHaveLength(1);
  });

  it("图表抽稀保留极值/异常/首尾且不超上限两倍", () => {
    const points = Array.from({ length: 5000 }, (_, i) => ({
      hour: i, value: i === 2500 ? 200 : 70 + (i % 5),
    }));
    const sampled = downsamplePoints(points, 400, [65, 105]);
    expect(sampled.length).toBeLessThanOrEqual(800);
    expect(sampled[0].hour).toBe(0);
    expect(sampled[sampled.length - 1].hour).toBe(4999);
    expect(sampled.some((p) => p.value === 200)).toBe(true);
  });

  it("选中患者页截断横幅与交班范围文案存在", () => {
    const pages = readFileSync("components/AuthorizedPages.tsx", "utf8");
    expect(pages).toContain("TruncationBanner");
    expect(pages).toContain("请勿按全科结论处理");
    const panel = readFileSync("components/AiFeaturesPanel.tsx", "utf8");
    expect(panel).toContain("仅生成已加载");
  });
});
