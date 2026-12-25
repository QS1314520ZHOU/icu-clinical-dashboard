/**
 * 页面骨架（SSR 不加载患者数据）：宿主授权成功后由客户端经受保护 API 加载，
 * 未授权/过期/撤销不显示患者数据。见 docs/SSR_DATA_SECURITY.md。
 */
import { PatientPageClient } from "@/components/AuthorizedPages";

export const dynamic = "force-dynamic";

export default async function PatientPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; stay?: string }>;
}) {
  const { id } = await params;
  const { tab, stay } = await searchParams;
  return <PatientPageClient id={id} tab={tab} stay={stay} />;
}
