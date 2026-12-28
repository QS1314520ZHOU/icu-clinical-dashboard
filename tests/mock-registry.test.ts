import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MOCK_SOURCES } from "@/lib/mock-registry";

describe("Mock 统一登记", () => {
  it("登记入口文件均存在，id 唯一", () => {
    const ids = MOCK_SOURCES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of MOCK_SOURCES) {
      const file = s.entry.split("#")[0];
      expect(existsSync(file), `${s.id}: ${file}`).toBe(true);
    }
  });
});
