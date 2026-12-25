import Link from "next/link";

export default function NotFound() {
  return (
    <div className="panel px-4 py-10 text-center">
      <p className="font-semibold">页面或患者不存在</p>
      <Link href="/" className="btn mt-4 inline-block">返回总览</Link>
    </div>
  );
}
