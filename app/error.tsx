"use client";

export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="panel px-4 py-10 text-center">
      <p className="font-semibold text-risk-high">页面加载失败</p>
      <p className="pt-2 text-[13px] text-host-muted">{error.message || "未知错误"}（未展示替代数据）</p>
      <button type="button" className="btn mt-4" onClick={reset}>重试</button>
    </div>
  );
}
