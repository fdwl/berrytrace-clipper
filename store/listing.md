# 商店页面填写内容（中英文）

在 Partner Center 的 Store listings 里按语言分别粘贴。名称和短描述来自 zip 里的 manifest，不用填：

| | 中文（zh_CN） | 英文（en） |
|---|---|---|
| 名称 | 莓莓印记 | BerryTrace |
| 短描述 | 剪藏、高亮、标记网页，并让莓莓印记桌面客户端在这个浏览器里替你操作网页。需要先安装桌面客户端。 | Clip, highlight and annotate web pages, and let the BerryTrace desktop app work in this browser. Requires the desktop app. |

## 属性页（Properties）

- Category：Productivity
- Mature content：不勾
- Website URL：https://getdear.cn/
- Support contact：李博定一个对外能收到信的邮箱或页面

## 描述 · 中文（要求 250～10000 字符）

```
莓莓印记浏览器扩展把你正在看的网页和莓莓印记桌面客户端连起来。

使用前请注意：本扩展需要配合莓莓印记桌面客户端（Windows / macOS）使用，请先到 https://getdear.cn/ 下载安装。没有安装客户端时，剪藏、标记、侧栏对话和自动操作都无法完成。

你可以用它：

• 剪藏网页：把正文、选中的文字或高亮内容转成干净的 Markdown，保存到莓莓印记。
• 高亮与阅读：在网页上划线，或切换到没有干扰的阅读模式。
• 标记页面元素：点一下页面上的元素，写上备注，连同它的位置和内容一起发给 Agent，用来说明「这里要改」。
• 侧栏对话：在浏览器侧栏里直接和 Agent 对话，它知道你当前打开的是哪个网页。
• 让 Agent 替你操作网页：你允许连接后，可以让 Agent 在标签页里查资料、填表、取内容。操作期间浏览器会显示「正在调试此浏览器」的提示。
• 录制操作：在客户端里开始录制后，记录你在网页上的点击和输入，用来生成可以重复运行的流程。录制时页面上会一直显示工具条。

关于数据：网页内容只在你使用上述功能时，发给你这台电脑上的莓莓印记客户端。如果你在设置里填了自己的 AI 服务商和密钥并使用「解释器」，相关网页内容会发给该服务商。客户端必须先得到你的允许才能读取或操作标签页。扩展没有广告，也没有统计埋点。

本扩展基于开源项目 Obsidian Web Clipper（MIT 许可）修改而来，与 Obsidian 官方没有关联。
```

## 描述 · 英文

```
BerryTrace connects the web page you are viewing with the BerryTrace desktop app.

Before you install: this extension requires the BerryTrace desktop app for Windows or macOS, available at https://getdear.cn/. Without the desktop app, clipping, annotating, side panel chat and automation cannot be completed.

What you can do:

• Clip pages: turn an article, a selection or your highlights into clean Markdown and save it to BerryTrace.
• Highlight and read: mark text on any page, or switch to a distraction-free reader view.
• Annotate elements: click an element, add a note, and send it with its location and content to the agent.
• Chat in the side panel: talk to the agent next to the page. It knows which page you have open.
• Let the agent operate web pages: after you allow the connection, the agent can look things up, fill in forms and collect content in browser tabs. The browser shows a debugging notice while this happens.
• Record actions: when you start a recording in the desktop app, your clicks and input on web pages are captured to build a repeatable workflow. A toolbar stays visible while recording.

About your data: page content is sent to the BerryTrace app on your own computer only when you use these features. If you add your own AI provider and key in settings and use Interpreter, related page content is sent to that provider. The app must have your permission before it can read or operate your tabs. The extension has no ads and no analytics.

This extension is a modified version of the open source Obsidian Web Clipper (MIT License) and is not affiliated with Obsidian.
```

## 搜索词（最多 7 个，每个不超过 30 字符，合计不超过 21 个词）

- 中文：莓莓印记、网页剪藏、网页高亮、网页标注、AI 助手、网页自动化、Markdown
- 英文：berrytrace, web clipper, highlighter, web annotation, ai agent, browser automation, markdown

## 图片

| 用途 | 商店要求 | 文件 | 状态 |
|---|---|---|---|
| 扩展 logo | 必填，1:1，推荐 300×300，最小 128×128 | `assets/logo-300.png` | 已做（中英文共用） |
| 小磁贴 | 可选，440×280 | `assets/tile-small-440x280-zh.png`、`-en.png` | 已做 |
| 大磁贴 | 可选，1400×560 | `assets/tile-large-1400x560-zh.png`、`-en.png` | 已做 |
| 截图 | 可选，最多 6 张，1280×800 或 640×480 | 见下 | 见下 |

截图已有两张，是这个包在 Chromium 里跑出来的真实页面（内容是自己写的示例文章）：
`assets/screenshot-highlight-1280x800.png`、`assets/screenshot-reader-1280x800.png`。界面是中文，英文页面要用的话得在英文浏览器里另拍。

以下几张要连着真实客户端才能拍，还没有：
剪藏弹窗与保存结果、标记模式、侧栏对话、自动操作时的页面、录制工具条。拍的时候用公开网页，别拍到客户资料和账号。

## 审核备注（Notes for certification，用英文粘贴）

提交前把方括号里的内容补上。

```
This extension requires the BerryTrace desktop app (free download: https://getdear.cn/download/). It communicates only with that app over a WebSocket on 127.0.0.1.

Test account for the desktop app: [account] / [password]

How to test
1. Install and open the BerryTrace desktop app on Windows, then sign in with the test account.
2. Install the extension. A welcome page opens and explains what data is handled.
3. Pair: in the desktop app, start the browser connection. A page on http://127.0.0.1 opens in the browser. Click "允许" (Allow). The toolbar menu then shows that the app is connected.
4. Clip: open any public article, click the toolbar icon, choose "提取网页内容" (Clip page), then save.
5. Annotate: click the toolbar icon, choose "标记页面元素" (Annotate), click an element and add a note.
6. Side panel: click the toolbar icon and choose "Agent 对话框" (Agent chat).
7. Automation: in the desktop app, ask the agent to open a public page in the browser and read its title. The browser displays its debugging notice while the agent works.

Disconnect: click the toolbar icon and choose "断开" (Disconnect) in the status line at the top of the menu. The extension stays disconnected, also after a browser restart, until "重新连接" (Reconnect) is chosen in the same place or in the side panel.

Debugger permission: used only after pairing, to operate tabs on the user's request.

Code execution: all extension code is in the package. It does not download scripts from the internet. The paired desktop app on the same computer can ask the extension to evaluate a JavaScript expression in a tab (for example, to read a value from a page) as part of an automation task the user started.

The extension is a modified version of Obsidian Web Clipper (MIT). The license is included in the package.
```

其中第 3 步「在客户端里从哪里发起连接」的菜单名要照正式版界面补准，这一点没有在真机上核对。
