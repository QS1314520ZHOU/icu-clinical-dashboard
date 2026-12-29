"use client";

/**
 * 筛选状态 hook：初值从 URL 读（非法值回退默认），变更用
 * history.replaceState 同步回 URL（不触发路由重挂、不丢宿主参数）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyFilterParams, countActiveFilters, parseFilterParams, type FilterSpec,
} from "@/lib/filter-params";

export function useFilterParams(spec: FilterSpec) {
  const specRef = useRef(spec);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(spec).map(([k, r]) => [k, r.defaultValue])));
  const hydrated = useRef(false);

  useEffect(() => {
    setValues(parseFilterParams(window.location.search, specRef.current));
    hydrated.current = true;
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    const next = applyFilterParams(window.location.href, specRef.current, values);
    if (next !== window.location.href) {
      window.history.replaceState(null, "", next);
    }
  }, [values]);

  const set = useCallback((key: string, value: string) => {
    setValues((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  }, []);

  const reset = useCallback(() => {
    setValues(Object.fromEntries(
      Object.entries(specRef.current).map(([k, r]) => [k, r.defaultValue])));
  }, []);

  return { values, set, reset, activeCount: countActiveFilters(spec, values) };
}
