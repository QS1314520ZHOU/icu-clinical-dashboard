"use client";

/**
 * 宿主授权后数据加载门控：SSR 只渲染骨架（本组件初始状态即骨架，
 * 不含任何患者数据），宿主 postMessage 授权成功后才经受保护 API 加载。
 * 授权过期/撤销/上下文变化时旧数据立即不可见（key 不匹配即骨架）、
 * 旧请求 AbortController 取消 + 代次守卫防回写；未授权不发起患者请求。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useHostAuthorization } from "./HostBridge";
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
): AuthorizedDataState<T> & { fingerprint: string; deniedReason: string } {
  const { context, grantToken } = useHostAuthorization();
  const fingerprint = authFingerprint(context, grantToken);
  const authorized = canLoadHostData(context, permission);
  const currentKey = `${permission}|${depsKey}|${fingerprint}`;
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
    ...value, fingerprint,
    deniedReason: hostDataDeniedReason(context, permission),
  };
}

/** 未授权/加载/失败骨架：不含患者数据，文案区分等待授权与加载失败 */
export function AuthorizedDataPlaceholder({
  status, deniedReason, error,
}: {
  status: "waiting" | "loading" | "error";
  deniedReason: string;
  error?: HostDataError | null;
}) {
  if (status === "error") {
    return (
      <div className="panel px-4 py-10 text-center">
        <p className="font-semibold text-risk-high">
          {error?.message ?? "数据加载失败"}
        </p>
        <p className="pt-2 text-[13px] text-host-muted">
          未显示旧数据；请确认宿主授权与数据源状态后刷新。
        </p>
      </div>
    );
  }
  return (
    <div className="panel px-4 py-10 text-center text-host-muted" aria-busy="true">
      {status === "loading" ? "授权已确认，加载数据中…" : deniedReason}
    </div>
  );
}

/** 统一渲染：ready 才渲染 children（key=授权指纹，授权变化整树重挂清状态） */
export function AuthorizedGate<T>({
  state, children,
}: {
  state: AuthorizedDataState<T> & { fingerprint: string; deniedReason: string };
  children: (data: T) => ReactNode;
}) {
  if (state.status !== "ready") {
    return (
      <AuthorizedDataPlaceholder
        status={state.status}
        deniedReason={state.deniedReason}
        error={state.status === "error" ? state.error : null}
      />
    );
  }
  return <div key={state.fingerprint}>{children(state.data)}</div>;
}
