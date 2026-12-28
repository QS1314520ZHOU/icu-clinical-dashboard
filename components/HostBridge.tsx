"use client";

/**
 * 宿主授权桥（前端）：iframe 嵌入 ICU 宿主，postMessage 接收宿主授权上下文。
 * 本系统不独立登录、不自建用户/角色体系；前端状态只作界面呈现，
 * 写操作授权由后端校验（lib/host-session.ts），隐藏按钮不是授权。
 *
 * - 真实模式：严格校验 origin 白名单与 event.source===window.parent，
 *   兼容 SmartCare 既有上下文消息（只授予页面查看）；宿主消息未到无权限；
 *   会话过期清本地上下文；授权令牌只保内存、只走请求头，不进 URL/存储。
 * - DEMO：模拟宿主面板切换不同授权/科室/过期，明确标 DEMO；
 *   预设经 /api/host/session 写 cookie，服务端按预设解析上下文。
 */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef,
  useState, type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  DEMO_HOST_PRESETS, LEGACY_HOST_MESSAGE, PendingPermissionRequests,
  applyHostMessage, createHostHandshake, createHostMessage,
  demoHostContext, demoHostPreset, effectiveHostContext, pageAccess,
  parseLegacySmartCareMessage, legacyHostContext, resolveHostTargetOrigin,
  uninitializedHostContext, validateHostMessage,
  type HostAuthorizationContext, type HostPermission,
} from "@/lib/host-bridge";

export interface HostBridgeValue {
  context: HostAuthorizationContext;
  /** 宿主下发的授权令牌（内存）；写请求以 x-host-grant-token 头携带 */
  grantToken: string | null;
  /** 向宿主请求权限，超时/未初始化按未授予 */
  requestPermission: (permission: HostPermission) => Promise<boolean>;
}

const HostBridgeContext = createContext<HostBridgeValue>({
  context: uninitializedHostContext(),
  grantToken: null,
  requestPermission: async () => false,
});

export function useHostAuthorization(): HostBridgeValue {
  return useContext(HostBridgeContext);
}

interface ProviderProps {
  mode: "demo" | "real" | "invalid";
  /** 服务端下发的允许宿主 origin 白名单（HOST_ALLOWED_ORIGINS） */
  allowedOrigins: string[];
  /** DEMO 当前模拟宿主预设 id（服务端 cookie 解析） */
  demoPresetId: string;
  children: ReactNode;
}

export function HostBridgeProvider({
  mode, allowedOrigins, demoPresetId, children,
}: ProviderProps) {
  const router = useRouter();
  const [context, setContext] = useState<HostAuthorizationContext>(() =>
    mode === "demo"
      ? demoHostContext(demoHostPreset(demoPresetId) ?? DEMO_HOST_PRESETS[0])
      : uninitializedHostContext());
  const [grantToken, setGrantToken] = useState<string | null>(null);
  const seenRef = useRef(new Set<string>());
  const pendingRef = useRef(new PendingPermissionRequests());
  const resolversRef = useRef(new Map<string, (granted: boolean) => void>());
  const targetOriginRef = useRef<string | null>(null);

  useEffect(() => {
    if (mode !== "real") return;
    // iframe 每次加载/刷新重新握手：清旧授权与已见消息，不复用旧上下文
    const handshake = createHostHandshake();
    seenRef.current = new Set();
    setContext(handshake.context);
    setGrantToken(null);

    const hint = new URLSearchParams(window.location.search).get("parentOrigin");
    let referrerOrigin: string | null = null;
    try {
      referrerOrigin = document.referrer ? new URL(document.referrer).origin : null;
    } catch { referrerOrigin = null; }
    const targetOrigin = resolveHostTargetOrigin({
      allowedOrigins, hint, referrerOrigin,
    });
    targetOriginRef.current = targetOrigin;

    const onMessage = (event: MessageEvent) => {
      const sourceIsParent = event.source === window.parent
        && window.parent !== window;
      // SmartCare 既有上下文：只作患者上下文与页面查看，不授予写权限
      const legacy = parseLegacySmartCareMessage(event.data);
      if (legacy) {
        if (!allowedOrigins.includes(event.origin) || !sourceIsParent) return;
        setContext((current) =>
          current.state === "authorized" ? current : legacyHostContext(legacy));
        return;
      }
      const validation = validateHostMessage(event.data, {
        origin: event.origin, allowedOrigins, sourceIsParent,
        seenRequestIds: seenRef.current,
      });
      if (!validation.ok) return;
      const { message } = validation;
      seenRef.current.add(message.requestId);
      if (seenRef.current.size > 500) {
        seenRef.current = new Set([...seenRef.current].slice(-250));
      }
      if (message.type === "PERMISSION_RESULT") {
        const permission = pendingRef.current.resolve(message.requestId);
        const resolve = resolversRef.current.get(message.requestId);
        if (permission && resolve) {
          resolversRef.current.delete(message.requestId);
          resolve(message.payload.granted === true);
        }
      }
      setContext((current) => {
        const applied = applyHostMessage(current, message);
        if (applied.grantToken !== undefined) setGrantToken(applied.grantToken);
        if (applied.navigatePath) router.push(applied.navigatePath);
        return applied.context;
      });
      if ((message.type === "HOST_INIT" || message.type === "AUTH_UPDATED")
        && targetOrigin) {
        window.parent.postMessage(
          createHostMessage("DASHBOARD_READY", {}, {
            requestId: message.requestId,
          }),
          targetOrigin,
        );
      }
    };
    window.addEventListener("message", onMessage);
    // 就绪通知：版本化 READY + SmartCareReady 兼容；目标 origin 必须精确，
    // 未配置白名单时不发送（不用 "*"）
    if (targetOrigin && window.parent !== window) {
      window.parent.postMessage(
        createHostMessage("READY", {
          capabilities: ["host-auth", "permission-request", "navigate"],
        }, { requestId: handshake.requestId }),
        targetOrigin,
      );
      window.parent.postMessage(
        { type: LEGACY_HOST_MESSAGE.ready }, targetOrigin);
    }
    return () => window.removeEventListener("message", onMessage);
    // allowedOrigins 由服务端下发，挂载时固定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 授权到期自动清本地上下文，停受保护操作
  useEffect(() => {
    if (!context.expiresAt) return;
    const delay = Date.parse(context.expiresAt) - Date.now();
    if (delay <= 0) {
      setContext((c) => effectiveHostContext(c));
      setGrantToken(null);
      return;
    }
    const timer = setTimeout(() => {
      setContext((c) => effectiveHostContext(c));
      setGrantToken(null);
    }, delay);
    return () => clearTimeout(timer);
  }, [context.expiresAt]);

  const requestPermission = useCallback(
    (permission: HostPermission): Promise<boolean> => {
      const targetOrigin = targetOriginRef.current;
      if (mode !== "real" || !targetOrigin || window.parent === window) {
        return Promise.resolve(false);
      }
      const message = createHostMessage("REQUEST_PERMISSION", { permission });
      pendingRef.current.add(message.requestId, permission, 5000);
      return new Promise<boolean>((resolve) => {
        resolversRef.current.set(message.requestId, resolve);
        window.parent.postMessage(message, targetOrigin);
        setTimeout(() => {
          const timedOut = pendingRef.current.expire();
          if (timedOut.includes(message.requestId)) {
            resolversRef.current.delete(message.requestId);
            resolve(false);
          }
        }, 5100);
      });
    }, [mode]);

  const value = useMemo<HostBridgeValue>(() => ({
    context: effectiveHostContext(context), grantToken, requestPermission,
  }), [context, grantToken, requestPermission]);

  return (
    <HostBridgeContext.Provider value={value}>
      {children}
    </HostBridgeContext.Provider>
  );
}

/** 顶栏宿主状态 + DEMO 模拟宿主面板（仅 演示） */
export function HostBridgeStatus({
  mode, demoPresetId,
}: { mode: "demo" | "real" | "invalid"; demoPresetId: string }) {
  const { context } = useHostAuthorization();
  const [presetId, setPresetId] = useState(demoPresetId);
  const [busy, setBusy] = useState(false);

  const [switchError, setSwitchError] = useState<string | null>(null);
  async function switchPreset(next: string) {
    const prev = presetId;
    setPresetId(next);
    setBusy(true);
    setSwitchError(null);
    try {
      const res = await fetch("/api/host/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset: next }),
      });
      if (!res.ok) throw new Error(`切换失败（${res.status}）`);
      window.location.reload();
    } catch {
      setPresetId(prev); // 失败回滚，不显示与服务端不一致的预设
      setSwitchError("模拟宿主切换失败，请重试");
      setBusy(false);
    }
  }

  if (mode === "demo") {
    return (
      <label className="flex items-center gap-1.5 text-[12px] text-host-muted">
        模拟宿主
        <select
          aria-label="演示模拟宿主授权"
          value={presetId}
          disabled={busy}
          onChange={(e) => switchPreset(e.target.value)}
          className="px-1 py-0.5 text-[12px] text-host-text"
        >
          {DEMO_HOST_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
        {switchError && <span role="alert" className="text-risk-high">{switchError}</span>}
      </label>
    );
  }
  const label = mode === "invalid" ? "宿主状态不可用"
    : context.state === "authorized"
      ? `宿主已授权${context.deptCodes.length ? `（${context.deptCodes.join("/")}）` : ""}`
      : context.state === "legacy-context" ? "宿主上下文已接收（只读）"
        : context.state === "expired" ? "宿主会话已过期" : "宿主未初始化";
  return (
    <span className="whitespace-nowrap text-[12px] text-host-muted">
      {label}
    </span>
  );
}

/** 无页面权限提示条（真实模式宿主未初始化/过期/未授权时显示） */
export function HostAccessBanner({
  mode,
}: { mode: "demo" | "real" | "invalid" }) {
  const { context } = useHostAuthorization();
  if (mode === "demo") return null;
  const access = pageAccess(context, mode);
  if (access.allowed) return null;
  return (
    <div className="host-access-banner border-b border-[#f0dcbb] bg-[#fdf3e3] px-4 py-1.5 text-center text-[12.5px] font-semibold text-[#92580a]">
      {access.reason}；写操作须宿主授权并经后端验证。
    </div>
  );
}
