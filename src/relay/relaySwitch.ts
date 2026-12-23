/**
 * 「要不要连客户端」的开关：用户在菜单里点「断开 / 重新连接」。
 * 存在 `chrome.storage.local`，默认开；没有这个键就是开，所以已装用户升级后行为不变。
 * 只有后台能真正断开和重连，页面这边发消息请它做（berrytraceRelay.ts 里应答）。
 */
export const RELAY_ENABLED_KEY = 'btRelayEnabled';
export const SET_RELAY_ENABLED = 'berrytrace-relay-set-enabled';

export async function isRelayEnabled(): Promise<boolean> {
  const raw = await chrome.storage.local.get(RELAY_ENABLED_KEY);
  return raw[RELAY_ENABLED_KEY] !== false;
}

export function requestRelayEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: SET_RELAY_ENABLED, enabled }, (r: { ok: boolean; error?: string } | undefined) => {
      const err = chrome.runtime.lastError?.message;
      resolve(r ?? { ok: false, error: err ?? '后台没回话' });
    });
  });
}

export function onRelayEnabledChange(listener: (enabled: boolean) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[RELAY_ENABLED_KEY]) listener(changes[RELAY_ENABLED_KEY].newValue !== false);
  });
}
