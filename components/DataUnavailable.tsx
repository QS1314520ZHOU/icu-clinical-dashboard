import type { DatasourceStatus } from "@/lib/datasource";

export default function DataUnavailable({ status }: { status: DatasourceStatus }) {
  return (
    <div className="panel px-4 py-10 text-center">
      <div className="text-[16px] font-bold text-risk-high">{status.label}</div>
      <p className="pt-2 text-[13px] text-host-muted">{status.detail}</p>
      <p className="pt-1 text-[13px] text-host-muted">
        不回退演示数据、不降级本地文件。请检查 CLINICAL_API_BASE_URL、MONGODB_URI 等环境变量（见 README）。
      </p>
    </div>
  );
}
