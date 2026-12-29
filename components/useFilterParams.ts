"use client";

/**
 * 筛选状态 hook：初值从 URL 读（非法值回退默认），变更用
 * history.replaceState 同步回 URL（不触发路由重挂、不丢宿主参数）。
 * - layout effect 在首帧绘制前同步 URL，避免默认筛选闪烁；
 * - popstate 跟随浏览器前进/后退；
 * - spec 变化（如异步 bundle 标签）时更新并重新校验当前值；
 * - set 校验 allowed，非法值回退默认，不写进 URL。
 * 检索词不属于筛选 spec，禁止经此入 URL。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  applyFilterParams, countActiveFilters, parseFilterParams, type FilterSpec,
} from "@/lib/filter-params";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function useFilterParams(spec: FilterSpec) {
  const specRef = useRef(spec);
  specRef.current = spec;
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(spec).map(([k, r]) => [k, r.defaultValue])));
  const hydrated = useRef(false);

  useIsomorphicLayoutEffect(() => {
    setValues(parseFilterParams(window.location.search, specRef.current));
    hydrated.current = true;
    const onPopState = () => {
      setValues(parseFilterParams(window.location.search, specRef.current));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // spec allowed 变化后，当前值不在新 allowed 内则回退默认
  const specKey = JSON.stringify(
    Object.entries(spec).map(([k, r]) => [k, r.defaultValue, r.allowed ?? null]));
  useEffect(() => {
    if (!hydrated.current) return;
    setValues((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [key, rule] of Object.entries(specRef.current)) {
        const value = next[key] ?? rule.defaultValue;
        if (rule.allowed && !rule.allowed.includes(value)) {
          next[key] = rule.defaultValue;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [specKey]);

  useEffect(() => {
    if (!hydrated.current) return;
    const next = applyFilterParams(window.location.href, specRef.current, values);
    if (next !== window.location.href) {
      window.history.replaceState(null, "", next);
    }
  }, [values]);

  const set = useCallback((key: string, value: string) => {
    const rule = specRef.current[key];
    const next = rule?.allowed && !rule.allowed.includes(value)
      ? rule.defaultValue : value;
    setValues((prev) => (prev[key] === next ? prev : { ...prev, [key]: next }));
  }, []);

  const reset = useCallback(() => {
    setValues(Object.fromEntries(
      Object.entries(specRef.current).map(([k, r]) => [k, r.defaultValue])));
  }, []);

  return { values, set, reset, activeCount: countActiveFilters(spec, values) };
}
