"use client";

/** 平台主导航。AI 已嵌各工作页面，导航不再单列（/ai 路由保留为次级入口）。 */
import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "总览" },
  { href: "/monitor", label: "监护" },
  { href: "/labs", label: "检验" },
  { href: "/organ", label: "器官" },
  { href: "/sepsis", label: "脓毒症" },
  { href: "/risk", label: "风险预测" },
  { href: "/alerts", label: "预警" },
  { href: "/quality", label: "质控" },
  { href: "/timeline", label: "时间轴回放" },
  { href: "/department", label: "科室分析" },
];

export default function PlatformNav() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" || pathname.startsWith("/patients")
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav className="flex items-stretch overflow-x-auto">
      {NAV.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          // 不预取：未授权时不提前请求页面 RSC（骨架虽无患者数据仍避免）
          prefetch={false}
          className={`flex whitespace-nowrap border-b-[3px] px-2.5 text-[13px] ${
            isActive(item.href)
              ? "border-host-bright font-semibold text-host-blue"
              : "border-transparent text-host-text hover:border-host-bright hover:text-host-blue"
          }`}
        >
          <span className="flex items-center py-3">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}
