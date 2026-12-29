"use client";

/**
 * 多条件筛选条共用件：淡蓝底条带与页面融为一体，标签段 + 控件一体对齐，
 * 选中态浅蓝克制（不用实心蓝/胶囊/渐变）。样式在 globals.css 的 filter-*。
 */
import type { ReactNode } from "react";

export function FilterSelect({
  label, value, onChange, options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
}) {
  // 首项为默认（全部/默认排序），偏离默认即已选条件，标签段加深提示
  const active = options.length > 0 && value !== options[0].value;
  return (
    <label className={`filter-field${active ? " active" : ""}`}>
      <span className="filter-field-label">{label}</span>
      <select
        value={value} aria-label={label}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

export function FilterBar({
  children, shown, total, unit = "条", activeCount, onReset,
}: {
  children: ReactNode;
  shown: number;
  total: number;
  unit?: string;
  activeCount: number;
  onReset: () => void;
}) {
  return (
    <div className="filter-bar">
      {children}
      <span className="filter-tail">
        <span className="filter-count" role="status">
        {activeCount > 0
          ? `筛选后 ${shown} / 共 ${total} ${unit}`
          : `共 ${total} ${unit}`}
        </span>
        {activeCount > 0 && (
          <button type="button" className="btn btn-ghost filter-reset" onClick={onReset}>
            重置筛选（{activeCount}）
          </button>
        )}
      </span>
    </div>
  );
}
