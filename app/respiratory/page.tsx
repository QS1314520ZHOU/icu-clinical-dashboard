/**
 * 页面骨架（SSR 不加载患者数据）：宿主授权成功后由客户端经受保护 API 加载，
 * 未授权/过期/撤销不显示患者数据。见 docs/SSR_DATA_SECURITY.md。
 */
import { SelectedPageClient } from "@/components/AuthorizedPages";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: { searchParams: Promise<{ patient?: string }> }) {
  const { patient } = await searchParams;
  return <SelectedPageClient kind="respiratory" patient={patient} />;
}
