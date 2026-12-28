import type { DatasourceStatus } from "@/lib/datasource";

export default function DataUnavailable({ status }: { status: DatasourceStatus }) {
  return (
    <div className="panel px-4 py-10 text-center">
      <div className="text-[16px] font-semibold text-risk-high">{status.label}</div>
      <p className="pt-2 text-[13px] text-host-muted">{status.detail}</p>
    </div>
  );
}
