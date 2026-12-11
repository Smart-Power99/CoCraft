"use client";
import { useEffect, useRef } from "react";
import {
  mountDeepAgentComposer,
  type DeepAgentComposerOptions,
} from "./DeepAgentComposerEngine.js";
import type { MotionController } from "./motion-runtime.ts";

export function DeepAgentComposer({
  options,
  className,
}: {
  options?: DeepAgentComposerOptions;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const initialOptions = useRef(options);
  const controller = useRef<MotionController | null>(null);
  useEffect(() => {
    const instance = mountDeepAgentComposer(host.current!, initialOptions.current);
    controller.current = instance;
    return () => {
      instance.destroy();
      controller.current = null;
    };
  }, []);
  useEffect(() => {
    controller.current?.update(options ?? {});
  }, [options]);
  return <div ref={host} className={className} data-motion-component="deep-agent-composer" />;
}
