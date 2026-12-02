"use client";

// 外观 → Advanced → 开屏动画：选择器页面。
//
// 交互约定：
//   · 点卡片即保存（不做保存按钮），并提示「下次刷新生效」
//   · 「立即预览」把动画按真实尺寸重播一遍，改完马上能看效果
//   · 同一时间只有一个 activeId，单选由数据结构保证

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Play, RotateCcw, X } from "lucide-react";

import { SPLASH_ANIMATIONS, SplashStage } from "./index";
import {
  loadSplashSettings,
  subscribeSplashSettings,
  updateSplashSettings,
  type SplashId,
} from "@/lib/splash-settings";

export function SplashPickerPage({ onNotice }: { onNotice: (text: string) => void }) {
  const [activeId, setActiveId] = useState<SplashId>(() => loadSplashSettings().activeId);
  const [previewId, setPreviewId] = useState<SplashId | null>(null);
  const [previewRun, setPreviewRun] = useState(0);
  const [mounted, setMounted] = useState(false);

  // createPortal 只能在客户端渲染
  useEffect(() => {
    setMounted(true);
  }, []);

  // 别处改了设置时同步（例如以后从「数据管理」恢复备份）
  useEffect(() => subscribeSplashSettings(() => setActiveId(loadSplashSettings().activeId)), []);

  const handlePick = useCallback(
    (id: SplashId) => {
      const next = updateSplashSettings({ activeId: id });
      setActiveId(next.activeId);
      onNotice("已保存，下次打开小手机时生效");
    },
    [onNotice],
  );

  const openPreview = useCallback((id: SplashId) => {
    setPreviewId(id);
    setPreviewRun((run) => run + 1);
  }, []);

  const closePreview = useCallback(() => {
    setPreviewId(null);
  }, []);

  useEffect(() => {
    if (!previewId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreview();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewId, closePreview]);

  const activeItem = useMemo(
    () => SPLASH_ANIMATIONS.find((item) => item.id === activeId) ?? SPLASH_ANIMATIONS[0],
    [activeId],
  );

  return (
    <div className="theme-section-page">
      <p className="ts-13 text-[var(--c-text)] mb-3 leading-relaxed">
        {"每次打开小手机时播放的开屏画面，同一时间只会有一套生效。点选即保存，"}
        <b>{"下次刷新生效"}</b>
        {"；想现在就看效果，点下方「立即预览」。"}
      </p>

      <div className="splash-picker-grid">
        {SPLASH_ANIMATIONS.map((item) => {
          const selected = item.id === activeId;
          const Thumb = item.Thumb;
          return (
            <button
              key={item.id}
              type="button"
              className={`splash-option${selected ? " is-active" : ""}`}
              aria-pressed={selected}
              onClick={() => handlePick(item.id)}
            >
              <span className="splash-option-thumb">
                <span className="splash-option-thumb-fill" aria-hidden="true">
                  {Thumb ? <Thumb /> : <span className="splash-option-thumb-mock" />}
                </span>
                {selected && (
                  <span className="splash-option-check" aria-hidden="true">
                    <Check size={12} strokeWidth={3} />
                  </span>
                )}
              </span>
              <span className="splash-option-name">{item.name}</span>
              <span className="splash-option-desc">{item.desc}</span>
            </button>
          );
        })}
      </div>

      <p className="splash-picker-current ts-12">{"当前使用："}{activeItem.name}</p>

      <div className="splash-picker-actions">
        <button
          type="button"
          className="ui-btn ui-btn-soft-action flex-1"
          onClick={() => openPreview(activeId)}
        >
          <Play size={14} strokeWidth={2} />
          {"立即预览"}
        </button>
      </div>

      {mounted && previewId && createPortal(
        <div
          className="splash-preview-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="开屏动画预览"
          onClick={closePreview}
        >
          <div className="splash-preview-frame" onClick={(event) => event.stopPropagation()}>
            <div className="splash-preview-screen">
              <SplashStage
                key={`${previewId}-${previewRun}`}
                id={previewId}
                // 预览里双击雾散就是「演完了」，直接关掉浮层
                onEnter={closePreview}
              />
            </div>
            <div className="splash-preview-bar">
              <button
                type="button"
                className="splash-preview-btn"
                onClick={() => setPreviewRun((run) => run + 1)}
              >
                <RotateCcw size={14} strokeWidth={2} />
                {"重播"}
              </button>
              <button type="button" className="splash-preview-btn" onClick={closePreview}>
                <X size={14} strokeWidth={2} />
                {"关闭"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
