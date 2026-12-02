"use client";

// components/splash/fog-glass.tsx
// 「雾玻璃 · 雨碎字」开屏的 React 壳：只负责挂载/销毁引擎，逻辑全在 lib/splash-fog-engine.ts。
//
// 为什么这么薄：
//   · 开屏是全局第一屏，这一层越简单越不容易崩；引擎出错会自己兜底（catch → 粉色底继续播），
//     再往上还有 SplashBoundary 兜回经典动画。
//   · onEnter 用 ref 存，避免父组件每次 render 换个函数引用就把引擎重建一遍（会闪）。

import { useEffect, useRef } from "react";

import {
  createFogSplash,
  type FogSplashHandle,
  type FogSplashOptions,
} from "@/lib/splash-fog-engine";

/** 开屏壁纸：用户给的粉百合湿玻璃图（public/splash/lily.jpg） */
export const FOG_SPLASH_WALLPAPER = "/splash/lily.jpg";

type FogGlassSplashProps = {
  /** 双击任意处（或引擎判定雾散完成）时回调 —— 真正进入手机 */
  onEnter?: () => void;
};

export function FogGlassSplash({ onEnter }: FogGlassSplashProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const enterRef = useRef(onEnter);
  enterRef.current = onEnter;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let handle: FogSplashHandle | null = null;
    try {
      const options: FogSplashOptions = {
        bgUrl: FOG_SPLASH_WALLPAPER,
        onEnter: () => {
          try {
            enterRef.current?.();
          } catch {
            /* 上层回调出问题不能卡住开屏 */
          }
        },
      };
      handle = createFogSplash(host, options);
    } catch (error) {
      // 引擎初始化失败：留个不刺眼的粉底，别白屏。上层仍可点右下角箭头进入。
      console.warn("[splash] 雾玻璃开屏初始化失败:", error);
      host.style.background = "linear-gradient(160deg,#f7e2e7,#e7ccd6 60%,#d8b7c4)";
    }

    return () => {
      try {
        handle?.destroy();
      } catch {
        /* 卸载时的异常同样不能外抛 */
      }
    };
  }, []);

  return <div ref={hostRef} className="splash-fog-root" />;
}
