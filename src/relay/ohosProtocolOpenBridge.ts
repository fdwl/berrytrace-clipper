/**
 * 鸿蒙：扩展发起的 `berrytrace://` 跳转会被华为浏览器丢掉，改经中继交给客户端。
 *
 * 2026-12-30 鸿蒙电脑模拟器实测：点「Add to Berrytrace」后浏览器日志
 * `checkOpenAppFilter: params invalid`，客户端收不到链接。
 * 只在 UA 带 OpenHarmony 时接手；上游 background.ts 的 `tabs.update` 照跑（在鸿蒙上无效果），那个文件不改。
 * 失效条件：华为浏览器放行扩展发起的协议跳转之后（那时两条路都通，会存出两份，删本文件）。
 */
import type { HostChannel } from './recordSwBridge';

export const PROTOCOL_RPC_OPEN = 'berrytrace.protocol.open';

// sendToHost 的第三个参数必须是数；取 setTimeout 上限 = 不设超时（同 pageToolSwBridge）
const NO_DEADLINE = 2_147_483_647;
let channel: HostChannel | null = null;

export function rebindOhosProtocolChannel(ch: HostChannel): void {
  channel = ch;
}

export function hostOpenUrl(msg: unknown, userAgent: string): string | null {
  const m = msg as { action?: unknown; url?: unknown } | null | undefined;
  if (!/OpenHarmony/i.test(userAgent) || m?.action !== 'openObsidianUrl') return null;
  return typeof m.url === 'string' && m.url.startsWith('berrytrace://') ? m.url : null;
}

/** 在 service worker 顶层同步调。 */
export function installOhosProtocolOpenBridge(ch: HostChannel): void {
  channel = ch;
  chrome.runtime.onMessage.addListener((msg: unknown) => {
    const url = hostOpenUrl(msg, navigator.userAgent);
    if (url) {
      channel?.sendToHost(PROTOCOL_RPC_OPEN, [url], NO_DEADLINE)
        .catch((e: Error) => console.warn('[ohosProtocolOpen] 客户端没收下链接', String(e?.message ?? e)));
    }
    return undefined;
  });
}
