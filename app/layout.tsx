import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import "./globals.css";
import PlatformNav from "@/components/PlatformNav";
import EmbedChrome from "@/components/EmbedChrome";
import { NlQuerySearch } from "@/components/AiFeaturesPanel";
import RealtimeStatus from "@/components/RealtimeStatus";
import {
  HostAccessBanner, HostBridgeProvider, HostBridgeStatus,
} from "@/components/HostBridge";
import { dataMode, datasourceStatus } from "@/lib/datasource";
import { databaseConfigStatus } from "@/lib/mongo";
import {
  DEMO_HOST_COOKIE, DEMO_HOST_DEFAULT_PRESET, demoHostPreset, modeFooterText,
} from "@/lib/host-bridge";
import { allowedHostOrigins } from "@/lib/host-session";
import { humanizeErrorText } from "@/lib/empty-state";

export const metadata: Metadata = {
  title: "ICU 临床监护仪表盘",
  description: "ICU 智能监护与临床决策支持平台：总览/监护/检验/器官/脓毒症/预警",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const mode = dataMode();
  const ds = datasourceStatus();
  const db = databaseConfigStatus();
  // 演示标记中性灰；连接/异常才用状态色
  const badgeClass = ds.state === "demo"
    ? "border-[#d8dde5] bg-[#f2f4f7] text-host-muted"
    : ds.state === "connected"
      ? "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable"
      : "border-[#f0dcbb] bg-[#fdf3e3] text-[#92580a]";
  const cookieStore = await cookies();
  const demoPresetId = demoHostPreset(cookieStore.get(DEMO_HOST_COOKIE)?.value)?.id
    ?? DEMO_HOST_DEFAULT_PRESET;
  return (
    <html lang="zh-CN">
      <body className="font-sans">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-white focus:px-3 focus:py-2 focus:text-host-blue"
        >
          跳过导航到主内容
        </a>
        <HostBridgeProvider
          mode={mode}
          allowedOrigins={allowedHostOrigins()}
          demoPresetId={demoPresetId}
        >
          <header className="border-b border-[#d9e4f2] bg-white shadow-[0_1px_3px_rgba(30,60,110,0.06)]">
            {/* 窄屏（宿主 iframe ≤1024）顶栏两行：标题+状态一行、导航整行，
                导航不被挤压截断；xl 起恢复单行 */}
            <div className="mx-auto flex max-w-[1440px] flex-wrap items-stretch px-3 sm:px-4 xl:h-[52px] xl:flex-nowrap">
              <div className="flex min-h-[48px] shrink-0 items-center gap-2 pr-2 xl:min-h-0">
                <span className="text-[16px] font-semibold text-host-blue">
                  ICU 临床监护
                </span>
                <span
                  title={`${humanizeErrorText(ds.detail, ds.label)}；${humanizeErrorText(db.detail, "数据库状态未知")}`}
                  className={`rounded border px-1.5 text-[12px] leading-5 ${badgeClass}`}
                >
                  {ds.label}
                </span>
              </div>
              <PlatformNav />
              <div className="ml-auto hidden shrink-0 items-center gap-3 pl-3 md:flex">
                <NlQuerySearch />
                <HostBridgeStatus mode={mode} demoPresetId={demoPresetId} />
                <RealtimeStatus mode={mode} />
              </div>
            </div>
          </header>
          <Suspense fallback={null}>
            <EmbedChrome />
          </Suspense>
          <HostAccessBanner mode={mode} />
          <main id="main-content" className="mx-auto max-w-[1440px] px-3 py-3 sm:px-4">{children}</main>
          <footer className="mx-auto max-w-[1440px] px-3 pb-6 text-[12px] text-host-muted sm:px-4">
            {modeFooterText(mode)}
          </footer>
        </HostBridgeProvider>
      </body>
    </html>
  );
}
