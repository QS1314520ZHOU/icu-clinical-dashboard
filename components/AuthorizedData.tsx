"use client";

/**
 * 宿主授权后数据加载门控：SSR 只渲染骨架（本组件初始状态即骨架，
 * 不含任何患者数据），宿主 postMessage 授权成功后才经受保护 API 加载。
 * 授权过期/撤销/上下文变化时旧数据立即不可见（key 不匹配即骨架）、
 * 旧请求 AbortController 取消 + 代次守卫防回写；未授权不发起患者请求。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useHostAuthorization } from "./HostBridge";
import EmptyState from "./EmptyState";
import { classifyLoadError, humanizeErrorText } from "@/lib/empty-state";
import type { HostPermission } from "@/lib/host-bridge";
import {
  HostDataError, LoadGuard, authFingerprint, canLoadHostData,
  hostDataDeniedReason,
} from "@/lib/host-data";

export type AuthorizedDataState<T> =
  | { status: "waiting" | "loading"; data: null; error: null }
  | { status: "ready"; data: T; error: null }
  | { status: "error"; data: null; error: HostDataError };

export function useAuthorizedData<T>(
  permission: HostPermission,
  depsKey: string,
  loader: (signal: AbortSignal, grantToken: string | null) => Promise<T>,
): AuthorizedDataState<T> & {
  fingerprint: string; deniedReason: string; retry: () => void;
} {
  const { context, grantToken } = useHostAuthorization();
  const fingerprint = authFingerprint(context, grantToken);
  const authorized = canLoadHostData(context, permission);
  // 失败重试：递增代次重跑 loader，授权指纹不变、旧数据仍不残留
  const [retryNonce, setRetryNonce] = useState(0);
  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);
  const currentKey = `${permission}|${depsKey}|${fingerprint}|${retryNonce}`;
  const [state, setState] = useState<{
    key: string; value: AuthorizedDataState<T>;
  }>({ key: "", value: { status: "waiting", data: null, error: null } });
  const guardRef = useRef(new LoadGuard());
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    const guard = guardRef.current;
    const generation = guard.begin();
    if (!authorized) {
      setState({
        key: currentKey,
        value: { status: "waiting", data: null, error: null },
      });
      return () => guard.invalidate();
    }
    const controller = new AbortController();
    setState({
      key: currentKey,
      value: { status: "loading", data: null, error: null },
    });
    loaderRef.current(controller.signal, grantToken)
      .then((data) => {
        if (!guard.isCurrent(generation)) return; // 旧授权/旧参数响应不回写
        setState({ key: currentKey, value: { status: "ready", data, error: null } });
      })
      .catch((error: unknown) => {
        if (!guard.isCurrent(generation)) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setState({
          key: currentKey,
          value: {
            status: "error", data: null,
            error: error instanceof HostDataError
              ? error
              : new HostDataError(
                error instanceof Error ? error.message : "数据加载失败", 0),
          },
        });
      });
    return () => {
      guard.invalidate();
      controller.abort();
    };
    // loader 经 ref 读取，授权指纹/参数变化才重新加载并清旧数据
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey, authorized]);

  // 授权已变化但 effect 未跑时，旧 key 数据立即不可见（过期/撤销即清空）
  const value: AuthorizedDataState<T> = state.key === currentKey
    ? state.value
    : { status: authorized ? "loading" : "waiting", data: null, error: null };
  return {
    ...value, fingerprint, retry,
    deniedReason: hostDataDeniedReason(context, permission),
  };
}

/**
 * 未授权/加载/失败骨架：不含患者数据。
 * 等待授权、加载中、无权限、未接通、接口失败分开说；失败给重新加载入口，
 * 原始报错转人话（英文/字段名/状态码不直出）。
 */
export function AuthorizedDataPlaceholder({
  status, deniedReason, error, onRetry,
}: {
  status: "waiting" | "loading" | "error";
  deniedReason: string;
  error?: HostDataError | null;
  onRetry?: () => void;
}) {
  if (status === "error") {
    const classified = classifyLoadError(error?.status ?? 0);
    const detail = humanizeErrorText(error?.message, classified.detail);
    return (
      <EmptyState
        kind={classified.kind}
        title={classified.title}
        detail={detail === classified.title ? classified.detail : detail}
        onRetry={onRetry}
      />
    );
  }
  if (status === "loading") {
    return (
      <EmptyState
        kind="loading"
        title="加载数据中…"
        detail="授权已确认，正在加载页面数据。"
      />
    );
  }
  return (
    <EmptyState
      kind="unavailable"
      title="等待宿主授权"
      detail={humanizeErrorText(deniedReason, "未授权不加载患者数据，请在宿主重新进入。")}
    />
  );
}

/** 统一渲染：ready 才渲染 children（key=授权指纹，授权变化整树重挂清状态） */
export function AuthorizedGate<T>({
  state, children,
}: {
  state: AuthorizedDataState<T> & {
    fingerprint: string; deniedReason: string; retry?: () => void;
  };
  children: (data: T) => ReactNode;
}) {
  if (state.status !== "ready") {
    return (
      <AuthorizedDataPlaceholder
        status={state.status}
        deniedReason={state.deniedReason}
        error={state.status === "error" ? state.error : null}
        onRetry={state.retry}
      />
    );
  }
  return <div key={state.fingerprint}>{children(state.data)}</div>;
}
