import DataUnavailable from "@/components/DataUnavailable";
import TimelineBoard from "@/components/TimelineBoard";
import { DatasourceUnavailableError } from "@/lib/datasource";
import { loadSelected } from "@/lib/platform-data";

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
  let bundle;
  try {
    bundle = await loadSelected(params.patient);
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return <DataUnavailable status={error.status} />;
    }
    throw error;
  }
  // 真实模式日期时间范围换算为 stay 内部小时（与 series 同口径）；
  // 演示模式直接用相对小时。非法时间忽略并由页面范围控件重新选择。
  let fromHour = parseHourParam(params.fromHour);
  let toHour = parseHourParam(params.toHour);
  if (bundle.mode === "real" && bundle.detail) {
    const snapshotMs = new Date(bundle.detail.snapshot.time).getTime();
    const toInternal = (iso?: string): number | null => {
      if (!iso) return null;
      const ms = new Date(iso).getTime();
      if (!Number.isFinite(ms) || !Number.isFinite(snapshotMs)) return null;
      return bundle.detail!.snapshot.hour - (snapshotMs - ms) / 3600_000;
    };
    fromHour = toInternal(params.from) ?? fromHour;
    toHour = toInternal(params.to) ?? toHour;
  }
  return (
    <TimelineBoard
      bundle={bundle}
      initialFromHour={fromHour}
      initialToHour={toHour}
    />
  );
}
