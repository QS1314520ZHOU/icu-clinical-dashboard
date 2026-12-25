import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { datasourceStatus } from "@/lib/datasource";
import { databaseConfigStatus } from "@/lib/mongo";

export const metadata: Metadata = {
  title: "ICU 临床监护仪表盘",
  description: "多床位风险总览、SOFA/qSOFA 评分、脓毒症预警与时间回放演示",
};

const NAV = [
  { href: "/", label: "床位总览" },
  { href: "/alerts", label: "预警中心" },
  { href: "/replay", label: "时间回放" },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const ds = datasourceStatus();
  const db = databaseConfigStatus();
  const badgeClass = ds.state === "demo"
    ? "border-[#f0dcbb] bg-[#fdf3e3] text-risk-warn"
    : ds.state === "connected"
      ? "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable"
      : "border-[#f3c2c2] bg-[#fdecec] text-risk-high";
  return (
    <html lang="zh-CN">
      <body className="font-sans">
        <header className="border-b-2 border-host-blue bg-white">
          <div className="mx-auto flex max-w-[1440px] items-stretch justify-between px-4">
            <div className="flex items-center gap-6">
              <div className="py-3 text-[17px] font-bold text-host-blue">
                ICU 临床监护
                <span
                  title={ds.detail}
                  className={`ml-2 border px-1.5 py-px align-middle text-[12px] font-semibold ${badgeClass}`}
                >
                  {ds.label}
                </span>
                <span
                  title={db.detail}
                  className="ml-2 border border-[#d7e5f7] bg-[#f4f8ff] px-1.5 py-px align-middle text-[12px] font-semibold text-host-blue"
                >
                  {db.label}
                </span>
              </div>
              <nav className="flex items-stretch">
                {NAV.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="flex items-center border-b-[3px] border-transparent px-4 text-[14px] text-host-text hover:border-host-bright hover:text-host-blue"
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            </div>
            <div className="hidden items-center text-[13px] text-host-muted md:flex">
              重症医学科
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1440px] px-4 py-4">{children}</main>
        <footer className="mx-auto max-w-[1440px] px-4 pb-6 text-[12px] text-host-muted">
          评分与预警为规则评估（非机器学习模型），演示数据为模拟生成；数据库为 MongoDB（演示/真实分库），真实模式须经医院接口联调后方可临床使用。
        </footer>
      </body>
    </html>
  );
}
