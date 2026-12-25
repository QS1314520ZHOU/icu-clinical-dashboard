import Link from "next/link";
import ReplayBoard from "@/components/ReplayBoard";

export const dynamic = "force-dynamic";

export default function ReplayPage() {
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-[18px] font-bold">时间回放（全科）</h1>
        <span className="text-[13px] text-host-muted">
          全科截面回放保留本路由；单患者统一事件时间轴见时间轴回放
        </span>
        <Link href="/timeline" className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
          单患者时间轴回放 →
        </Link>
      </div>
      <ReplayBoard />
    </div>
  );
}
