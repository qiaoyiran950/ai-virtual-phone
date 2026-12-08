// lib/splash-settings.ts
// 开屏（启动画面）设置：记录当前使用哪一套开屏动画。
//
// 1) 和 lib/mascot-settings.ts 同一套 KV 模式（IndexedDB + 内存缓存 + 订阅），
//    这样「数据管理」的备份/导出里会自动带上它。
// 2) 但开屏是全局第一屏：MainApp 渲染它时 hydrateKvDb() 往往还没完成，此时
//    kvGet() 只能拿到空值。为了不出现「先播默认动画、水合完再闪切」，
//    额外维护一个纯 localStorage 的同步提示键：它不注册进 KV 迁移，
//    因此永远不会被水合流程清掉，首帧一定能同步读到。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";

export const SPLASH_SETTINGS_KEY = "ai_phone_splash_settings_v1";
const SPLASH_FIRST_PAINT_KEY = "ai_phone_splash_active_hint_v1";

export const SPLASH_SETTINGS_UPDATED_EVENT = "splash-settings-updated";

/**
 * 已注册的开屏动画 id。新增一套动画时，这里和
 * components/splash/index.tsx 的 SPLASH_ANIMATIONS 各补一项。
 * "classic" 必须永远保留：它是所有异常路径的兜底。
 *
 * classic = 气泡气球（原始动画）
 * fog     = 雾玻璃 · 雨碎字（粉百合壁纸 + 雨打散字 + 双击雾散进入）
 */
export const SPLASH_IDS = ["classic", "fog"] as const;
export type SplashId = (typeof SPLASH_IDS)[number];

export const DEFAULT_SPLASH_ID: SplashId = "classic";

export type SplashSettings = {
  /** 当前生效的开屏动画。单选，结构上就不可能同时播两个。 */
  activeId: SplashId;
};

export const DEFAULT_SPLASH_SETTINGS: SplashSettings = {
  activeId: DEFAULT_SPLASH_ID,
};

export function isSplashId(value: unknown): value is SplashId {
  return typeof value === "string" && (SPLASH_IDS as readonly string[]).includes(value);
}

function normalizeSplashSettings(raw: unknown): SplashSettings {
  const src = raw && typeof raw === "object" ? (raw as Partial<SplashSettings>) : {};
  // 旧值/被删掉的动画 id 一律回退到默认，绝不把未知 id 传进渲染层
  return { activeId: isSplashId(src.activeId) ? src.activeId : DEFAULT_SPLASH_ID };
}

// ── 首屏同步提示键（不进 IndexedDB，只给首帧读） ──

export function readSplashFirstPaintId(): SplashId {
  if (typeof window === "undefined") return DEFAULT_SPLASH_ID;
  try {
    const raw = window.localStorage.getItem(SPLASH_FIRST_PAINT_KEY);
    return isSplashId(raw) ? raw : DEFAULT_SPLASH_ID;
  } catch {
    return DEFAULT_SPLASH_ID;
  }
}

function writeSplashFirstPaintId(id: SplashId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SPLASH_FIRST_PAINT_KEY, id);
  } catch {
    // 无痕模式 / 配额满：首屏退回默认动画，不影响其它功能
  }
}

/**
 * 补写首屏提示键。给 MainApp 用：如果提示键缺失（localStorage 被清、被拦、
 * 或用户是在另一个存储分区里选的），KV 水合完后用真实设置补写一次，
 * 下次刷新就能直接命中，不用再走"先经典再切"。
 */
export function persistSplashFirstPaintId(id: SplashId): void {
  writeSplashFirstPaintId(id);
}

// ── 缓存与订阅（与 mascot-settings 同一套写法） ──

let cachedRaw: string | null | undefined;
let cachedSettings: SplashSettings = DEFAULT_SPLASH_SETTINGS;
const listeners = new Set<() => void>();

export function loadSplashSettings(): SplashSettings {
  if (typeof window === "undefined") return DEFAULT_SPLASH_SETTINGS;
  const raw = kvGet(SPLASH_SETTINGS_KEY);
  if (raw === cachedRaw) return cachedSettings;
  cachedRaw = raw;
  if (!raw) {
    cachedSettings = DEFAULT_SPLASH_SETTINGS;
    return cachedSettings;
  }
  try {
    cachedSettings = normalizeSplashSettings(JSON.parse(raw));
  } catch {
    cachedSettings = DEFAULT_SPLASH_SETTINGS;
  }
  return cachedSettings;
}

export function getSplashSettingsSnapshot(): SplashSettings {
  return loadSplashSettings();
}

export function subscribeSplashSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function saveSplashSettings(settings: SplashSettings): SplashSettings {
  const normalized = normalizeSplashSettings(settings);
  const raw = JSON.stringify(normalized);
  cachedRaw = raw;
  cachedSettings = normalized;
  if (typeof window !== "undefined") {
    kvSet(SPLASH_SETTINGS_KEY, raw);
    // 首屏提示键必须在保存时就写好，否则下次刷新会先播默认动画
    writeSplashFirstPaintId(normalized.activeId);
    window.dispatchEvent(new CustomEvent(SPLASH_SETTINGS_UPDATED_EVENT, { detail: normalized }));
  }
  for (const listener of listeners) listener();
  return normalized;
}

export function updateSplashSettings(updates: Partial<SplashSettings>): SplashSettings {
  return saveSplashSettings({ ...loadSplashSettings(), ...updates });
}

registerKvMigration(SPLASH_SETTINGS_KEY);
