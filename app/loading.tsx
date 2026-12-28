import EmptyState from "@/components/EmptyState";

export default function Loading() {
  return <EmptyState kind="loading" title="加载中…" detail="正在加载页面数据。" />;
}
