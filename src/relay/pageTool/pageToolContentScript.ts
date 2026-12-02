/**
 * 网页调插件工具 · 页面里的隔离世界那一半（按需注入，不进 manifest 的 content_scripts）
 *
 * 宿主 `browser_current_tab action=bridge` 时由 service worker 注入（`berrytrace.pageToolInject`）。
 * 主世界的 `window.berrytracePageTool` 只会 postMessage；这里接走 `kind:'call'`，转给 service worker，
 * 把结果按同一个 id 用 `kind:'result'` 发回页面。
 *
 * 本页里的 iframe 每次加载完（换页、刷新、新插进来）报一声给 service worker；它只在标签被宿主盯着（persist）时转给宿主，
 * 宿主再往来源对得上的 iframe 重装帮手。跨域 iframe 的 load 事件父页面也收得到，不需要 webNavigation 权限。
 *
 * 这里不判授权：tabId / origin 由 service worker 从 sender 里取，宿主核授权（宿主仓 electron/services/page-tool-bridge.ts）。
 * 失效条件：宿主不再有 `berrytrace.pageTool.call`（宿主仓 `git grep -n "berrytrace.pageTool" -- electron` 零命中）后删。
 */
import { PAGE_TOOL_FRAME_LOADED, PAGE_TOOL_MSG_SOURCE, PAGE_TOOL_SW_MESSAGE } from './pageToolCore';

const FLAG = '__berrytracePageToolInstalled';
const w = window as unknown as Record<string, unknown>;

interface Reply { ok: boolean; value?: unknown; error?: string }

if (!w[FLAG]) {
  w[FLAG] = true;
  window.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { source?: string; kind?: string; id?: string; tool?: string; args?: unknown } | null;
    if (e.source !== window || !d || d.source !== PAGE_TOOL_MSG_SOURCE || d.kind !== 'call' || typeof d.id !== 'string') return;
    const id = d.id;
    const reply = (r: Reply) => window.postMessage({ source: PAGE_TOOL_MSG_SOURCE, kind: 'result', id, ...r }, '*');
    (chrome.runtime.sendMessage({ type: PAGE_TOOL_SW_MESSAGE, tool: d.tool, args: d.args }) as Promise<Reply | undefined>)
      .then((r) => reply(r ?? { ok: false, error: '扩展没有回应' }))
      .catch((err: Error) => reply({ ok: false, error: String(err?.message ?? err) }));
  });
}

if (!w[FLAG + 'Frames']) {
  w[FLAG + 'Frames'] = true;
  const seen = new WeakSet<Element>();
  const onLoad = () => { chrome.runtime.sendMessage({ type: PAGE_TOOL_FRAME_LOADED }).catch(() => undefined); };
  const watch = (root: ParentNode) => {
    root.querySelectorAll('iframe, frame').forEach((f) => {
      if (seen.has(f)) return;
      seen.add(f);
      f.addEventListener('load', onLoad);
    });
  };
  watch(document);
  new MutationObserver(() => watch(document)).observe(document.documentElement, { childList: true, subtree: true });
}
