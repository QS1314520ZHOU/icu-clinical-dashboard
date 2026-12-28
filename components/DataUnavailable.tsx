"use client";

/** 数据源不可用整块提示：未配置/未接通与配置错误分开说，详情转人话。 */
import EmptyState from "./EmptyState";
import { humanizeErrorText } from "@/lib/empty-state";
import type { DatasourceStatus } from "@/lib/datasource";

export default function DataUnavailable({
  status, onRetry,
}: {
  status: DatasourceStatus;
  onRetry?: () => void;
}) {
  const kind = status.state === "invalid" ? "error" : "unavailable";
  return (
    <EmptyState
      kind={kind}
      title={status.label}
      detail={`${humanizeErrorText(status.detail, "数据源暂不可用")}，暂无数据可显示，不回退演示数据。`}
      onRetry={onRetry}
    />
  );
}
