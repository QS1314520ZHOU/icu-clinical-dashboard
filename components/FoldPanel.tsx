"use client";

/**
 * 次要区块折叠面板：默认收起，标题行保留结论/计数，点开看明细。
 * 用原生 details/summary，键盘可达；开合指示由 globals .fold 提供。
 * 首屏只放核心结论与当前要处理的事，详情/复盘/趋势组走这里。
 */
import type { ReactNode } from "react";

export default function FoldPanel({
  title, hint, defaultOpen = false, bodyClassName = "px-4 py-3", children,
}: {
  title: ReactNode;
  /** 标题右侧的结论/计数（收起时也能看到关键信息） */
  hint?: ReactNode;
  defaultOpen?: boolean;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <details className="panel fold" open={defaultOpen || undefined}>
      <summary className="panel-title cursor-pointer">
        {title}
        {hint ? <span className="ml-auto text-[13px] font-normal text-host-muted">{hint}</span> : null}
      </summary>
      <div className={bodyClassName}>{children}</div>
    </details>
  );
}
