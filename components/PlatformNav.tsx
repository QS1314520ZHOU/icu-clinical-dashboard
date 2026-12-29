"use client";

/** 平台主导航。AI 已嵌各工作页面，导航不再单列（/ai 路由保留为次级入口）。 */
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { preservedHref } from "@/lib/filter-params";

const NAV = [
  { href: "/", label: "总览" },
  { href: "/monitor", label: "监护" },
  { href: "/labs", label: "检验" },
  { href: "/organ", label: "器官" },
  { href: "/sepsis", label: "脓毒症" },
  { href: "/nutrition", label: "营养" },
  { href: "/respiratory", label: "呼吸治疗" },
  { href: "/risk", label: "风险预测" },
  { href: "/alerts", label: "预警" },
  { href: "/quality", label: "质控" },
  { href: "/timeline", label: "时间轴回放" },
  { href: "/department", label: "科室分析" },
];

function PlatformNavInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" || pathname.startsWith("/patients")
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label="主导航" className="platform-nav order-3 flex w-full min-w-0 items-stretch overflow-x-auto border-t border-[#e3ecf8] xl:order-none xl:w-auto xl:border-t-0">
      {NAV.map((item) => (
        <Link
          key={item.href}
          href={preservedHref(item.href, search, {
            preserve: ["patient", "embed", "stay"],
          })}
          // 不预取：未授权时不提前请求页面 RSC（骨架虽无患者数据仍避免）
          prefetch={false}
          aria-current={isActive(item.href) ? "page" : undefined}
          className={`flex whitespace-nowrap border-b-2 px-2 py-2 text-[13.5px] xl:px-2.5 xl:py-0 ${
            isActive(item.href)
              ? "border-host-blue font-semibold text-host-blue"
              : "border-transparent text-host-text hover:border-host-bright hover:text-host-blue"
          }`}
        >
          <span className="flex items-center">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

export default function PlatformNav() {
  return (
    <Suspense fallback={null}>
      <PlatformNavInner />
    </Suspense>
  );
}
