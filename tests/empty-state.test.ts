import React, { createElement } from "react";

(globalThis as Record<string, unknown>).React = React;
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

import EmptyState, { PatientEmptyState } from "@/components/EmptyState";
import DataUnavailable from "@/components/DataUnavailable";
import { AuthorizedDataPlaceholder } from "@/components/AuthorizedData";
import QualityBoard from "@/components/QualityBoard";
import { classifyLoadError, humanizeErrorText } from "@/lib/empty-state";
import { HostDataError } from "@/lib/host-data";

/**
 * 空状态与错误态统一口径：无数据/缺失/未开通/接口失败/不存在分开说，
 * 文案中文人话（无英文报错、字段名、环境变量名、状态码），失败有重试。
 */
describe("错误文案人话化", () => {
  it("去掉环境变量名与状态码，保留中文说明", () => {
    expect(humanizeErrorText(
      "真实模式未配置 QUALITY_API_BASE_URL，ICU-05 正式统计未接通。",
      "兜底",
    )).toContain("正式统计未接通");
    expect(humanizeErrorText(
      "真实模式未配置 QUALITY_API_BASE_URL，ICU-05 正式统计未接通。",
      "兜底",
    )).not.toContain("QUALITY_API_BASE_URL");
    expect(humanizeErrorText("数据加载失败（503）", "兜底")).toBe("数据加载失败");
  });

  it("英文报错/字段名整句换人话兜底", () => {
    expect(humanizeErrorText("Failed to fetch", "网络请求失败")).toBe("网络请求失败");
    expect(humanizeErrorText("DATA_MODE 只能是 demo 或 real", "数据源配置错误"))
      .toBe("数据源配置错误");
    expect(humanizeErrorText("patientId is required", "请求不完整")).toBe("请求不完整");
    expect(humanizeErrorText(null, "兜底")).toBe("兜底");
    expect(humanizeErrorText("", "兜底")).toBe("兜底");
  });

  it("临床缩略语保留", () => {
    expect(humanizeErrorText("SOFA 不完整，需补测", "兜底")).toBe("SOFA 不完整，需补测");
  });
});

describe("加载错误分类", () => {
  it("无权限/未接通/不存在/普通失败分开", () => {
    expect(classifyLoadError(403).kind).toBe("unavailable");
    expect(classifyLoadError(503).title).toContain("未接通");
    expect(classifyLoadError(404).kind).toBe("not-found");
    expect(classifyLoadError(500).kind).toBe("error");
    expect(classifyLoadError(0).detail).toContain("不按正常处理");
  });
});

describe("EmptyState 渲染", () => {
  it("失败态有重试按钮，标题不用危急红", () => {
    const html = renderToString(createElement(EmptyState, {
      kind: "error", title: "数据加载失败",
      detail: "接口请求失败，不按正常处理。", onRetry: () => {},
    }));
    expect(html).toContain("重新加载");
    expect(html).not.toContain("text-risk-high");
  });

  it("患者不存在与暂无在院患者分开说，不换人", () => {
    const notFound = renderToString(createElement(PatientEmptyState, {
      patientNotFound: "zz-1",
    }));
    expect(notFound).toContain("患者不存在或已出科");
    expect(notFound).toContain("未自动切换到其他患者");
    expect(notFound).toContain("返回总览");
    const empty = renderToString(createElement(PatientEmptyState, {
      patientNotFound: null,
    }));
    expect(empty).toContain("暂无在院患者");
  });

  it("授权门控失败态：人话 + 重新加载，不直出状态码", () => {
    const html = renderToString(createElement(AuthorizedDataPlaceholder, {
      status: "error", deniedReason: "",
      error: new HostDataError("数据加载失败（500）", 500),
      onRetry: () => {},
    }));
    expect(html).toContain("数据加载失败");
    expect(html).toContain("重新加载");
    expect(html).not.toContain("500");
  });

  it("等待授权与加载中分开说", () => {
    const waiting = renderToString(createElement(AuthorizedDataPlaceholder, {
      status: "waiting", deniedReason: "等待宿主授权初始化，未授权不加载患者数据",
    }));
    expect(waiting).toContain("等待宿主授权");
    const loading = renderToString(createElement(AuthorizedDataPlaceholder, {
      status: "loading", deniedReason: "",
    }));
    expect(loading).toContain("加载数据中");
  });

  it("数据源不可用详情不直出环境变量名", () => {
    const html = renderToString(createElement(DataUnavailable, {
      status: {
        mode: "real", state: "unconfigured", label: "真实数据未配置",
        detail: "真实模式未配置 CLINICAL_API_BASE_URL，不回退演示数据",
        backendConfigured: false, checkedAt: "2026-12-28T00:00:00.000Z",
      },
    }));
    expect(html).toContain("真实数据未配置");
    expect(html).not.toContain("CLINICAL_API_BASE_URL");
  });

  it("质控未接通有人话说明与重试，不直出字段名", () => {
    const html = renderToString(createElement(QualityBoard, {
      mode: "real", summary: null,
      unavailableReason: "真实模式未配置 QUALITY_API_BASE_URL。",
      onRetry: () => {},
    }));
    expect(html).toContain("质控规则源未接通");
    expect(html).toContain("不回退演示数据");
    expect(html).toContain("重新加载");
    expect(html).not.toContain("QUALITY_API_BASE_URL");
  });
});
