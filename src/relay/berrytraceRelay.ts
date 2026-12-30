/**
 * @module BerrytraceRelay
 * ─────────────────────────────────────────────────────────────────────────────
 * 莓莓印记 · 自动化中继（S10）。把**本机 App** 和浏览器里某个标签页的 CDP 接通。
 *
 * ── 这一层刻意很薄，因为干活的两块都不是我们写的 ────────────────────────────
 *   · 扩展侧的转发引擎 `RelayConnection`：Apache-2.0，原样取自
 *     `microsoft/playwright` 的 `packages/extension/src/relayConnection.ts`。
 *     它把 `chrome.debugger.*` / `chrome.tabs.*` 暴露成一条 RPC 通道，**不含任何业务逻辑**。
 *   · 宿主侧是 `berrytrace_app` 的 `electron/services/browser-extension-relay.ts`，
 *     **那是我们自己写的最小版**，不是 Playwright 的 `cdpRelay`：本仓动作层只要五个方法，
 *     用裸 CDP 一一对应就够了，不需要把扩展伪装成一个完整 browser。
 *   ⇒ 我们只需要「把连接建起来、决定 attach 哪个标签」。
 *      **别往 `relayConnection.ts` 里塞逻辑**（那份要跟上游走），
 *      要加就加在本文件或宿主侧。
 *
 * ── 为什么不照抄官方那套「点扩展图标 → 选标签 → 连」的流程 ──────────────────
 * 官方的场景是**人坐在电脑前**，让 AI 接管眼前这个标签页。
 * 我们的场景是 **App 在后台跑任务，用户不该被打断**（李博 0826 的第一条约束就是「不干扰」，
 * 见 `台账/条目/0826-S10承载体三条路实测.md` 第四节）。
 * ⇒ 连接由 **App 侧发起**；标签一律 `active: false` 在后台开，不抢用户当前视图。
 *
 * ── 三条踩过的判据，改之前先看 ───────────────────────────────────────────────
 * 1. 🔴 **`debugger` 只能是必需权限，不能是 optional**〔0828 实测订正〕。
 *    本文件上一版写的是「optional + 每次建会话前 `permissions.request`」，
 *    **那条路从写下来那天起就不通**：Chrome 把 `debugger` 列在「不可选」名单里，
 *    `request()` 当场拒 `Only permissions specified in the manifest may be requested.`；
 *    而 `getManifest().optional_permissions` 里**还照样看得见它** ——
 *    配置看着生效、运行时静默失效，不实测发现不了。
 *    （同一份 optional 里的 `tabs` 就能正常弹确认框，所以不是写法问题。）
 *    ⇒ manifest 里它已挪进常驻 `permissions`。本层只 `contains` 确认，不 `request`。
 *    代价：将来上商店时安装页会多一条权限说明。解压安装那条路不弹任何框。
 * 2. **Firefox / Safari 上这一层整个不启用**：Safari 没有 `chrome.debugger` API
 *    （台账同条第九节），Firefox 的 debugger API 形状也不同。
 *    运行时按 `chrome.debugger` 在不在来判，不靠构建期开关 —— 三套构建共用一份源码。
 * 3. **token 不是防君子的**：网页 JS 也能连 `ws://127.0.0.1`，WebSocket 不受同源策略拦。
 *    所以宿主侧必须同时校验 token 和 Origin，扩展侧则永远不把 token 写进页面可读的地方。
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { probeTabsAttached } from './probeTabs';
import { RelayConnection, debugLog } from './relayConnection';
import {
  RECORDING_RPC,
  installRecordingSwBridge,
  rebindRecordingChannel,
  onHostRecordingState,
  onRelayConnectedForRecording,
  wakeRecording,
  type RecordingStateView,
} from './recordSwBridge';
import { installAnnotateSwBridge, rebindAnnotateChannel } from './annotate/annotateSwBridge';
import { injectPageToolScript, installPageToolSwBridge, rebindPageToolChannel } from './pageTool/pageToolSwBridge';
import { installOhosProtocolOpenBridge, rebindOhosProtocolChannel } from './ohosProtocolOpenBridge';
import { wakeVerdict } from './manualWake';
import { listPageFrames, scriptTarget } from './injectFrames';
import { chromePageEvalDeps, runPageEval, userScriptsAvailable } from './pageEval';
import { chromeDocumentWatchDeps, goBackInTab, keepTabLoaded, PAGE_REPLACED_ERROR, raceDocumentReplaced } from './tabDocument';
import { KeepAlivePage, type OffscreenApi } from './swKeepAlive';
import { captureTabView, dispatchPageInput, shrinkJpeg, type CaptureTabOptions, type PageInputEvent } from './takeoverView';
import { findActiveTab } from './activeTab';
import { browserIdFromUserAgent } from './browserId';

/** 宿主 App 监听的默认端口。可被设置覆盖 —— 端口撞车是常态，不是异常。 */
const DEFAULT_RELAY_PORT = 47823;

/**
 * 断线后的重连节奏。指数退避：App 没开着的时候不该每秒敲一次。
 *
 * 🔴 封顶 0907 从 30s 降到 8s。原来那个 30s 是照着
 * `chrome.alarms` 的最小周期取的 —— 当时闹钟是**唯一**能把死掉的 worker
 * 拉起来的东西，所以退避再短也没意义。现在用户活动本身就是触发器
 * （见 {@link installUserActivityWake}），长退避剩下的唯一作用是省电，
 * 而 8 秒对省电已经足够：一个用户不在的浏览器每 8 秒发一次本机 TCP 连接，
 * 代价可以忽略；而 30 秒是**用户看得见的等待**。
 *
 * 失效条件：哪天 MV3 给了扩展常驻后台的能力，这一整套退避＋闹钟＋活动唤醒
 * 可以整个删掉，改回一条长连接。
 */
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 8000;

/**
 * 两次「用户活动触发的重连」之间至少隔多久。
 *
 * 用户切标签、切窗口、开页面，这几个事件在他正常使用时是**连着来的**
 * （开一个新窗口能一次性打出好几条）。不节流的话，一次正常的多开
 * 就会变成十几次并发连接尝试，宿主那边"后来的顶掉先来的"，
 * 表现反而是连不上。
 */
const NUDGE_THROTTLE_MS = 800;

/** 上一次被用户活动叫醒是什么时候。模块级 —— worker 重启时归零，正好。 */
let lastNudgeAt = 0;

/**
 * 🔴 **MV3 的两条硬约束，这一层的形状全是被它们逼出来的**（0828 本机实测，都踩过）：
 *
 * 1. **service worker 空闲 30 秒就被回收**，连接跟着断。
 *    Chrome 116 起 WebSocket 收发消息会重置这个计时器 ⇒ 只要我们自己按时说话，
 *    连着的时候就不会被回收（116 以前不算数，另靠 swKeepAlive.ts）。间隔取 20s，留 10s 余量（网络抖一下不至于正好踩线）。
 * 2. 🔴 **被回收之后，没有任何东西会主动把它叫醒去重连。**
 *    `setTimeout` 排的重连随 worker 一起消失 —— 这就是 0828 那次
 *    「配对页说连上了，宿主等了 180 秒一个连接都没有」的真正原因：
 *    连接确实建过，SW 一死就没了，而重连定时器也死在里面。
 *    ⇒ **必须用 `chrome.alarms`**：它是少数几个能把已回收的 worker 重新拉起来的事件源。
 *    最小周期 30 秒（Chrome 120 起；再早是 1 分钟）。
 *
 * ⚠️ 别拿 `setInterval` 替代闹钟，也别拿闹钟替代心跳 —— 它们解决的是**两件事**：
 *    心跳让活着的别死，闹钟让死了的复活。少任何一条，通道都会在几分钟内静默失效。
 */
const HEARTBEAT_MS = 20000;
const ALARM_NAME = 'berrytrace-relay-keepalive';
const ALARM_PERIOD_MINUTES = 0.5;

type RelaySettings = {
  /** 没配对过就是 null —— 此时**不连**，避免空连接把宿主日志刷满。 */
  token: string | null;
  port: number;
  /** 用户可以在设置里整个关掉自动化，剪藏功能不受影响。 */
  enabled: boolean;
};

/** App 在 relay 通道上发的控制指令（在 Playwright 那套 CDP 协议之外，先握手用）。 */
type ControlMessage =
  | { type: 'session.start'; url?: string; windowId?: number }
  | { type: 'session.stop' }
  | { type: 'ping' };

/** 宿主发来的、我们自己命名空间下的 RPC（`berrytrace.*`）。见 {@link BerrytraceRelay._onHostRpc}。 */
type HostRpc = { id: number; method: string; params?: unknown[] };

/**
 * 本次 service worker 实例是什么时候起来的。
 *
 * 🔴 这是**分辨「连接一直在」和「断了又重连」的唯一办法**：两种情况 ping 都会 pong，
 * 但后者中间有一段时间宿主发什么都石沉大海。service worker 每次被回收再唤醒，
 * 整个模块重新执行一遍 ⇒ 这个值会变。
 */
const SW_STARTED_AT = Date.now();

/**
 * 自上次被问起以来，**哪些标签被切到了前台**。
 *
 * 🔴 监听器必须在**顶层同步注册**：MV3 的 worker 被唤醒时重新执行整个模块，
 * 事件在那一轮就派发 —— 注册进任何 `await` 后面都可能错过它，而且零报错。
 * （同 `installKeepaliveAlarm` 那条注释。）
 *
 * ⚠️ worker 被回收再唤醒会清空这个集合。那是可以接受的：它服务的是
 * 「这一步失败了，是不是有人点进来过」这种**分钟级**的问答，而只要
 * 有连接在，心跳就压着 worker 不让它被回收。
 */
const activatedSince = new Set<number>();
if (typeof chrome !== 'undefined' && chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener((info) => {
    try { activatedSince.add(info.tabId); } catch { /* 记不下就算了，不许因此炸掉 */ }
  });
}

/**
 * **宿主在磁盘上认这个串。** 别改它的形状 —— 改了主仓那边的校验会当场把包判成"没有中继"。
 *
 * ── 它买的是什么 ─────────────────────────────────────────────────────────────
 * 〔0828 实测〕线上那个下载包是 0826 构建的，**整条档 C 的中继都不在里面**
 * （没有 alarms 保活、握手不带 browser=、没有那几条 RPC）。而客户端的
 * 「安装插件」把它就地覆盖到用户的插件目录里，装完一切显示正常：
 * 目录在、`installed:true`、版本号还是 1.7.2 —— 于是"装了一个必然连不上的包"
 * 这件事**在任何地方都没有痕迹**，用户看到的只是「连接失败」。
 *
 * ⇒ 主仓 `electron/native/desktop/extension-installer.ts` 的 `inspectRelayCapability()`
 *   装完之后直接读 service worker 文件找这个串。找不到 = 这个包不带中继，
 *   当场说清楚，而不是让用户去「扩展页关掉再打开」（对这个故障完全无效）。
 *
 * 🔴 **必须是一个完整的字面量，不能拼**〔0828 当场撞到〕：
 *   头一版写的是 `` `BT-RELAY-CAPABLE:${RELAY_BUILD}` ``，产物里原样留着那个模板
 *   （这份 webpack 配置不做常量内联），于是宿主认得出"有中继"、**认不出是哪一版**。
 *
 * 🔴 它还必须**被真的用掉**（下面 `relayDiag('start', …)`），否则压缩器会把它整段消掉，
 *   而那时磁盘上的判据就凭空消失了 —— 一个零报错的失效。
 *
 * ── 0907 第九轮：这一行从"手敲"改成"算出来" ──────────────────────────────
 * 原来这里是一行写死的 `BT-RELAY-CAPABLE:0828-paired-truth`，靠"改了代码就顺手
 * 往前挪一格"维持。**从 8/28 起就没人挪过。** 于是 9/7 装上新包之后，
 * 磁盘上的标记和浏览器报上来的标记一模一样 —— 判据在、却分辨不出新旧
 * （CLAUDE.md 六点六⑤），而李博那台 Chrome 一直跑着 8 月那个 service worker。
 *
 * 现在它由 webpack 的 DefinePlugin 按 `src/relay/` 的内容哈希算出来
 * （`webpack.config.js` 的 `relayBuildStamp`）。**这里不许写兜底表达式**：
 * 兜底那个字面量会先出现在压缩产物里，宿主 `indexOf` 会切到它。
 */
declare const BT_RELAY_MARK: string;
const RELAY_CAPABILITY_MARK = BT_RELAY_MARK;

/** 构建标记。宿主用它认人（见 `_open` 里的注释），也用它判"浏览器跑的是不是磁盘这一份"。 */
const RELAY_BUILD = RELAY_CAPABILITY_MARK.slice('BT-RELAY-CAPABLE:'.length);

/**
 * 我是哪个浏览器。
 *
 * 🔴 **必须报上去，否则宿主分不清是谁连上来的。**
 * Chrome 和 Edge 加载的是**同一个插件目录**（`~/.berrytrace/extensions/berrytrace-clipper`），
 * 于是它们的扩展 ID 一样、读到的口令也一样，两边会**同时连到同一个中继**。
 * 宿主那边原本是「后来的顶掉先来的」⇒ 动作会落在**随机一个浏览器**的 cookie 罐里，
 * 而登录态偏偏只在其中一个里面（李博 0828：「我的账号登录信息，都在 edge」）。
 * ⇒ 这是「拿错 cookie 罐」的假成功形态，必须在握手这一层就分开。
 *
 * 判据用 UA：Edge 的 UA 里有 `Edg/`（不是 `Edge/`，那是旧版 EdgeHTML）。
 * 顺序要紧：Edge 的 UA 里**同时含有** `Chrome/`，所以先判 Edge。
 */
function detectBrowserId(): string {
  return browserIdFromUserAgent(typeof navigator !== 'undefined' ? navigator.userAgent : '');
}

/**
 * 中继的**自诊断日志**，落在 `chrome.storage.local.btRelayDiag` 里。
 *
 * 🔴 **为什么必须落盘、而不是 console.log**〔0828 实测逼出来的〕：
 * 用户日常那个浏览器**没有调试端口**（Chrome 136 起 `--remote-debugging-port`
 * 对默认 profile 直接忽略），扩展的 service worker 控制台**进不去**。
 * 那次的现象是「宿主看到连上了，但扩展一句话都没说过」——
 * 而两边的日志都不足以判断是 worker 死了、还是消息压根没到、还是分派走岔了。
 * 落进 storage 之后，欢迎页 `welcome.html?diag=1` 能把它显示出来，
 * 于是**用桌面自动化读一张网页**就能看到扩展内部状态。这是这台机器上唯一的窗口。
 *
 * 只留最近 40 条，避免把 storage 写胖。
 */
type DiagEntry = { t: number; e: string; d?: string };
let diagBuf: DiagEntry[] = [];
let diagFlush: ReturnType<typeof setTimeout> | null = null;

/**
 * 按事件名计数。
 *
 * 🔴 **光有最近 N 条流水是不够的**〔0828 实测踩到〕：宿主那边心跳计数是 0，
 * 想去流水里确认扩展到底发没发 —— 结果那 40 条全被「脚本退出后的重连」冲掉了
 * （每 30 秒闹钟一次 connect-attempt/error/close 三条）。
 * **计数不会被冲掉**，这正是它存在的理由。
 */
const diagCounts: Record<string, number> = {};

export function relayDiag(event: string, detail?: string): void {
  diagCounts[event] = (diagCounts[event] ?? 0) + 1;
  diagBuf.push({ t: Date.now(), e: event, d: detail });
  if (diagBuf.length > 40) diagBuf = diagBuf.slice(-40);
  const write = () => {
    try {
      void chrome.storage.local.set({
        btRelayDiag: {
          swStartedAt: SW_STARTED_AT, updatedAt: Date.now(),
          build: RELAY_BUILD, counts: { ...diagCounts }, log: diagBuf,
        },
      });
    } catch { /* storage 写不了也不该把中继带塌 */ }
  };
  // 🔴 **前 12 条立刻写，不攒。**〔0828 实测逼出来的〕
  // 原来统一攒 300ms 再写，结果 service worker 在这 300ms 内就没了 ——
  // **一条日志都没落盘**，于是「worker 早死」和「压根没跑到这儿」在证据上
  // 完全一样。开头那几条正是最需要看到的，宁可多几次 storage 写。
  if (diagBuf.length <= 12) { write(); return; }
  if (diagFlush) return;
  diagFlush = setTimeout(() => { diagFlush = null; write(); }, 300);
}

export class BerrytraceRelay {
  private readonly _keepAlivePage = new KeepAlivePage((chrome as unknown as { offscreen?: OffscreenApi }).offscreen, navigator.userAgent);
  private _ws: WebSocket | null = null;
  /**
   * **我们发给宿主**的请求在等应答（录制那条线用）。
   *
   * 🔴 id 从一百万起跳，和宿主发过来的那套 id 分开。两套 id 其实不会真的撞
   * （各自只在**收到应答**时去自己的表里对号，方向天然分开），
   * 但混在一个日志里没法读 —— 一眼看不出这条 5 号是谁发的。
   */
  private _hostPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private _hostNextId = 1_000_000;
  private _connection: RelayConnection | null = null;
  private _reconnectDelay = RECONNECT_MIN_MS;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private _stopped = false;

  /**
   * 连着没有。
   *
   * 🔴 **`CONNECTING` 也要算「有连接」**〔0828 实测踩到〕：
   * 只认 `OPEN` 的话，握手那两三百毫秒里 `connected` 是 false，
   * 闹钟（30s 一次）或者配对回调只要落在这个窗口里就会**再开一条**。
   * 宿主那边「后来的顶掉先来的」，于是**在飞的命令当场被拒成 `DISCONNECTED`** ——
   * 表现是「刚连上就断、一条判据都没跑」，而两边日志都看不出重复连接。
   */
  get connected(): boolean {
    return this._ws?.readyState === WebSocket.OPEN || this._ws?.readyState === WebSocket.CONNECTING;
  }

  /**
   * **我们**向宿主发一条 RPC 并等应答（与宿主发给我们的那套形状一致：
   * `{id, method, params}` 去，`{id, result|error}` 回）。
   *
   * 🔴 没连上就**当场拒**，不排队等重连。排队的话用户在页面上点一下，
   * 十几秒后才悄悄生效（或者连上时一口气补发一堆早就过时的事件）——
   * 录制要的是"现在这一下有没有被记下来"，晚到的记录比没有更糟。
   */
  sendToHost(method: string, params: unknown[], timeoutMs = 8000): Promise<unknown> {
    const ws = this._ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('RELAY_NOT_CONNECTED'));
    }
    const id = ++this._hostNextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._hostPending.delete(id);
        reject(new Error(`RELAY_TIMEOUT: ${method}`));
      }, timeoutMs);
      this._hostPending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this._hostPending.delete(id);
        reject(e as Error);
      }
    });
  }

  /** 这条消息是我们某次 `sendToHost` 的应答吗。是就消化掉并回 true */
  private _resolveHostReply(msg: { id?: unknown; result?: unknown; error?: unknown }): boolean {
    const id = typeof msg.id === 'number' ? msg.id : -1;
    const pending = this._hostPending.get(id);
    if (!pending) return false;
    this._hostPending.delete(id);
    clearTimeout(pending.timer);
    if (typeof msg.error === 'string') pending.reject(new Error(msg.error));
    else pending.resolve(msg.result);
    return true;
  }

  /**
   * **握手真的成过了吗** —— 只认 `OPEN`。
   *
   * 🔴 它和 `connected` 是**两个判据，不能互相代用**：
   * · `connected` 服务的是"要不要再开一条"，所以 `CONNECTING` 也得算数（见上）。
   * · 这一个服务的是"能不能告诉用户已经连上了"，而 `CONNECTING` 的下一步
   *   完全可能是被宿主的 `verifyClient` 以口令不对回 401 —— 那时候用户看到的
   *   「已连接」是**假的**，宿主那边同时显示"没连上"，两边说法打架。
   *   （0828 李博实测原话：「说连接连接了，但是宿主设置页面，还是连接失败」。）
   *
   * ⇒ `OPEN` 是这条链上唯一够格的正面证据：宿主的口令校验挂在**握手之前**
   *   （`verifyClient`），能走到 OPEN 就证明那把口令被它认了。
   */
  get handshaken(): boolean {
    return this._ws?.readyState === WebSocket.OPEN;
  }

  /**
   * 这一层能不能用。**运行时判，不看构建目标** —— 同一份源码要能在
   * chrome / firefox / safari 三套产物里都不炸（判据 2）。
   */
  static isSupported(): boolean {
    return typeof chrome !== 'undefined' && !!(chrome as any).debugger && !!chrome.tabs;
  }

  async start(): Promise<void> {
    if (!BerrytraceRelay.isSupported()) {
      debugLog('本浏览器没有 chrome.debugger，自动化中继不启用（剪藏功能不受影响）');
      return;
    }
    this._stopped = false;
    relayDiag('start', RELAY_CAPABILITY_MARK);
    await this._connectLoop();
  }

  stop(): void {
    this._stopped = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._stopHeartbeat();
    this._connection?.close('本地停止');
    this._connection = null;
    this._ws?.close();
    this._ws = null;
  }

  /**
   * 「用户正在动」—— 立刻重试一次，并且把退避清零。
   *
   * 🔴 **这是 0907 那个问题的正面答案**（李博：「因为用户操作太快，插件还没有准备好，
   * 需要用户等一下的」）。在它出现之前，重连的节奏只由**上一次失败**决定：
   * 指数退避，连不上几次之后就是每 30 秒才敲一次门。而那个节奏对"用户此刻在不在用"
   * 一无所知 —— 用户刚打开浏览器、正要动手的那一刻，我们可能恰好排在
   * 一个 30 秒的等待里，什么都不做。
   *
   * ⇒ 把**用户活动**当成一等的重连触发器：他切标签、切窗口、打开网页，
   *   都说明"他马上要用了"，此时应该立刻敲一次门，而不是等完那个退避。
   *
   * ⚠️ 三条自保，缺一条都会变成"疯狂重连"：
   *   · 已经连着（含 CONNECTING）就什么都不做 —— 这是最常见的情况；
   *   · 两次 nudge 之间至少隔 {@link NUDGE_THROTTLE_MS}：用户狂切标签时
   *     这个函数会被叫得非常密；
   *   · 只清退避、不额外开连接：真正的连接动作仍然只走 `_connectLoop` 一条路。
   */
  public nudge(因为: string): void {
    if (this._stopped || this.connected) return;
    const now = Date.now();
    if (now - lastNudgeAt < NUDGE_THROTTLE_MS) return;
    lastNudgeAt = now;
    relayDiag('nudge', 因为);
    // 退避是"上一次失败"留下的账。用户既然动了，这笔账就不该再算在他头上。
    this._reconnectDelay = RECONNECT_MIN_MS;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    void this._connectLoop();
  }

  /**
   * 手动唤醒用：绕过 nudge 的节流，立刻连一次并等握手（最多 4 秒）。
   * 返回此刻的事实，由 {@link wakeVerdict} 翻成人话。已连着就不再开新连接（重入闸在 `_open`）。
   */
  public async connectNow(): Promise<{ supported: boolean; enabled: boolean; paired: boolean; connected: boolean; port: number }> {
    const supported = BerrytraceRelay.isSupported();
    const s = await this._settings();
    const facts = { supported, enabled: s.enabled, paired: !!s.token, port: s.port };
    if (!supported || !s.enabled || !s.token) return { ...facts, connected: false };
    this._stopped = false;
    this._reconnectDelay = RECONNECT_MIN_MS;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    relayDiag('manual-wake');
    if (!this.handshaken) void this._connectLoop();
    for (let i = 0; i < 40 && !this.handshaken; i++) await new Promise((r) => setTimeout(r, 100));
    return { ...facts, connected: this.handshaken };
  }

  private async _settings(): Promise<RelaySettings> {
    const raw = await chrome.storage.local.get(['btRelayToken', 'btRelayPort', 'btRelayEnabled']);
    const enabled = raw.btRelayEnabled !== false;   // 默认开，见下
    let token = (raw.btRelayToken as string) ?? null;
    let port = (raw.btRelayPort as number) ?? DEFAULT_RELAY_PORT;
    const stored = token;

    // 🔴 **装的时候就配好** —— App 把口令写进了我们自己的插件目录。
    //
    // 之前只有一条路：用户在配对页上点一次「允许」，content script 把口令存进
    // storage。但在「App 用桌面自动化把插件装进浏览器」这条路上，那一下点击
    // **买不到任何东西** —— 能驱动用户键鼠的程序，自己点一下也毫无难度。
    // 于是它只剩摩擦：用户刚在设置页开完「浏览器控制」，还要再去浏览器点一次。
    // （李博 0828：「这个过程，应该就直接配对了吧？」）
    //
    // ⚠️ `pairing.json` **不在 `web_accessible_resources` 里**，网页读不到它；
    //    只有插件自己 `fetch(chrome.runtime.getURL(...))` 拿得到。
    // ⚠️ 商店安装那条路没有这个文件（目录归浏览器管）⇒ 自然回落到配对页。
    //
    // 🔴 **文件优先，不是"没有 storage 才读文件"**〔0828 实测踩到〕。
    // 写成"没有才读"的话，只要用户手动配对过一次，storage 里那把**旧口令**
    // 就会永远压住文件里的新口令 —— 现象是每次重连都被宿主拒掉（close 1006），
    // 而两边都只看得到「连不上」，看不出是口令对不上。
    // 文件是 App 装插件时写的，它就是「这台机器上的 App 认哪把钥匙」的正本。
    try {
      const res = await fetch(chrome.runtime.getURL('pairing.json'));
      if (res.ok) {
        const conf = (await res.json()) as { token?: unknown; port?: unknown };
        if (typeof conf.token === 'string' && conf.token.length >= 16) {
          token = conf.token;
          if (typeof conf.port === 'number') port = conf.port;
          if (stored !== token) {
            await chrome.storage.local.set({ btRelayToken: token, btRelayPort: port });
            relayDiag('pairing-from-file', `port=${port}${stored ? '（覆盖了 storage 里的旧口令）' : ''}`);
          }
        }
      }
    } catch {
      // 没这个文件是**正常情况**（商店安装），不是故障，不记 error。
    }
    return { token, port, enabled };
  }

  private async _connectLoop(): Promise<void> {
    if (this._stopped) return;
    const settings = await this._settings();
    if (!settings.enabled || !settings.token) {
      // 没配对过就安静地待着。**不要在这里重试** —— 配对完成时会显式再调 start()。
      debugLog('自动化中继未配对或已关闭，待机');
      relayDiag('standby', `enabled=${settings.enabled} hasToken=${!!settings.token}`);
      return;
    }
    relayDiag('connect-attempt', `port=${settings.port}`);
    this._open(settings);
  }

  private _open(settings: RelaySettings): void {
    // 🔴 **重入闸**。这一层有三个地方会叫 `start()`：SW 每次唤醒、配对完成、保活闹钟。
    // 没有这道闸，它们会各开一条连接 —— 见 `connected` 上面那段。
    if (this._ws && (this._ws.readyState === WebSocket.OPEN || this._ws.readyState === WebSocket.CONNECTING)) {
      debugLog('已经有连接了，不重复开');
      relayDiag('open-skipped', `readyState=${this._ws.readyState}`);
      return;
    }
    // 🔴 `build` 是**认人用的**，不是装饰。0828 排查时卡了很久：宿主看到「扩展连上了」，
    // 扩展自己的诊断却一条都没有 —— 无法判断连进来的到底是哪一版代码
    // （用户机器上进不去 service worker 控制台）。把构建标记写进握手地址，
    // 宿主一眼就能说出「连上来的是不是我刚装的那一版」。改代码时记得改它。
    const url = `ws://127.0.0.1:${settings.port}/extension?token=${encodeURIComponent(settings.token!)}`
      + `&build=${encodeURIComponent(RELAY_BUILD)}`
      + `&browser=${encodeURIComponent(detectBrowserId())}`
      // 后台启动时刻：宿主靠它分辨「断开又连上」是后台被浏览器回收了，还是只断了连接。
      + `&sw=${SW_STARTED_AT}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this._scheduleReconnect();
      return;
    }
    this._ws = ws;

    ws.onopen = () => {
      debugLog('自动化中继已连上宿主', settings.port);
      relayDiag('open');
      // 连上就把退避重置掉，否则一次长断线会让后面每次重连都慢 30s。
      this._reconnectDelay = RECONNECT_MIN_MS;
      this._attachRelayConnection(ws);
      this._startHeartbeat(ws);
      void this._keepAlivePage.open();
      /*
       * 🔴 连上就问一次「现在在录吗」。
       * MV3 的 worker 随时被回收，回收之后缓存也没了 —— 不主动问的话，
       * 用户要等到下一次相位变化（可能是几分钟后的"停止"）才知道自己在录，
       * 而在那之前他打开的页面上**一条工具条都没有**。
       */
      onRelayConnectedForRecording();
    };

    ws.onclose = (ev: CloseEvent) => {
      relayDiag('close', `code=${ev?.code} reason=${ev?.reason ?? ''}`);
      // 旧连接的关闭通知可能晚于新连接建立（旧的在 CLOSING 时 `_open` 就放行了）：
      // 不认人就清状态，会把刚连上的那条当成断了，停掉它的心跳再开一条去顶掉它。
      if (this._ws !== ws) return;
      void this._keepAlivePage.close();
      this._stopHeartbeat();
      this._connection = null;
      this._ws = null;
      // 宿主不带关闭码地主动关（1005）= 同名浏览器又连上来一个（比如用户两个身份都装了扩展），把这条换下来了。
      // 马上重连会把对方再顶掉，两边一秒一次互相踢；这种只等闹钟或用户活动。
      if (ev?.code === 1005) return;
      this._scheduleReconnect();
    };

    ws.onerror = () => {
      relayDiag('error');
      // onerror 之后一定还会来一次 onclose，重连只挂在 onclose 上，别重复排队。
    };

  }

  /**
   * 🔴 **连上那一刻就把上游的 `RelayConnection` 挂上，而不是等 `session.start`。**
   *
   * 〔0828 实测踩到〕原来的形状是「`session.start` 之后才 new RelayConnection」，
   * 于是宿主直接发 `chrome.tabs.create` 时**没有人处理**：消息掉进
   * `_onControlMessage` 的 switch，没有匹配的 `type`，**被静默丢掉** ——
   * 宿主那边等到 30 秒超时，报 `BROWSER_EXTENSION_TIMEOUT: chrome.tabs.create`，
   * 看着像浏览器卡住了，其实是**这条通道的两半从来没对上过**。
   * （这也是为什么宿主的 `createSession` 一直没在真浏览器里跑通 ——
   *   它在给一个还没上岗的接线员打电话。）
   *
   * 做法：让 `RelayConnection` 照常在构造时接管 `ws.onmessage`（**不改上游那份**），
   * 然后把它**包一层门房**：自己命名空间的和控制消息先吃掉，其余原样转给它。
   */
  private _attachRelayConnection(ws: WebSocket): void {
    const reconnectOnClose = ws.onclose;
    const connection = new RelayConnection(ws);
    // 上游构造时把 onclose 也占了：不接回来，连上过再断就没人停心跳、没人排重连，
    // 只能等下一次闹钟（30 秒到 1 分钟）或用户切标签 —— 「装着、开着、就是没连上」。
    const releaseTabs = ws.onclose;
    ws.onclose = (event: CloseEvent) => {
      releaseTabs?.call(ws, event);
      reconnectOnClose?.call(ws, event);
    };
    connection.onclose = () => {
      if (this._connection === connection) this._connection = null;
    };
    this._connection = connection;

    // RelayConnection 构造时把 onmessage 指向了自己；接过来当作"下一跳"。
    const passthrough = ws.onmessage;
    ws.onmessage = (event: MessageEvent) => {
      let msg: ControlMessage | HostRpc | null = null;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : '');
      } catch {
        msg = null;
      }
      if (msg) relayDiag('recv', JSON.stringify(msg).slice(0, 120));
      /*
       * 🔴 **先认「这是不是我们自己发出去那条的回音」。**
       * 不先认的话它会一路落到最后那个 passthrough，交给上游的
       * `RelayConnection` —— 而那份代码只认宿主发起的 `chrome.*` 请求，
       * 收到一条不认识的应答会**静默丢掉**，我们这边就挂在超时上。
       */
      if (msg && typeof (msg as { id?: unknown }).id === 'number'
        && !('method' in msg) && !('type' in msg)
        && this._resolveHostReply(msg as { id?: unknown; result?: unknown; error?: unknown })) {
        return;
      }
      if (msg && 'method' in msg && typeof msg.method === 'string' && msg.method.startsWith('berrytrace.')) {
        void this._onHostRpc(msg as HostRpc, ws);
        return;
      }
      if (msg && 'type' in msg && typeof (msg as ControlMessage).type === 'string') {
        void this._onControlMessage(msg as ControlMessage, ws);
        return;
      }
      // 其余（`chrome.*` 那套 RPC）交给上游那份白名单去处理。
      passthrough?.call(ws, event);
    };

    connection.didInitialize();
  }

  /**
   * 宿主发来的、**我们自己命名空间**的 RPC。今天只有一条：三档路自测。
   *
   * 应答用 `{id, result}` / `{id, error}` —— 与 RelayConnection 的形状一致，
   * 这样宿主侧不用为它单开一条等待通道（宿主 `_onMessage` 按「有没有 method」分派，
   * 没有 method 的就去 `_pending` 里对号）。
   */
  private async _onHostRpc(msg: HostRpc, ws: WebSocket): Promise<void> {
    try {
      if (msg.method === 'berrytrace.ping') {
        // 通讯层的活体判据。宿主用它量「静默 N 秒之后这条 WebSocket 还在不在」——
        // MV3 的 service worker 空闲 30 秒就被回收，回收了这条连接就没了。
        // 回 `swStartedAt` 是为了分辨**两种成功**：连接一直没断，还是断了又重连
        // （重连也能 pong，但 swStartedAt 会变 ⇒ 中间那段时间指令是发不出去的）。
        ws.send(JSON.stringify({ id: msg.id, result: { pong: true, swStartedAt: SW_STARTED_AT, now: Date.now() } }));
        return;
      }
      if (msg.method === RECORDING_RPC.state) {
        // 宿主推来的录制态：缓存 + 广播给每一个标签页（recordSwBridge.ts）
        onHostRecordingState((msg.params?.[0] ?? null) as RecordingStateView | null);
        ws.send(JSON.stringify({ id: msg.id, result: { ok: true } }));
        return;
      }
      if (msg.method === 'berrytrace.env') {
        // 🔴 **故障隔离用的最小 RPC**：只读几个不会失败的东西，一个标签都不开。
        // 0828 在李博的 Mac 上，自测一发出去连接就没了、一条判据都没推上来 ——
        // 分不清是「RPC 通路本身不通」还是「自测里某一步把 worker 干掉了」。
        // 有了这条：它通 ⇒ 通路没问题，问题在自测里；它也不通 ⇒ 问题在通路上。
        const manifest = chrome.runtime.getManifest();
        ws.send(JSON.stringify({
          id: msg.id,
          result: {
            hasDebuggerPermission: await chrome.permissions.contains({ permissions: ['debugger'] }),
            permissions: manifest.permissions ?? [],
            optionalPermissions: (manifest as { optional_permissions?: string[] }).optional_permissions ?? [],
            version: manifest.version,
            hasOffscreen: typeof chrome.offscreen !== 'undefined',
            hasAlarms: typeof chrome.alarms !== 'undefined',
            // 页面禁 eval 时的备用执行路能不能用（「允许用户脚本」开关）。见 pageEval.ts。
            userScriptsAvailable: userScriptsAvailable(),
            ua: navigator.userAgent,
            browserId: detectBrowserId(),
            swStartedAt: SW_STARTED_AT,
          },
        }));
        return;
      }
      if (msg.method === 'berrytrace.listTabs') {
        // 给 L1（桌面自动化）当**回读判据**：真键盘真鼠标开出来的标签，
        // 只有在这份清单里出现了才算数。桌面那边 helper 说 ok 不算数
        // —— 那是 0828 那一轮七条缺陷的同一个形状。
        const tabs = await chrome.tabs.query({});
        ws.send(JSON.stringify({
          id: msg.id,
          result: tabs.map(t => ({ id: t.id, url: t.url, title: t.title, active: t.active, windowId: t.windowId })),
        }));
        return;
      }
      // ── 「只注入、不挂调试器」通道（宿主端 inject:true）──────────────────────
      // 有的页面在挂着 chrome.debugger 时打不开或会断开调试会话（2026-11-12 Windows 实测），
      // 这一组调用不挂调试器，改用扩展的 scripting 接口在页面里执行。
      // 失效条件：宿主不再有 inject 通道（`git grep -n "inject: true\|inject:true" -- electron` 零命中）后可删。
      // 宿主 browser_current_tab action=bridge：往标签注入网页调插件工具的转发脚本（pageTool/ 文件头）
      if (msg.method === 'berrytrace.pageToolInject') {
        const { tabId, frameId, allFrames, watch } = (msg.params?.[0] ?? {}) as { tabId?: number; frameId?: number; allFrames?: boolean; watch?: boolean };
        if (typeof tabId !== 'number') throw new Error('pageToolInject 要 tabId');
        ws.send(JSON.stringify({ id: msg.id, result: await injectPageToolScript(tabId, { frameId, allFrames: allFrames === true, watch: watch === true }) }));
        return;
      }
      if (msg.method === 'berrytrace.pageEval') {
        // 在标签页的主世界里执行一段 JS 字符串，等它（含 Promise）出结果。
        // 返回 {ok:true,value} 或 {ok:false,error}：站点脚本抛错不算通道故障，交给上层按返回值判断。
        // 页面禁了 eval 时自动改用 chrome.userScripts.execute（两条路的取舍和实测见 pageEval.ts 文件头）。
        // frameId（可选）：在这个 iframe 里执行（chrome 的 frameId，来自 berrytrace.listFrames）；不给 = 顶层页面。
        const { tabId, code, frameId } = (msg.params?.[0] ?? {}) as { tabId?: number; code?: string; frameId?: number };
        if (typeof tabId !== 'number' || typeof code !== 'string') throw new Error('pageEval 要 tabId 和 code');
        const target = scriptTarget(tabId, frameId);
        const result = await raceDocumentReplaced(
          chromeDocumentWatchDeps(), target,
          () => runPageEval(chromePageEvalDeps(), target, code),
          () => ({ ok: false, error: PAGE_REPLACED_ERROR }),
        );
        ws.send(JSON.stringify({ id: msg.id, result }));
        return;
      }
      if (msg.method === 'berrytrace.tabGoBack') {
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('tabGoBack 要 tabId');
        await goBackInTab(chrome.scripting as never, tabId);
        ws.send(JSON.stringify({ id: msg.id, result: { ok: true } }));
        return;
      }
      if (msg.method === 'berrytrace.keepTab') {
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('keepTab 要 tabId');
        await keepTabLoaded(chrome.tabs as never, tabId);
        ws.send(JSON.stringify({ id: msg.id, result: { ok: true } }));
        return;
      }
      // 请人接管时不挂调试器的画面与输入（为什么见 takeoverView.ts 文件头）。
      if (msg.method === 'berrytrace.captureTab') {
        const { tabId, quality, maxWidth, maxHeight } = (msg.params?.[0] ?? {}) as { tabId?: number } & CaptureTabOptions;
        if (typeof tabId !== 'number') throw new Error('captureTab 要 tabId');
        const result = await captureTabView(
          { tabs: chrome.tabs as never, windows: chrome.windows as never, scripting: chrome.scripting as never, shrink: shrinkJpeg },
          tabId,
          { quality, maxWidth, maxHeight },
        );
        ws.send(JSON.stringify({ id: msg.id, result }));
        return;
      }
      if (msg.method === 'berrytrace.pageInput') {
        const { tabId, event, focusFrameId } = (msg.params?.[0] ?? {}) as { tabId?: number; event?: PageInputEvent; focusFrameId?: number };
        if (typeof tabId !== 'number' || !event || typeof event.type !== 'string') throw new Error('pageInput 要 tabId 和 event');
        const result = await dispatchPageInput(chrome.scripting as never, tabId, event, focusFrameId);
        ws.send(JSON.stringify({ id: msg.id, result }));
        return;
      }
      if (msg.method === 'berrytrace.listFrames') {
        // 标签页里有哪些 iframe（不挂调试器），供宿主在注入档里挑一个去 pageEval。
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('listFrames 要 tabId');
        ws.send(JSON.stringify({ id: msg.id, result: await listPageFrames(chrome.scripting as never, tabId) }));
        return;
      }
      if (msg.method === 'berrytrace.tabNavigate') {
        // 让标签去某个地址，**等加载完成**才回（没有期限：对方没回就一直等，
        // 标签被关了才算失败 —— 判失败只认对方的反馈，不认时长）。
        const { tabId, url } = (msg.params?.[0] ?? {}) as { tabId?: number; url?: string };
        if (typeof tabId !== 'number' || typeof url !== 'string') throw new Error('tabNavigate 要 tabId 和 url');
        await new Promise<void>((resolve, reject) => {
          let sawLoading = false;
          const done = (fn: () => void) => {
            chrome.tabs.onUpdated.removeListener(onUpdated);
            chrome.tabs.onRemoved.removeListener(onRemoved);
            fn();
          };
          const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
            if (id !== tabId) return;
            if (info.status === 'loading') sawLoading = true;
            else if (info.status === 'complete' && sawLoading) done(resolve);
          };
          const onRemoved = (id: number) => { if (id === tabId) done(() => reject(new Error('BROWSER_TAB_CLOSED'))); };
          chrome.tabs.onUpdated.addListener(onUpdated);
          chrome.tabs.onRemoved.addListener(onRemoved);
          chrome.tabs.update(tabId, { url }).catch((e) => done(() => reject(e)));
        });
        const tab = await chrome.tabs.get(tabId);
        ws.send(JSON.stringify({ id: msg.id, result: { url: tab.url ?? url, title: tab.title ?? '' } }));
        return;
      }
      if (msg.method === 'berrytrace.activeTab') {
        // 用户此刻正在看的标签（最后获得焦点的普通窗口里的活动标签），给右侧栏 Agent 读写「当前页」用。
        // 只读标签信息，不开标签、不切标签、不挂调试器；拿到 tabId 后宿主再走 pageEval。取法与理由见 activeTab.ts。
        ws.send(JSON.stringify({ id: msg.id, result: await findActiveTab(chrome.tabs as never, chrome.windows as never) }));
        return;
      }
      if (msg.method === 'berrytrace.tabInfo') {
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('tabInfo 要 tabId');
        const tab = await chrome.tabs.get(tabId);
        ws.send(JSON.stringify({ id: msg.id, result: { url: tab.url ?? '', title: tab.title ?? '', status: tab.status ?? '', discarded: tab.discarded === true } }));
        return;
      }
      if (msg.method === 'berrytrace.focusTab') {
        // ── 档 C 的人工接管：把这个标签**亮给用户** ────────────────────────
        //
        // 🔴 这是整条通道里**唯一一处故意抢用户视线**的动作，所以它单独一条 RPC，
        // 而不是给 `chrome.tabs.create` 加个参数 —— 加参数的话，某天有人顺手传个
        // `active:true` 就把「不干扰」这条裁决悄悄废掉了，而且 grep 不出来。
        //
        // 回的那三个字段是**为了还得回去**：用户当时正在看的那个标签
        // （`prevTabId`）、他当时在哪个窗口。接管完不还回去，等于自动化替他
        // 换了一次标签页 —— 那比不接管更讨厌。
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('focusTab 要 tabId');
        const tab = await chrome.tabs.get(tabId);
        const windowId = tab.windowId;
        // 注意：这里问的是「**这个窗口**里谁是活的」，不是「全局哪个标签活」——
        // 用户可能开着好几个窗口，我们只该还原自己动过的那一个。
        const before = await chrome.tabs.query({ active: true, windowId });
        const prevTabId = before[0]?.id ?? null;
        await chrome.tabs.update(tabId, { active: true });
        // 窗口本身也要提到前台：标签活了但窗口在别的桌面/被压在后面，
        // 用户照样看不见，然后我们会等满 5 分钟超时。
        await chrome.windows.update(windowId, { focused: true, drawAttention: true });
        ws.send(JSON.stringify({ id: msg.id, result: { windowId, prevTabId } }));
        return;
      }
      if (msg.method === 'berrytrace.restoreTab') {
        // 把用户原来在看的那个标签还回去。
        // 🔴 **失败不许抛**：这一步在接管的 finally 里跑，抛了会把
        // 「用户点了继续」这个结局顶掉，变成一次莫名其妙的失败。
        // 标签可能已经被用户自己关了 —— 那本来就不该报错。
        const { prevTabId } = (msg.params?.[0] ?? {}) as { prevTabId?: number | null };
        let restored = false;
        if (typeof prevTabId === 'number') {
          try {
            await chrome.tabs.update(prevTabId, { active: true });
            restored = true;
          } catch {
            // 用户自己把那个标签关了。不是错误。
          }
        }
        ws.send(JSON.stringify({ id: msg.id, result: { restored } }));
        return;
      }
      if (msg.method === 'berrytrace.takeActivations') {
        // ── 🔴 它答的是「这个标签变成过前台吗」，**不是**「用户插手了吗」 ────
        //
        // 我们开的标签一律 `active:false`，整趟作业期间它就该一直是后台的。
        // 所以它一旦变成 active，一定是**外部**造成的。
        //
        // ⚠️ 〔0902 订正〕这里原来写的是「只可能是**人去点了它**」——**过强**。
        // `chrome.tabs.onActivated` 记的是「这个窗口的活动标签换成了它」，
        // 至少三种成因不含"点进来"这个动作：
        //   · 用户关掉当前标签 ⇒ 浏览器自动激活相邻标签，可能正好是我们这个；
        //   · Ctrl+Tab / Cmd+Opt+→ 循环切过去；
        //   · 窗口或会话恢复。
        //
        // 而且**"变成前台"本身不打断自动化**（动作走 CDP，与前后台无关）。
        // 真能打断的只有页面上真实发生的输入，那是另一条通道（角标里的输入计数）。
        // ⇒ 宿主侧拿它下结论的规矩写在 `background-browser-session.ts` 的
        //   `describeActivation`：**强判据决定说不说，弱判据决定说成什么。**
        //   李博 0902 原话：「网页自动化都是 background 操作的，为何我操作会
        //   影响到这个自动化？这有问题。」—— 他是对的，报文当场被自己的证据否掉。
        //
        // 李博 0828 那句仍然成立、只是管的是另一件事：
        // 「用户如果不小心点击进来，他乱点了，会导致我们成功率的下降」——
        // 那说的是**乱点**（真实输入），不是**切进来看一眼**。
        //
        // 为什么不在宿主侧轮询 `tabs.get().active`：那是**采样**，
        // 用户切进去点两下再切出来，两次采样之间什么都看不到。
        // 事件是连续的，`onActivated` 一次都不会漏。
        //
        // take 语义（读完就清）：宿主问的是「上一次问到现在，有没有人点进来」。
        const list = [...activatedSince];
        activatedSince.clear();
        ws.send(JSON.stringify({ id: msg.id, result: { activated: list } }));
        return;
      }
      if (msg.method === 'berrytrace.nativeProbe') {
        // ── native messaging 到底行不行：**量，别猜** ────────────────────────
        //
        // 要回答的两件事（三档路那篇第四节欠的）：
        //   ① 宿主→扩展的**单条消息上限**到底是多少（文档说 1MB，实测一下）；
        //   ② 开着一条 native 端口，**能不能顶住 service worker 的 30 秒回收** ——
        //      这一条才是选型的关键：能顶住的话，闹钟那套保活可以整个去掉。
        //
        // ②【怎么量】不在这里量：这条 RPC 本身走的是 WebSocket，而**WebSocket 的
        // 收发自己就会重置那个 30 秒计时器**（Chrome 116+）—— 在这儿量等于
        // 拿实验组当对照组。真正的判据是：开完端口，把 swStartedAt 落进 storage，
        // 等宿主那边断开 WS 静默两分钟，再回来比。所以这里只负责**开端口 + 落痕迹**。
        const { sizes } = (msg.params?.[0] ?? {}) as { sizes?: number[] };
        const 结果: Record<string, unknown> = { swStartedAt: SW_STARTED_AT };
        try {
          const port = chrome.runtime.connectNative('com.berrytrace.relay');
          结果.connected = true;
          const 回话 = (payload: unknown, ms = 8000) => new Promise<unknown>((res) => {
            const t = setTimeout(() => { port.onMessage.removeListener(on); res(null); }, ms);
            const on = (m: unknown) => { clearTimeout(t); port.onMessage.removeListener(on); res(m); };
            port.onMessage.addListener(on);
            port.postMessage(payload);
          });
          结果.echo = await 回话({ op: 'ping' });
          // ① 逐档试宿主→扩展的大消息。**从小往大试**：大的先失败会把端口带断，
          //    后面每一档都变成"也失败"，于是量出来的上限比真的小。
          const 上限: Record<string, unknown> = {};
          for (const n of (sizes ?? [64 * 1024, 512 * 1024, 1024 * 1024, 2 * 1024 * 1024])) {
            const r = (await 回话({ op: 'blob', n }, 15000)) as { len?: number } | null;
            上限[String(n)] = r?.len ?? 'null';
            if (!r) break;   // 断了就别往上试了，后面全是假的失败
          }
          结果.sizes = 上限;
          // 端口**留着不关**：②那条判据要它开着。
          (globalThis as unknown as { __btNativePort?: unknown }).__btNativePort = port;
          port.onDisconnect.addListener(() => {
            relayDiag('native-disconnect', String(chrome.runtime.lastError?.message ?? ''));
          });
          await chrome.storage.local.set({ btNativeProbe: { at: Date.now(), swStartedAt: SW_STARTED_AT } });
        } catch (e: any) {
          结果.connected = false;
          结果.error = String(e?.message ?? e);
        }
        ws.send(JSON.stringify({ id: msg.id, result: 结果 }));
        return;
      }
      if (msg.method === 'berrytrace.reload') {
        // ── 🔴 换了插件文件之后，让它**自己**把新代码跑起来 ──────────────────
        //
        // 0828 实测确认的形状：把 unpacked 扩展的文件整个换掉之后，
        // **浏览器一直开着的话它照样跑旧的 service worker**。
        // 内容哈希文件名 + 版本号跟着哈希走只解决"重启之后能换"，
        // 不解决"不重启也要换"。而叫用户去 chrome://extensions 上关掉再打开
        // 是我们不该提的要求（Edge 上那一页连辅助功能树都唤不醒，
        // 桌面自动化也点不到）。
        //
        // `chrome.runtime.reload()` 是扩展**自己**能做的：它会重新读磁盘上的文件，
        // 于是 App 装完新包只要说一句"重载"就完事了。
        //
        // ⚠️ 顺序要紧：**先应答再重载**。反过来的话 worker 当场没了，
        // 宿主等到超时，然后把一次成功的重载报成失败。
        ws.send(JSON.stringify({ id: msg.id, result: { reloading: true, was: RELAY_BUILD } }));
        setTimeout(() => { try { chrome.runtime.reload(); } catch { /* 重载不了就还是旧的，宿主回读 build 会看见 */ } }, 150);
        return;
      }
      if (msg.method === 'berrytrace.newWindow') {
        // 量黄条要一个**干净窗口**：同一个窗口里前面挂过 debugger 的话，
        // 黄条（如果是窗口级的）那时就已经在了，"对照组"就含着它，
        // 差值当然是 0 —— 而那个 0 什么也没证明。
        const { url } = (msg.params?.[0] ?? {}) as { url?: string };
        const w = await chrome.windows.create({ url: url ?? 'about:blank', focused: true });
        ws.send(JSON.stringify({
          id: msg.id,
          result: { windowId: w?.id ?? null, tabId: w?.tabs?.[0]?.id ?? null },
        }));
        return;
      }
      if (msg.method === 'berrytrace.measureTab') {
        // ── 量「黄条挡不挡内容」用的 ────────────────────────────────────────
        //
        // 🔴 **必须走 `chrome.scripting`，不能走 CDP `Runtime.evaluate`**：
        // 我们要量的正是「挂上 debugger 之后视口小了多少」，而挂 debugger 这件事
        // 本身就是自变量。用 CDP 去量，等于**只能量到挂着的那一边**，
        // 没有对照组 —— 那是 0828 一整天反复咬人的那种「判据只覆盖一半」。
        // content script 两边都能跑，所以它是唯一可比的尺子。
        const { tabId } = (msg.params?.[0] ?? {}) as { tabId?: number };
        if (typeof tabId !== 'number') throw new Error('measureTab 要 tabId');
        const [hit] = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: () => ({
            innerHeight: window.innerHeight,
            innerWidth: window.innerWidth,
            outerHeight: window.outerHeight,
            outerWidth: window.outerWidth,
            devicePixelRatio: window.devicePixelRatio,
            visibility: document.visibilityState,
          }),
        });
        ws.send(JSON.stringify({ id: msg.id, result: hit?.result ?? null }));
        return;
      }
      if (msg.method === 'berrytrace.recordingProbe') {
        /*
         * ── 「我的浏览器里到底有没有那条工具条」──────────────────────────
         *
         * 🔴 这条 RPC 存在的理由：李博 0907 **连报两轮**「录制中打开浏览器
         * 没有工具条」，而这一跳在两轮里都**没有任何可观察点** ——
         * 页面上没有、宿主日志里没有、service worker 控制台他进不去
         * （Chrome 136 起对默认 profile 忽略 remote-debugging-port）。
         * 于是每一轮都只能靠推理，两轮的根因还不一样
         * （第一轮：包没装；第二轮：包装了但浏览器跑着旧的 service worker）。
         *
         * 它回答的是**终点**那个问题（CLAUDE.md 六点七：不问"调到了吗"，
         * 问"走的是哪条路"）：每一个标签页上，那个宿主 div 在不在。
         *
         * ⚠️ 用 `world: 'MAIN'` 只读 DOM，**不注入 content script** ——
         * 探针顺手把 bug 修好的话，它就永远看不见这个 bug 了。
         */
        const tabs = await chrome.tabs.query({});
        // 并行 + 单页超时：一页不回不许拖住整个探针（见 probeTabs.ts）。null ≠ false：「没挂上」和「问不出来」是两件事。
        const probed = await probeTabsAttached(tabs, async (t) => {
          try {
            const [hit] = await chrome.scripting.executeScript({
              target: { tabId: t.id as number },
              world: 'MAIN',
              func: () => !!document.querySelector('[data-berrytrace-recording]'),
            });
            return hit?.result === true;
          } catch {
            return null;
          }
        });
        const out = probed.map(({ tab: t, 挂上了 }) => ({
          id: t.id as number,
          url: (t.url ?? '').slice(0, 160),
          title: (t.title ?? '').slice(0, 80),
          挂上了,
        }));
        ws.send(JSON.stringify({ id: msg.id, result: { build: RELAY_BUILD, tabs: out } }));
        return;
      }
      ws.send(JSON.stringify({ id: msg.id, error: `未知方法 ${msg.method}` }));
    } catch (e: any) {
      ws.send(JSON.stringify({ id: msg.id, error: String(e?.message ?? e) }));
    }
  }

  private async _onControlMessage(msg: ControlMessage, ws: WebSocket): Promise<void> {
    switch (msg.type) {
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      case 'session.stop':
        this._connection?.close('宿主要求结束会话');
        this._connection = null;
        return;
      case 'session.start':
        await this._startSession(msg, ws);
        return;
    }
  }

  /**
   * 建一次自动化会话：后台开标签 → 交给已经挂好的 RelayConnection 记账。
   *
   * ⚠️ 这条路是**给"扩展自己开标签"这种用法留的**。宿主今天走的是另一条：
   * 直接发 `chrome.tabs.create` / `chrome.debugger.attach` 这套 `chrome.*` RPC
   * （见 `browser-extension-relay.ts` 的 `createSession`），因为它需要知道 tabId。
   *
   * 🔴 `active: false` 这一条是**约束不是偏好**：它是「不干扰」的落点。
   * 改成 true 之前先想清楚用户正在干什么 —— 抢标签焦点是我们被否掉过的形态。
   */
  private async _startSession(msg: { url?: string; windowId?: number }, ws: WebSocket): Promise<void> {
    try {
      // 🔴 **这里只能 `contains`，不能 `request`**（0828 实测订正）。
      // `chrome.permissions.request()` 要求**用户手势**，而这段代码跑在
      // service worker 里响应一条 WebSocket 消息 —— 那里没有手势，调了必然抛。
      // 授权动作被挪到扩展自己的欢迎页上（`welcome.html` 的「开启自动化」按钮），
      // 那里的点击是真手势。这一层只负责「没授权就明确说没授权」，不假装能补救。
      const granted = await chrome.permissions.contains({ permissions: ['debugger'] });
      if (!granted) {
        ws.send(JSON.stringify({ type: 'session.error', error: 'PERMISSION_DENIED_DEBUGGER' }));
        return;
      }

      const tab = await chrome.tabs.create({
        url: msg.url ?? 'about:blank',
        active: false,
        windowId: msg.windowId,
      });

      // 🔴 **不要在这里再 new 一个 `RelayConnection`**：连接建立时已经挂过一个
      // （`_attachRelayConnection`）。再 new 一个会把 `ws.onmessage` 抢过去，
      // 于是我们那层门房没了 —— `berrytrace.*` 的 RPC 从此石沉大海。
      this._connection?.attachTab(tab as chrome.tabs.Tab);
      ws.send(JSON.stringify({ type: 'session.started', tabId: tab.id }));
    } catch (e: any) {
      ws.send(JSON.stringify({ type: 'session.error', error: String(e?.message ?? e) }));
    }
  }

  /**
   * 心跳。**它不是为了探活，是为了不被回收** —— 探活是宿主的事。
   * Chrome 116 起 WebSocket 的收发都会重置 service worker 的 30 秒空闲计时器，
   * 所以只要我们每 20 秒说一句话，连着的时候这个 worker 就不会死。
   */
  private _startHeartbeat(ws: WebSocket): void {
    this._stopHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: 'heartbeat', swStartedAt: SW_STARTED_AT }));
        relayDiag('heartbeat');
      } catch {
        // 发不出去说明已经断了，onclose 会接手重连，这里不必也不该重复处理
      }
    }, HEARTBEAT_MS);
  }

  private _stopHeartbeat(): void {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  private _scheduleReconnect(): void {
    if (this._stopped || this._reconnectTimer) return;
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(this._reconnectDelay * 2, RECONNECT_MAX_MS);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      void this._connectLoop();
    }, delay);
  }
}

let singleton: BerrytraceRelay | null = null;
let pairListenerInstalled = false;
let recordingBridgeInstalled = false;
let alarmListenerInstalled = false;

/** background 里调一次即可。重复调用是安全的（service worker 会重启，这很常见）。 */
export function initBerrytraceRelay(): BerrytraceRelay {
  if (!singleton) singleton = new BerrytraceRelay();
  void singleton.start();
  // 录制那一跳：页面 ↔ 这里 ↔ 宿主。**顶层同步装**，和别的事件源同一条纪律
  if (!recordingBridgeInstalled) {
    recordingBridgeInstalled = true;
    installRecordingSwBridge(singleton);
    installAnnotateSwBridge(singleton);   // 标记模式：同样顶层同步装
    installPageToolSwBridge(singleton);   // 网页调插件工具：同样顶层同步装
    installOhosProtocolOpenBridge(singleton);
  } else {
    rebindRecordingChannel(singleton);   // restartBerrytraceRelay 换了对象
    rebindAnnotateChannel(singleton);
    rebindPageToolChannel(singleton);
    rebindOhosProtocolChannel(singleton);
  }
  installKeepaliveAlarm();
  installUserActivityWake();
  // service worker 每次重启都会重新执行本文件，监听器只装一次，
  // 否则一条配对消息会触发好几次重连。
  if (!pairListenerInstalled && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    pairListenerInstalled = true;
    chrome.runtime.onMessage.addListener((
      message: { type?: string } | undefined,
      _sender,
      sendResponse: (r: unknown) => void,
    ) => {
      // 用户在配对页点了「允许」，token 刚落盘 —— 立刻连，
      // 不然他要盯着一个「未连接」的界面等完整个退避周期。
      if (message?.type === 'berrytrace-relay-paired') { restartBerrytraceRelay(); return; }
      // 🔴 用户打开了一个网页 —— `wakeContentScript.ts` 发来的。
      // **这条消息能被收到，本身就已经完成了一大半工作**：MV3 里
      // `sendMessage` 会把已回收的 worker 拉起来，而 worker 一起来
      // 就重新执行了整个模块、`initBerrytraceRelay()` 也跟着跑了。
      // 这里再 nudge 一次，是为了处理"worker 活着但正排在退避里"那一种。
      if (message?.type === 'berrytrace-relay-wake') { singleton?.nudge('页面打开'); return; }
      // 弹窗里那颗「唤醒录制工具条」：强制连接 → 问宿主在不在录 → 补注入，回一句人话。
      if (message?.type === 'berrytrace-recording-wake') {
        void (async () => {
          try {
            const c = await (singleton ?? initBerrytraceRelay()).connectNow();
            const w = c.connected ? await wakeRecording() : { hostRecording: null, injected: 0 };
            sendResponse(wakeVerdict({ ...c, hostRecording: w.hostRecording, injected: w.injected }, c.port));
          } catch (e) {
            sendResponse({ code: 'unreachable', message: `唤醒时出错：${String((e as Error)?.message ?? e).slice(0, 80)}` });
          }
        })();
        return true;   // 异步回应，通道要挂着等
      }
      // 🔴 **配对页拿它来判「到底连上没有」。**
      // 在这条消息存在之前，配对页说「已连接」的判据是"token 存进 storage 了" ——
      // 那只证明我们把钥匙记下来了，不证明门开了。见 `handshaken` 上面那段。
      if (message?.type === 'berrytrace-relay-status') {
        sendResponse({
          handshaken: singleton?.handshaken === true,
          connecting: singleton?.connected === true,
          build: RELAY_BUILD,
          swStartedAt: SW_STARTED_AT,
        });
      }
    });
  }
  return singleton;
}

/**
 * 🔴 **把已经被回收的 service worker 重新拉起来的那条路。**
 *
 * 0828 实测踩到的形状：配对页显示「已连上」，宿主却等了 180 秒一个连接都没有。
 * 原因不是没连上 —— 是连上之后 SW 空闲 30 秒被回收，连接跟着没了，
 * 而排在 `setTimeout` 里的重连**也死在同一个 worker 里**。
 * 从那一刻起，除非用户手动动一下浏览器，这条通道永远不会自己回来。
 *
 * `chrome.alarms` 是少数几个能唤醒已回收 worker 的事件源。周期 30 秒（最小值）。
 * ⚠️ 监听器必须**在顶层同步注册**：MV3 的 worker 被唤醒时会重新执行整个模块，
 * 事件在那一轮就派发 —— 注册进任何 `await` 后面都可能错过它，而且零报错。
 */
function installKeepaliveAlarm(): void {
  if (!chrome.alarms) return;   // Safari 之类没有这套 API，静默跳过
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: ALARM_PERIOD_MINUTES });
  if (!alarmListenerInstalled) {
    alarmListenerInstalled = true;
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== ALARM_NAME) return;
      // 已经连着就什么都不做 —— 闹钟只负责「死了的复活」，不负责「活着的保活」。
      if (singleton?.connected) return;
      void singleton?.start();
    });
  }
}

/**
 * 🔴 **把「用户在动」变成重连触发器。** 这是 0907 那个问题的正面答案。
 *
 * 李博的原话：「当用户打开浏览器，如何能够快速建立链接？这里是否可以自动连接插件，
 * 主动唤醒机制？因为用户操作太快，插件还没有准备好，需要用户等一下的。」
 *
 * ── 先说一条查清楚了的边界：**宿主没有办法主动唤醒扩展** ────────────────────
 * 「App 那侧主动去连插件」这条路是不存在的，四个方向都走死了：
 *   · native messaging 只能扩展连原生程序，反向不行；
 *   · 宿主拿不到用户日常浏览器的调试端口（Chrome 136 起对默认 profile
 *     直接忽略 `--remote-debugging-port`）；
 *   · 宿主写文件让扩展轮询 —— worker 死了就没人轮询；
 *   · declarativeNetRequest 那套是声明式的，不唤醒 worker。
 * ⇒ 主动权只能在扩展这一侧，办法是**多挂几个能唤醒 worker 的事件源**。
 *
 * ── 挂了哪几个，各自能覆盖什么 ─────────────────────────────────────────────
 * | 事件源 | 什么时候发 | 覆盖的场景 |
 * |---|---|---|
 * | `runtime.onStartup` | 浏览器启动 | 用户开机后第一次打开浏览器 |
 * | 页面注入（`wakeContentScript.ts`） | 打开/刷新任何网页 | **最快的一条**，用户一上网就到 |
 * | `windows.onFocusChanged` | 切回浏览器窗口 | 他从别的软件切回来，正要动手 |
 * | `tabs.onActivated` | 切换标签 | 浏览器一直开着、只是在里面转 |
 * | `tabs.onUpdated`(loading) | 地址栏导航 | 同上，且不经过标签切换 |
 * | `alarms`（原有） | 每 30 秒 | 以上全都没发生时的兜底 |
 *
 * 🔴 **监听器必须在顶层同步注册**（同 `installKeepaliveAlarm` 那条）：
 * worker 被唤醒时会重新执行整个模块，唤醒它的那个事件**就在那一轮派发**。
 * 注册进任何 `await` 后面都可能错过它 —— 而且零报错，表现就是"偶尔要等很久"。
 *
 * ⚠️ 这些监听器的意义有**两层**，别只看到第二层：
 *   ① 注册这件事本身让这些事件成为 worker 的唤醒源（死了能复活）；
 *   ② 回调里的 `nudge()` 让活着但排在退避里的那一种立刻重试。
 *   ⇒ 所以哪怕回调体是空的，注册也不能省。
 */
let activityWakeInstalled = false;
function installUserActivityWake(): void {
  if (activityWakeInstalled || typeof chrome === 'undefined') return;
  activityWakeInstalled = true;
  const 叫 = (因为: string) => () => { try { singleton?.nudge(因为); } catch { /* 叫不动不许炸掉事件派发 */ } };

  try { chrome.runtime?.onStartup?.addListener(叫('浏览器启动')); } catch { /* 老浏览器没有就算了 */ }
  try { chrome.tabs?.onActivated?.addListener(叫('切标签')); } catch { /* 同上 */ }
  try {
    chrome.windows?.onFocusChanged?.addListener((winId) => {
      // 焦点离开浏览器时也会发一条（winId = WINDOW_ID_NONE），那一条不算"要用"。
      if (winId === chrome.windows.WINDOW_ID_NONE) return;
      叫('切回浏览器')();
    });
  } catch { /* 同上 */ }
  try {
    chrome.tabs?.onUpdated?.addListener((_id, info) => {
      // 只认"开始加载"。onUpdated 在一次导航里会发好几条（title / favicon / status），
      // 全接的话节流阀会被自己的噪音占满，真正的用户活动反而被挡在外面。
      if (info.status !== 'loading') return;
      叫('导航')();
    });
  } catch { /* 同上 */ }
}

/** 配对完成（拿到 token）之后调它，立刻连上，不用等退避计时。 */
export function restartBerrytraceRelay(): void {
  singleton?.stop();
  singleton = null;
  initBerrytraceRelay();
}
