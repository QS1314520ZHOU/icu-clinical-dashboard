"use client";
/** iframe 单页嵌入：?embed=1 隐藏顶栏/页脚，只显页面本身。隐藏 chrome 不是授权，宿主授权不变。 */
import { useEffect } from "react";
export default function EmbedChrome() {
  useEffect(() => {
    const embed = new URLSearchParams(window.location.search).get("embed") === "1";
    document.body.classList.toggle("embed-mode", embed);
  }, []);
  return null;
}
