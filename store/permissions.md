# 隐私页填写内容（Partner Center → Privacy）

依据是本分支的源码（1.7.11）。权限或数据流改了，这一页要跟着改。

## 单一用途（Single purpose）

- 英文（粘贴用）：Connect the browser to the BerryTrace desktop app, so users can send web page content to the app and let the app's agent work on web pages at their request.
- 中文：把浏览器和莓莓印记桌面客户端连起来，让用户把网页内容交给客户端，并让客户端里的 Agent 按用户要求操作网页。

## 逐条权限理由（英文粘贴，中文给自己看）

| 权限 | 粘贴用的英文 | 中文说明 | 代码 |
|---|---|---|---|
| `debugger` | Lets the paired BerryTrace desktop app operate tabs through the DevTools Protocol: open pages, click, type, read content and take screenshots, for tasks the user starts. Ordinary page scripts cannot produce trusted input or handle dialogs, file choosers and cross-origin frames. It is used only after the user has allowed the connection, and the browser shows its debugging notice while attached. | 自动操作网页的核心能力。没配对不会用，用的时候浏览器有提示条 | `src/relay/relayConnection.ts` |
| `<all_urls>`（全站） | Users can clip, highlight, annotate, record or automate any page they choose, so the sites cannot be listed in advance. It is also required for capturing the visible tab and for loading article resources in reader view. When none of these features is in use, the content scripts do not send page content anywhere. | 用户可能在任何网站上用，事先列不出名单 | `src/content.ts`、`src/relay/` |
| `activeTab` | Acts on the current tab when the user clicks the toolbar icon or uses a shortcut. | 点图标、按快捷键时操作当前页 | `src/background.ts` |
| `scripting` | Injects the packaged clipper, annotation and page tool scripts into a tab, and evaluates expressions requested by the paired desktop app during an automation task. | 注入包内脚本；执行客户端在任务里要求的表达式 | `src/relay/pageEval.ts` |
| `storage` | Stores settings, templates, highlights, clipping history and the local pairing token. | 存设置、模板、高亮、历史、配对口令 | `src/utils/storage-utils.ts` |
| `sidePanel` | Shows the clipper and the BerryTrace chat beside the page. | 侧栏剪藏和对话 | `src/relay/agentPanelPage.ts` |
| `contextMenus` | Adds clipping, highlighting and side panel commands to the right-click menu. | 右键菜单 | `src/background.ts` |
| `clipboardWrite` | Copies clipped or annotated content to the clipboard. | 剪藏和标记内容写进剪贴板，只写不读 | `src/relay/annotate/` |
| `alarms` | Wakes the service worker periodically to restore the local connection to the desktop app. | 后台被浏览器回收后恢复本机连接 | `src/relay/berrytraceRelay.ts` |
| `offscreen` | Creates a hidden document to convert HTML to Markdown, because a service worker has no DOM. | 后台没有 DOM，转 Markdown 要用隐藏页 | `src/relay/offscreenMarkdown.ts` |
| `declarativeNetRequest` | Session rules that set the Referer or Origin header on the extension's own YouTube embed and transcript requests in reader view. It does not block or record traffic. | 只改阅读模式里 YouTube 请求的头 | `src/background.ts` |
| `tabs`（可选） | Optional. Reads tab titles and addresses so the user can choose which tab to work with. | 可选权限 | manifest |

打包脚本已经去掉的权限：

- `commands`：不是权限名，快捷键不靠它。
- `nativeMessaging`：没有对应的本机程序，留着就是「预留权限」，违反政策 1.6。以后做免点击配对时再加回来，并补理由。
- `userScripts`：去掉以后，禁止 eval 的网站（例如内容安全策略较严的站点）上，`pageEval` 会返回「页面禁了 eval」，拿不到结果。其他自动操作走 `debugger`，不受影响。
  要保留就用 `--keep-user-scripts` 重新打包，并填这条理由：
  `Used only as a fallback to evaluate expressions requested by the paired desktop app on pages whose content security policy blocks evaluation. The user must also turn on "Allow user scripts" for this extension.`
  Edge 商店里有带这个权限的 MV3 扩展在架（Tampermonkey，2026-12-23 查商店接口所见），所以它本身不是禁区。

## 远程代码（Are you using remote code?）

🔴 **这是最可能被拒的一条，要如实填。** 微软的说明是 MV3 扩展不允许远程代码。

实际情况：扩展的全部代码都在包里，不从互联网下载脚本。但配对后，**本机客户端**可以发一段 JavaScript 字符串过来，由扩展在网页里执行（`pageEval.ts`，走 `scripting` + `eval`）；`debugger` 协议也能执行表达式。审核员可能把这算作远程代码。

如实选「Yes」，理由粘贴下面这段。选「No」和代码实际行为对不上，不要为了过审选它。

`The extension does not download or run scripts from the internet. The BerryTrace desktop app on the same computer, after the user allows the connection, can send a JavaScript expression to be evaluated in a tab as part of an automation task the user started.`

选「Yes」有可能直接被拒。
彻底消除这个风险的办法是让商店版不带 `pageEval`，改成固定的几种读取操作，这属于改连接逻辑，本次没有做。

失效条件：`git grep -n runPageEval -- src/relay` 零命中时，删掉这一节并改填「No」。

## 数据用途（Data usage）

建议勾选（按代码里实际会碰到的数据，宁可多勾）：

| 类别 | 勾 | 原因 |
|---|---|---|
| Website content | 是 | 剪藏、标记、截图、自动操作会读网页内容 |
| Web history | 是 | 会读标签页的网址和标题，剪藏历史里也存网址 |
| User activity | 是 | 录制时记录点击、滚动和输入结果 |
| Authentication information | 是 | 存用户自己填的 AI 密钥和本机配对口令。录制不读密码框 |
| Personally identifiable information | 是 | 不专门收集，但网页正文、非密码输入框里可能带有 |
| Personal communications | 是 | 不专门收集，但用户可能在邮件、聊天网页上使用 |
| Health / Financial / Location | 是否勾由李博定 | 不专门收集，只有用户恰好在这类网页上使用时才会经过 |

三条声明（不出售给第三方、不用于单一用途以外、不用于信用评估或放贷）：扩展的代码里没有这些行为。
数据到了客户端之后怎么用，由客户端的隐私政策负责，李博勾选前要确认客户端和服务器也符合。

## 隐私政策网址

必填，要公开可访问。草稿是 `privacy-policy.html`，还没有发布。
