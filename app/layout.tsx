import type { Metadata } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import PlatformNav from "@/components/PlatformNav";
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

export const metadata: Metadata = {
  title: "ICU 临床监护仪表盘",
  description: "ICU 智能监护与临床决策支持平台：总览/监护/检验/器官/脓毒症/预警",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const mode = dataMode();
  const ds = datasourceStatus();
  const db = databaseConfigStatus();
  const badgeClass = ds.state === "demo"
    ? "border-[#b9dcf6] bg-[#e5f2fc] text-[#1558b0]"
    : ds.state === "connected"
      ? "border-[#c4e2d0] bg-[#e9f5ee] text-risk-stable"
      : "border-[#f3c2c2] bg-[#fdecec] text-risk-high";
  const cookieStore = await cookies();
  const demoPresetId = demoHostPreset(cookieStore.get(DEMO_HOST_COOKIE)?.value)?.id
    ?? DEMO_HOST_DEFAULT_PRESET;
  return (
    <html lang="zh-CN">
      <body className="font-sans">
        <HostBridgeProvider
          mode={mode}
          allowedOrigins={allowedHostOrigins()}
          demoPresetId={demoPresetId}
        >
          <header className="border-b-2 border-host-blue bg-white">
            <div className="mx-auto flex max-w-[1440px] items-stretch justify-between px-4">
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <div className="shrink-0 py-3 text-[17px] font-semibold text-host-blue">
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
                <PlatformNav />
              </div>
              <div className="hidden shrink-0 items-center gap-2 py-2 md:flex">
                <NlQuerySearch />
                <span className="hidden text-[13px] text-host-muted 2xl:inline">
                  重症医学科
                </span>
                <HostBridgeStatus mode={mode} demoPresetId={demoPresetId} />
                <RealtimeStatus mode={mode} />
              </div>
            </div>
          </header>
          <HostAccessBanner mode={mode} />
          <main className="mx-auto max-w-[1440px] px-4 py-4">{children}</main>
          <footer className="mx-auto max-w-[1440px] px-4 pb-6 text-[12px] text-host-muted">
            {modeFooterText(mode)}
          </footer>
        </HostBridgeProvider>
      </body>
    </html>
  );
}
