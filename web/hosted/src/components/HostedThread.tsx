import { lazy, Suspense, type ComponentProps } from "react";

const Runtime = lazy(() => import("./HostedThreadProjection").then(module => ({ default: module.HostedThreadRuntime })));
export const HostedThreadMessages = lazy(() => import("./HostedThreadProjection").then(module => ({ default: module.HostedThreadMessages })));
export const AgentComposer = lazy(() => import("./HostedThreadProjection").then(module => ({ default: module.AgentComposer })));

export function HostedThreadRuntime(props: ComponentProps<typeof Runtime>) {
  return <Suspense fallback={<p className="loading-line" role="status">正在打开对话…</p>}>
    <Runtime {...props} />
  </Suspense>;
}
