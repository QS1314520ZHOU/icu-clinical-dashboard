"use client";
/**
 * iframe 单页嵌入：?embed=1 隐藏顶栏/页脚/宿主提示条，只显页面本身。
 * 随 URL 变化即时生效（searchParams 变化 + popstate 前进后退）；
 * 站内跳转链接不带 embed 参数时沿用本次页面会话状态保持嵌入，
 * embed=0 显式退出，整页刷新无参数恢复非嵌入。
 * 状态只存模块变量，不落浏览器存储；隐藏 chrome 不是授权。
 */
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { resolveEmbedMode } from "@/lib/embed-mode";

// 客户端导航不重载模块：以此保持 embed；整页刷新自然重置
let sessionEmbed: string | null = null;

function applyEmbedMode() {
  const embed = resolveEmbedMode(window.location.search, sessionEmbed);
  sessionEmbed = embed ? "1" : "0";
  document.body.classList.toggle("embed-mode", embed);
}

export default function EmbedChrome() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // 路径/查询变化（含站内跳转）重新判定；前进后退走 popstate
  useEffect(() => {
    applyEmbedMode();
  }, [pathname, searchParams]);
  useEffect(() => {
    window.addEventListener("popstate", applyEmbedMode);
    return () => window.removeEventListener("popstate", applyEmbedMode);
  }, []);
  return null;
}
