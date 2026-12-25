/**
 * 页面骨架（SSR 不加载患者数据）：宿主授权成功后由客户端经受保护 API 加载，
 * 未授权/过期/撤销不显示患者数据。见 docs/SSR_DATA_SECURITY.md。
 */
import { TimelinePageClient } from "@/components/AuthorizedPages";

export const dynamic = "force-dynamic";

function parseHourParam(raw?: string): number | null {
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    patient?: string; fromHour?: string; toHour?: string;
    from?: string; to?: string;
  }>;
}) {
  const params = await searchParams;
  return (
    <TimelinePageClient
      patient={params.patient}
      fromHour={parseHourParam(params.fromHour)}
      toHour={parseHourParam(params.toHour)}
      from={params.from}
      to={params.to}
    />
  );
}
