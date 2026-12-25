import Link from "next/link";

export default function NotFound() {
  return (
    <div className="panel px-4 py-10 text-center">
      <p className="font-semibold">页面或患者不存在</p>
      <p className="pt-2 text-[13px] text-host-muted">链接可能已失效，或患者已出科。</p>
      <Link href="/" className="btn mt-4 inline-block">返回总览</Link>
    </div>
  );
}
