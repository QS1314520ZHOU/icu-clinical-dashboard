/**
 * 单服务边界回归：Java ICU-05 汇总 days 入参钳制。
 * Java 侧 @Min(1)@Max(31) 对越界值返回 400，dashboard 不得把
 * 非法入参/环境变量原样发过去；非法回默认 7，超上限钳 31。
 */
import { afterEach, describe, expect, it } from "vitest";
import { JavaQualityAdapter } from "@/lib/quality-adapter";

const urls: string[] = [];
const fetchImpl = (async (url: string) => {
  urls.push(String(url));
  return { ok: true, status: 200, json: async () => ({ data: {} }) };
}) as unknown as typeof fetch;

async function daysSent(optionsDays?: number): Promise<string> {
  urls.length = 0;
  const adapter = new JavaQualityAdapter({
    baseUrl: "http://127.0.0.1:8081", fetchImpl, days: optionsDays,
  });
  await adapter.getIcu05Summary();
  return new URL(urls[0]).searchParams.get("days") ?? "";
}

afterEach(() => { delete process.env.QUALITY_DAYS; });

describe("JavaQualityAdapter days 钳制", () => {
  it("正常值原样", async () => {
    expect(await daysSent(14)).toBe("14");
  });
  it("越界/非法入参不原样发送", async () => {
    expect(await daysSent(999)).toBe("31");
    expect(await daysSent(0)).toBe("7");
    expect(await daysSent(-5)).toBe("7");
    expect(await daysSent(1.5)).toBe("7");
    expect(await daysSent(Number.NaN)).toBe("7");
  });
  it("环境变量非法回默认、超上限钳 31", async () => {
    process.env.QUALITY_DAYS = "abc";
    expect(await daysSent()).toBe("7");
    process.env.QUALITY_DAYS = "999";
    expect(await daysSent()).toBe("31");
    process.env.QUALITY_DAYS = "-3";
    expect(await daysSent()).toBe("7");
  });
});
