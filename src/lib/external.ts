/**
 * 外部链接与文件定位。
 *
 * 桌面端走 Tauri 的 opener 插件，交给系统用默认浏览器（或默认应用）打开；
 * 在浏览器里跑（vite dev / PWA）时没有 Tauri，新标签页打开。
 */
import { isTauri } from "./util";

/** 允许交给系统打开的协议：只放行浏览器能直接访问的几种 */
const EXTERNAL_SCHEME = /^(https?:|mailto:|tel:)/i;

export function isExternalUrl(url: string): boolean {
  return EXTERNAL_SCHEME.test(url.trim());
}

/**
 * 把笔记里写下的链接地址补成系统能打开的地址：
 * `www.` 开头补 `https://`，裸邮箱补 `mailto:`；其它原样放行，不认识的协议返回 null。
 */
export function toExternalUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^www\./i.test(value)) return `https://${value}`;
  if (/^[^\s@:]+@[^\s@]+\.[a-z]{2,}$/i.test(value)) return `mailto:${value}`;
  return isExternalUrl(value) ? value : null;
}

/** 同一个地址在这段时间内重复点击只打开一次，避免手抖双击开两个标签页 */
const DUPLICATE_WINDOW_MS = 600;
let lastOpened = { url: "", at: 0 };

export async function openExternal(url: string) {
  const target = url.trim();
  if (!isExternalUrl(target)) return;
  const now = Date.now();
  if (target === lastOpened.url && now - lastOpened.at < DUPLICATE_WINDOW_MS) return;
  lastOpened = { url: target, at: now };

  if (isTauri) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(target);
      return;
    } catch (error) {
      // 权限被拒或插件不可用：记一笔，再退回浏览器兜底
      console.warn("Tauri 打不开外部链接", target, error);
    }
  }
  // 浏览器 / PWA：同步调用，保住用户手势，避免被弹窗拦截
  window.open(target, "_blank", "noopener,noreferrer");
}

export async function revealInFolder(path: string) {
  try {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
  } catch (error) {
    console.error("Failed to reveal folder", error);
  }
}
