"use client";

/** 页面级错误边界：不直出原始报错（英文/字段名），给重试入口。 */
import EmptyState from "@/components/EmptyState";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <EmptyState
      kind="error"
      title="页面加载失败"
      detail="页面数据没能加载出来，暂无内容可显示，不按正常处理。请重试，仍失败请联系管理员。"
      onRetry={reset}
      retryLabel="重试"
    />
  );
}
