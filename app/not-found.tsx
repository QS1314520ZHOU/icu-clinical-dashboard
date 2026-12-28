import Link from "next/link";
import EmptyState from "@/components/EmptyState";

export default function NotFound() {
  return (
    <EmptyState
      kind="not-found"
      title="页面或患者不存在"
      detail="该页面不存在，或患者已不在当前科室范围，请返回总览重新选择。"
      action={<Link href="/" className="btn btn-ghost">返回总览</Link>}
    />
  );
}
