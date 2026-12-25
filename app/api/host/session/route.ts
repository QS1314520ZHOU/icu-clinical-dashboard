import { NextRequest, NextResponse } from "next/server";
import { dataMode } from "@/lib/datasource";
import {
  DEMO_HOST_COOKIE, DEMO_HOST_PRESETS, demoHostPreset,
} from "@/lib/host-bridge";
import { hostSessionStatus } from "@/lib/host-session";
import { badRequest, jsonError, unknownParams } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/host/session — 宿主授权上下文状态（不回显令牌/校验地址）。
 * POST 仅 DEMO：切换模拟宿主预设（不同授权/科室/过期），写 cookie；
 * 真实模式拒绝模拟，身份与权限只能由 ICU 宿主确认。
 * DELETE 仅 DEMO：清除模拟宿主预设，回到默认模拟授权。
 */
export async function GET(request: NextRequest) {
  const unknown = unknownParams(request.nextUrl.searchParams, []);
  if (unknown) return badRequest(`未知参数 ${unknown}`);
  const status = await hostSessionStatus(request);
  return NextResponse.json({
    ...status,
    demoPresets: status.mode === "demo"
      ? DEMO_HOST_PRESETS.map((p) => ({ id: p.id, label: p.label }))
      : [],
  });
}

export async function POST(request: NextRequest) {
  if (dataMode() !== "demo") {
    return jsonError(
      "真实模式不可模拟宿主：身份与权限由 ICU 宿主确认", 403, "demo_host_forbidden");
  }
  let body: { preset?: unknown };
  try {
    body = await request.json();
  } catch {
    return badRequest("请求体不是合法 JSON");
  }
  const preset = typeof body.preset === "string"
    ? demoHostPreset(body.preset) : null;
  if (!preset) return badRequest("preset 必须是 DEMO 模拟宿主预设 id");
  const response = NextResponse.json({
    ok: true, demo: true, preset: preset.id,
    label: `DEMO模拟宿主·${preset.label}`,
  });
  response.cookies.set(DEMO_HOST_COOKIE, preset.id, {
    httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 8,
  });
  return response;
}

export async function DELETE() {
  if (dataMode() !== "demo") {
    return jsonError(
      "真实模式不可模拟宿主：身份与权限由 ICU 宿主确认", 403, "demo_host_forbidden");
  }
  const response = NextResponse.json({ ok: true, demo: true });
  response.cookies.delete(DEMO_HOST_COOKIE);
  return response;
}
