/**
 * 平台页面服务端数据装配：统一走适配层（演示/真实隔离），
 * 列表页只拉总览截面 + 选中患者详情，避免真实模式逐患者调用
 * 带落盘副作用的后端评估接口。扩展数据由 workspace-data 按模式派生/映射。
 */
import { getAdapter } from "./adapters";
import { agentStatus } from "./agent";
import { dataMode } from "./datasource";
import { buildWorkspace, type PatientWorkspace } from "./workspace-data";

export async function loadOverview() {
  const overview = await getAdapter().getOverview();
  return { overview, mode: overview.datasource.mode === "real" ? "real" as const : "demo" as const };
}

export async function loadSelected(patientIdParam?: string) {
  const adapter = getAdapter();
  const overview = await adapter.getOverview();
  const mode = overview.datasource.mode === "real" ? "real" as const : "demo" as const;
  // 深链指定患者不存在时明确标记，禁止静默换成第一位患者（防看错患者）
  const patientNotFound = patientIdParam !== undefined
    && !overview.items.some((i) => i.patient.id === patientIdParam)
    ? patientIdParam : null;
  const selectedItem = patientNotFound
    ? null
    : overview.items.find((i) => i.patient.id === patientIdParam)
      ?? overview.items[0] ?? null;
  const detail = selectedItem
    ? await adapter.getPatientDetail(selectedItem.patient.id)
    : null;
  const workspace: PatientWorkspace | null = detail
    ? buildWorkspace({
      mode,
      patient: detail.patient,
      stay: detail.stay,
      series: detail.series,
      interventions: detail.interventions,
      latestHour: detail.snapshot.hour,
      stays: detail.stays,
    })
    : null;
  return {
    overview, mode, selectedItem, detail, workspace, patientNotFound,
    agent: agentStatus(),
    maxHour: overview.maxHour,
    // 服务端装配为全量列表；客户端 size=100 装配时按接口 total 标注截断
    listTotal: overview.items.length,
    listTruncated: false,
  };
}

export async function loadPatient(patientId: string, stayId?: string) {
  const adapter = getAdapter();
  const maxHour = await adapter.maxHour();
  // 指定 stay 不属于该患者时 detail 为 null，页面 404，禁止静默换当前 stay
  const detail = await adapter.getPatientDetail(
    patientId, stayId ? { stayId } : undefined,
  );
  if (!detail) return null;
  // 模式以 DATA_MODE 为准（适配器已按模式隔离，invalid 时上方已抛错）
  const mode = dataMode() === "real" ? "real" as const : "demo" as const;
  const workspace = buildWorkspace({
    mode,
    patient: detail.patient,
    stay: detail.stay,
    series: detail.series,
    interventions: detail.interventions,
    latestHour: detail.snapshot.hour,
    stays: detail.stays,
  });
  return { detail, workspace, mode, maxHour, agent: agentStatus() };
}

export type SelectedBundle = Awaited<ReturnType<typeof loadSelected>>;
export type PatientBundle = NonNullable<Awaited<ReturnType<typeof loadPatient>>>;
