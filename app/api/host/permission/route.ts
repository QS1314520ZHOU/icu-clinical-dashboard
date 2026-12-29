import { NextRequest, NextResponse } from "next/server";
import { HOST_PERMISSIONS, type HostPermission } from "@/lib/host-bridge";
import { authorizeHostRequest } from "@/lib/host-session";
import { badRequest, publicRateLimit, readJsonBody } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/**
 * POST /api/host/permission  body: { permission, deptCode? }
 * 后端权限校验：按宿主授权上下文（DEMO 模拟宿主 / 真实后端验证令牌）
 * 判断能力与科室范围。前端隐藏按钮不是授权，写接口仍各自校验。
 * deptCode 显式传入时按该科室校验，改参数不能越权；
 * 未传按资源科室校验，资源科室未知拒绝（不默认放行）。
 */
export async function POST(request: NextRequest) {
  const limited = publicRateLimit(request, "host-permission", 120);
  if (limited) return limited;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.error) return parsed.error;
  const body = parsed.body as { permission?: unknown; deptCode?: unknown };
  if (!(HOST_PERMISSIONS as string[]).includes(body.permission as string)) {
    return badRequest(`permission 必须是 ${HOST_PERMISSIONS.join(" / ")} 之一`);
  }
  if (body.deptCode !== undefined && body.deptCode !== null
    && (typeof body.deptCode !== "string" || body.deptCode.length > 32)) {
    return badRequest("deptCode 必须是长度不超过 32 的字符串");
  }
  const result = await authorizeHostRequest(
    request, body.permission as HostPermission,
    body.deptCode === undefined ? {} : { deptCode: body.deptCode as string | null },
  );
  if (result.error) {
    return NextResponse.json(
      { allowed: false, error: result.error.message, code: result.error.code },
      { status: result.error.status },
    );
  }
  const { context } = result;
  return NextResponse.json({
    allowed: true,
    permission: body.permission,
    demo: context.demo,
    deptCodes: context.deptCodes,
    verifiedByBackend: context.verifiedByBackend,
  });
}
