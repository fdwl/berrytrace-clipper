/**
 * 不挂调试器的标签上，三件要在浏览器这一层做的事：
 *   1. {@link raceDocumentReplaced}：页面脚本还没出结果、页面却被换掉了，主动给宿主一个答复；
 *   2. {@link goBackInTab}：后退，不等旧页面加载完；
 *   3. {@link keepTabLoaded}：长期标签不许被浏览器自动丢弃。
 *
 * 为什么要 1（2026-12-23 在 Chromium 109 和 149 上实测）：页面里的脚本在等一个 Promise 时标签导航走了，
 * `chrome.scripting.executeScript` 既不成功也不失败，永远没有答复；标签被关则会报 `Frame with ID 0 was removed`。
 * 宿主没有期限（判失败只认对方反馈），所以这个反馈必须由扩展给。
 *
 * 判据是**文档换了没有**，不是「看到 loading」：同一轮实测里 `history.pushState` 也会让 tabs.onUpdated
 * 依次报 loading、complete，而页面和脚本都还在。所以看到加载事件后取一次 documentId 与开始时比。
 * 失效条件：浏览器在文档被换掉时会让 executeScript 自己报错之后，删 raceDocumentReplaced。
 */

export interface TabTarget {
  tabId: number;
  frameIds?: number[];
}

type UpdatedListener = (tabId: number, info: { status?: string }) => void;

export interface DocumentWatchDeps {
  onUpdated: { addListener(fn: UpdatedListener): void; removeListener(fn: UpdatedListener): void };
  /** 当前文档的标识；取不到（老浏览器没有 documentId）回 undefined；frame 没了会 reject。 */
  documentIdOf(target: TabTarget): Promise<string | undefined>;
}

export const PAGE_REPLACED_ERROR = 'BROWSER_PAGE_REPLACED: 脚本还没出结果，页面就换成了另一个（跳转或刷新），原来那段脚本已经不在了';

/** 跑 work；它还没落定而目标文档已被换掉时，回 onReplaced 的值。没有期限。 */
export function raceDocumentReplaced<T>(
  deps: DocumentWatchDeps,
  target: TabTarget,
  work: () => Promise<T>,
  onReplaced: () => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      deps.onUpdated.removeListener(onUpdated);
      fn();
    };
    // 不等它：页面主线程被占住时这一问同样没有答复，等它就把正事也挡住了。
    const before = deps.documentIdOf(target).catch(() => undefined);
    const onUpdated: UpdatedListener = (tabId, info) => {
      if (tabId !== target.tabId || !info.status || settled) return;
      void before.then(async (was) => {
        if (!was || settled) return;
        // 取不到 = 这个 frame 没了，或新页面不许扩展进（浏览器的出错页）：原来那份文档同样不在了。
        const now = await deps.documentIdOf(target).catch(() => null);
        if (now === undefined || now === was) return;
        finish(() => resolve(onReplaced()));
      });
    };
    deps.onUpdated.addListener(onUpdated);
    work().then((v) => finish(() => resolve(v)), (e) => finish(() => reject(e)));
  });
}

export function chromeDocumentWatchDeps(): DocumentWatchDeps {
  return {
    onUpdated: chrome.tabs.onUpdated as never,
    documentIdOf: async (target) => {
      const [r] = (await chrome.scripting.executeScript({
        target, injectImmediately: true, func: () => 0,
      } as never)) as unknown as Array<{ documentId?: string }>;
      return r?.documentId;
    },
  };
}

export interface GoBackDeps {
  executeScript(opts: { target: TabTarget; world: 'MAIN'; injectImmediately: true; func: () => void }): Promise<unknown>;
}

/**
 * 后退一页。`injectImmediately`：页面正文还没收完时，默认的注入要等到加载完才跑（2026-12-23 实测一直不答），后退不该等。
 *
 * 不用 `chrome.tabs.goBack`：它会跳过没有用户手势的历史条目，而自动化打开的页都没有手势。
 * 同日实测（Chromium 109、149）：a → b 之后调它，报 `Cannot find a next page in history.`；历史更长时会一次退过头。
 * 失效条件：tabs.goBack 不再跳过这些条目之后可以换成它（那样主线程被占住的页也退得动）。
 */
export async function goBackInTab(deps: GoBackDeps, tabId: number): Promise<void> {
  await deps.executeScript({
    target: { tabId }, world: 'MAIN', injectImmediately: true,
    // 放进定时器：注入先答复，后退再把文档换掉，不会丢应答。
    func: () => { setTimeout(() => history.back(), 0); },
  });
}

/** 长期标签不许浏览器在内存紧张时自动丢弃（丢弃后页面状态全没了，再用要重新加载）。 */
export async function keepTabLoaded(
  tabs: { update(tabId: number, props: { autoDiscardable: boolean }): Promise<unknown> },
  tabId: number,
): Promise<void> {
  await tabs.update(tabId, { autoDiscardable: false });
}
