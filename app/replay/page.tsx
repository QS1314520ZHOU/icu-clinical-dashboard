import ReplayBoard from "@/components/ReplayBoard";

export const dynamic = "force-dynamic";

export default function ReplayPage() {
  return (
    <div>
      <h1 className="mb-3 text-[18px] font-bold">时间回放</h1>
      <ReplayBoard />
    </div>
  );
}
