import Link from "next/link";
import ReplayBoard from "@/components/ReplayBoard";

export const dynamic = "force-dynamic";

export default function ReplayPage() {
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-[16px] font-semibold">时间回放</h1>
        <span className="border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px text-[12px] font-semibold text-[#92580a]">相对小时为演示口径</span>
        <Link href="/timeline" className="ml-auto text-[13px] font-semibold text-host-blue hover:underline">
          单患者时间轴回放 →
        </Link>
      </div>
      <ReplayBoard />
    </div>
  );
}
