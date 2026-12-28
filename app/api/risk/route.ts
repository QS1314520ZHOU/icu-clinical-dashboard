import { NextRequest, NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import {
  badRequest, handleAdapterError, readGuard, scopeGuard, unknownParams,
} from "@/lib/api-helpers";
import { inPatientScope } from "@/lib/host-session";
import {
  RISK_TASKS, buildRiskTasks, riskInputFromSnapshot, type RiskTaskCode,
} from "@/lib/risk-view";

export const dynamic = "force-dynamic";

const TASK_CODES = RISK_TASKS.map((t) => t.code);

/**
 * GET /api/risk?patient=p01&task=sepsis
 * 七任务趋势规则信号（非 ML）；模型未启用时 model.available=false
 * 且 prediction=null，不输出概率。patient 缺省返回全科列表。
 * 受保护只读：宿主 page:read + 科室范围；单患者校验患者/stay 范围，
 * 列表按授权范围过滤。
 */
export async function GET(request: NextRequest) {
  const guard = await readGuard(request, "page:read");
  if (guard instanceof NextResponse) return guard;
  const params = request.nextUrl.searchParams;
  const unknown = unknownParams(params, ["patient", "task"]);
  if (unknown) return badRequest(`未知参数：${unknown}`);
  const patientId = params.get("patient") ?? undefined;
  const task = params.get("task") ?? undefined;
  if (task && !TASK_CODES.includes(task as RiskTaskCode)) {
    return badRequest(`task 必须是 ${TASK_CODES.join(" / ")} 之一`);
  }
  if (patientId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(patientId)) {
    return badRequest("patient 参数不合法");
  }
  try {
    const adapter = getAdapter();
    const overview = await adapter.getOverview();
    const mode = overview.datasource.mode === "real" ? "real" : "demo";
    // 模型状态查询失败必须暴露，不得伪装「模型未启用」
    const modelStatus = overview.modelStatus
      ?? (adapter.getModelStatus ? await adapter.getModelStatus() : null);
    const model = {
      available: modelStatus?.available === true,
      label: modelStatus?.label ?? "模型未启用",
      version: modelStatus?.version ?? null,
      detail: modelStatus?.detail ?? null,
      /** 模型预测结果：未启用/未接入恒为 null，不冒充 */
      prediction: null,
      notice: modelStatus?.available
        ? "模型已启用但单患者预测结果接口未接入本页"
        : "模型未启用，暂无有效预测；以下为趋势规则信号（非 ML）",
    };
    const filterTasks = <T extends { code: RiskTaskCode }>(tasks: T[]) =>
      task ? tasks.filter((t) => t.code === task) : tasks;

    if (patientId) {
      const scope = scopeGuard(guard.context, patientId);
      if (scope) return scope;
      const detail = await adapter.getPatientDetail(
        patientId,
        guard.context.stayId ? { stayId: guard.context.stayId } : undefined,
      );
      if (!detail) {
        return NextResponse.json({ error: "患者不存在", code: "not_found" }, { status: 404 });
      }
      const actualScope = scopeGuard(guard.context, detail.patient.id, detail.stay.id);
      if (actualScope) return actualScope;
      return NextResponse.json({
        mode, model,
        patient: {
          id: detail.patient.id, bed: detail.stay.bed, name: detail.patient.name,
        },
        assessedAt: detail.snapshot.time,
        method: "trend-rule",
        tasks: filterTasks(buildRiskTasks(riskInputFromSnapshot({
          snapshot: detail.snapshot,
          interventions: detail.interventions,
          snapshotHour: detail.snapshot.hour,
        }))),
        datasource: overview.datasource,
      });
    }
    return NextResponse.json({
      mode, model,
      assessedAt: overview.asOf ?? overview.time,
      method: "trend-rule",
      patients: overview.items
        .filter((item) => inPatientScope(guard.context, item.patient.id, item.stay.id))
        .map((item) => ({
        id: item.patient.id, bed: item.stay.bed, name: item.patient.name,
        medicalGroup: item.patient.medicalGroup ?? null,
        tasks: filterTasks(buildRiskTasks(riskInputFromSnapshot({
          snapshot: item.snapshot,
          interventions: null,
          snapshotHour: item.snapshot.hour,
          tags: item.tags,
          tagsDefinitive: mode === "demo",
        }))),
      })),
      datasource: overview.datasource,
    });
  } catch (error) {
    return handleAdapterError(error);
  }
}
