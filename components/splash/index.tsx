"use client";

// 开屏动画注册表 + 渲染舞台 + 错误兜底。
//
// 这个文件是「加一套新开屏」唯一的接线处：
//   1. 在 SPLASH_IDS（lib/splash-settings.ts）里加 id
//   2. 在 SPLASH_ANIMATIONS 里加一项定义
// 之后设置页会自动出现新卡片，MainApp 不需要再改。
//
// 为什么必须有 SplashBoundary：开屏是全局第一屏，子组件在 render 期抛错会
// 让 React 卸载整棵树 —— 白屏，而且设置页在手机里，用户连改回来的机会都没有。
// 这里兜住后最坏情况只是「换回经典动画」，绝不影响进入手机。

import { Component, type ErrorInfo, type ReactNode } from "react";

import { SplashAnimation } from "../splash-animation";
import { DEFAULT_SPLASH_ID, isSplashId, type SplashId } from "@/lib/splash-settings";

export type SplashAnimationDefinition = {
  id: SplashId;
  /** 选择器卡片上的名字 */
  name: string;
  /** 选择器卡片上的一行说明 */
  desc: string;
  /** 选择器卡片里的静态牌面；不提供则用默认的渐变块 */
  Thumb?: () => ReactNode;
  /** 真正铺满手机屏幕的动画组件，必须自适应父容器尺寸 */
  Component: () => ReactNode;
};

/**
 * 开屏动画注册表。数组第一项必须是 classic —— 它是兜底项。
 */
export const SPLASH_ANIMATIONS: SplashAnimationDefinition[] = [
  {
    id: "classic",
    name: "气泡气球",
    desc: "对话气泡浮起、化作气球",
    Component: SplashAnimation,
  },
];

/** 把任意输入（含旧值、被删掉的 id、null）收敛成一个一定能渲染的 id */
export function resolveSplashId(id: string | null | undefined): SplashId {
  if (isSplashId(id) && SPLASH_ANIMATIONS.some((item) => item.id === id)) {
    return id;
  }
  return DEFAULT_SPLASH_ID;
}

export function getSplashAnimation(id: string | null | undefined): SplashAnimationDefinition {
  const resolved = resolveSplashId(id);
  return (
    SPLASH_ANIMATIONS.find((item) => item.id === resolved) ??
    SPLASH_ANIMATIONS[0]
  );
}

type SplashBoundaryProps = { children: ReactNode; fallback: ReactNode };
type SplashBoundaryState = { failed: boolean };

class SplashBoundary extends Component<SplashBoundaryProps, SplashBoundaryState> {
  state: SplashBoundaryState = { failed: false };

  static getDerivedStateFromError(): SplashBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn("[splash] 开屏动画渲染失败，已回退到经典开屏:", error?.message, info?.componentStack);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 兜底用的经典开屏。再包一层边界：万一兜底也崩，只丢画面，不白屏。 */
function ClassicFallback() {
  return (
    <SplashBoundary fallback={null}>
      <SplashAnimation />
    </SplashBoundary>
  );
}

/**
 * 开屏动画舞台：铺满父容器（父容器需要 position: relative）。
 * id 非法 / 动画崩溃时都会退到经典开屏，不会白屏。
 */
export function SplashStage({ id }: { id?: string | null }) {
  const definition = getSplashAnimation(id);
  const Animation = definition.Component;
  return (
    <SplashBoundary key={definition.id} fallback={<ClassicFallback />}>
      <Animation />
    </SplashBoundary>
  );
}
