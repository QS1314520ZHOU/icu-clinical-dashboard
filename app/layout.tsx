import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "ICU 临床监护仪表盘（演示）",
  description: "多床位风险总览、SOFA/qSOFA 评分、脓毒症预警与时间回放演示",
};

const NAV = [
  { href: "/", label: "床位总览" },
  { href: "/alerts", label: "预警中心" },
  { href: "/replay", label: "时间回放" },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="font-sans">
        <header className="border-b-2 border-host-blue bg-white">
          <div className="mx-auto flex max-w-[1440px] items-stretch justify-between px-4">
            <div className="flex items-center gap-6">
              <div className="py-3 text-[17px] font-bold text-host-blue">
                ICU 临床监护
                <span className="ml-2 border border-[#f0dcbb] bg-[#fdf3e3] px-1.5 py-px align-middle text-[12px] font-semibold text-risk-warn">
                  演示数据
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
              重症医学科 · 12 床在院
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1440px] px-4 py-4">{children}</main>
        <footer className="mx-auto max-w-[1440px] px-4 pb-6 text-[12px] text-host-muted">
          本系统为演示项目，数据为模拟生成，评分与预警仅供教学演示，不得用于临床决策。
        </footer>
      </body>
    </html>
  );
}
