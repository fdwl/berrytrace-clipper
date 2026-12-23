/**
 * 点工具栏图标弹出的菜单页（menu.html）。三项：标记页面元素、Agent 对话框、提取网页内容。
 * 「提取网页内容」就是原来的剪藏弹窗（popup.html），在同一个弹窗里切过去，不动剪藏本身。
 * 只在 Chrome 构建里作为默认弹窗（manifest.chrome.json）；Firefox / Safari 仍直接是剪藏弹窗。
 */
import { openAgentPanel } from './agentPanelOpen';
import { isRelayEnabled, requestRelayEnabled } from './relaySwitch';
import { statusView, updateView, STATUS_POLL_MS, type UpdateStatus } from './menuStatus';

const note = document.getElementById('note');
const show = (text: string): void => {
  if (!note) return;
  note.textContent = text;
  note.style.display = 'block';
};

// 版本号与客户端连接状态（连接状态问后台，后台 ping 客户端）
const ver = document.getElementById('ver');
if (ver) ver.textContent = `v${chrome.runtime.getManifest().version}`;
const statusEl = document.getElementById('status');
const statusText = document.getElementById('status-text');
const statusHint = document.getElementById('status-hint');
const statusToggle = document.getElementById('status-toggle');
let relayEnabled = true;
function renderStatus(connected: boolean | undefined): void {
  const v = statusView(connected, relayEnabled);
  statusEl?.classList.toggle('on', v.on);
  if (statusText) statusText.textContent = v.text;
  if (statusHint) statusHint.textContent = v.hint;
  if (statusToggle) statusToggle.textContent = v.action === 'reconnect' ? '重新连接' : '断开';
}
renderStatus(undefined);
// 菜单开着期间每秒问一次：后台刚被唤醒时连接常常还在握手，第一次答「没连上」不代表真没连上。
const updEl = document.getElementById('upd');
const updText = document.getElementById('upd-text');
const updNow = document.getElementById('upd-now');
function renderUpdate(connected: boolean | undefined, status: UpdateStatus | undefined): void {
  const v = updateView(connected, status, relayEnabled);
  if (updEl) { updEl.classList.toggle('on', v.ok); updEl.style.display = v.text ? '' : 'none'; }
  if (updText) updText.textContent = v.text;
  if (updNow) updNow.style.display = v.canUpdate ? '' : 'none';
}
renderUpdate(undefined, undefined);
function pollUpdate(connected: boolean): void {
  if (!connected) { renderUpdate(false, undefined); return; }
  chrome.runtime.sendMessage({ type: 'berrytrace-extension-update-status' }, (r: { ok?: boolean; status?: UpdateStatus } | undefined) => {
    void chrome.runtime.lastError;
    renderUpdate(true, r?.ok ? r.status : undefined);
  });
}
updNow?.addEventListener('click', (e) => {
  e.preventDefault();
  if (updText) updText.textContent = '正在更新…';
  chrome.runtime.sendMessage({ type: 'berrytrace-extension-update-now' }, (r: { ok?: boolean; status?: UpdateStatus } | undefined) => {
    void chrome.runtime.lastError;
    renderUpdate(true, r?.ok ? r.status : undefined);
  });
});
let lastConnected: boolean | undefined;
async function pollStatus(): Promise<void> {
  relayEnabled = await isRelayEnabled();
  if (!relayEnabled) { lastConnected = undefined; renderStatus(false); renderUpdate(false, undefined); return; }
  chrome.runtime.sendMessage({ type: 'berrytrace-client-status' }, (r: { connected?: boolean } | undefined) => {
    void chrome.runtime.lastError;
    if (!relayEnabled) return; // 问的当口用户点了断开，这个答复已经过时
    const c = !!r?.connected;
    renderStatus(c);
    // 更新状态要问线上，不每秒问：连接状态变化时问一次（菜单刚开、握手完成、掉线）
    if (c !== lastConnected) { lastConnected = c; pollUpdate(c); }
  });
}
void pollStatus();
setInterval(() => { void pollStatus(); }, STATUS_POLL_MS);
// 断开 / 重新连接：开关存在本机，断开后一直断着，直到用户点「重新连接」
statusToggle?.addEventListener('click', async (e) => {
  e.preventDefault();
  const r = await requestRelayEnabled(!relayEnabled);
  if (!r.ok) { show(`操作没成功：${r.error}`); return; }
  relayEnabled = !relayEnabled;
  lastConnected = undefined;
  renderStatus(undefined);
  void pollStatus();
});

document.getElementById('m-annotate')?.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'berrytrace-annotate-toggle-active' }, () => {
    void chrome.runtime.lastError;
    window.close();
  });
});

// 「Agent 对话框」= 浏览器右侧栏里的 mini Agent。侧栏页自己去连客户端（没开就静默唤醒），这里只负责打开侧栏。
// sidePanel.open 必须在用户点击的当下调用，所以放在这里而不是后台。没有右侧栏的浏览器开小窗口。
document.getElementById('m-agent')?.addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id == null) { show('找不到当前标签页'); return; }
    await openAgentPanel(chrome as never, tab.id);
    window.close();
  } catch (e) {
    show(`打开对话框失败：${String((e as Error)?.message ?? e)}`);
  }
});

document.getElementById('m-clip')?.addEventListener('click', () => {
  window.location.href = 'popup.html';
});

export {};
