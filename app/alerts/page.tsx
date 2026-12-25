/**
 * 页面骨架（SSR 不加载患者数据）：宿主授权成功后由客户端经受保护 API 加载，
 * 未授权/过期/撤销不显示患者数据。见 docs/SSR_DATA_SECURITY.md。
 */
import { AlertsPageClient } from "@/components/AuthorizedPages";

export const dynamic = "force-dynamic";

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ patientId?: string; alertId?: string; patient?: string }>;
}) {
  const params = await searchParams;
  return (
    <AlertsPageClient
      initialPatientId={params.patientId ?? params.patient ?? null}
      initialAlertId={params.alertId ?? null}
    />
  );
}
