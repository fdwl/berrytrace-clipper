# 上架 Microsoft Edge 加载项商店

| 文件 | 用途 |
|---|---|
| `berrytrace-edge-<版本>.zip` | 提交用的包 |
| `build-edge-package.mjs` | 重新出包：`BT_LOWMEM=1 npm run build:chrome && node store/build-edge-package.mjs` |
| `listing.md` | 商店文案、图片清单、审核备注 |
| `permissions.md` | 权限理由、远程代码、数据用途 |
| `privacy-policy.html` | 隐私政策草稿（未发布） |
| `assets/` | 图标、磁贴、截图 |

## 李博要做的

1. **定账号类型并注册**（免费）：<https://partner.microsoft.com/dashboard/microsoftedge/public/login>。
   用个人微软账号或 GitHub 登录，工作或学校账号不行。国家/地区和账号类型注册后不能改。
   公司账号要验证，几天到几周，可能要执照并接电话；个人账号快，但不能转成公司账号。
   以后要以公司名义展示就直接注册公司账号。[说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/create-dev-account)
2. **定隐私政策**：填好 `privacy-policy.html` 里的【】，放到一个公开网址。官网现在的 `/privacy` 返回的是官网通用页面，不是隐私政策。
3. **准备客户端测试账号**，填进 `listing.md` 的审核备注。
4. 在 Partner Center 新建扩展，上传 zip。
5. Availability：选 Public，市场保持全部。
6. Properties 照 `listing.md`，Privacy 照 `permissions.md`。
7. Store listings：中英文各填一遍描述、搜索词，上传图片。
8. 粘贴审核备注，点 Publish。官方说审核最长 7 个工作日。[说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)
9. 上架后把商店里的扩展 ID（32 位字母）发给 Agent，做下一节的宿主改动。

以后每次提交，先把 `package.json` 和 `src/manifest.chrome.json` 的版本前三段升一位。商店包不带第 4 段。

**提交前还要处理风险 1、5、6**：1 要先定商店版带不带脚本执行，5 要在官网补帮助页，6 要确认域名归属。

## 拿到商店 ID 后，宿主（berrytrace_app）改哪里

登记外部安装：[微软说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/alternate-distribution-options)

- Windows：注册表 `HKLM\Software\Wow6432Node\Microsoft\Edge\Extensions\<ID>`（32 位系统去掉 `Wow6432Node`），
  值 `update_url` = `https://edge.microsoft.com/extensionwebstorebase/v1/crx`。
- macOS：`~/Library/Application Support/Microsoft Edge/External Extensions/<ID>.json`，
  内容 `{"external_update_url":"https://edge.microsoft.com/extensionwebstorebase/v1/crx"}`。

| 位置 | 要改什么 |
|---|---|
| `electron/native/desktop/extension-installer.ts` | 加「登记商店 ID」这一种安装方式。现在只有放目录、加载已解压的扩展 |
| `electron/native/desktop/browsers.ts:298`、`:317`、`:357` | 判断「装没装」只认扩展目录的路径，商店装的会被判成没装，接着又装一份。要加上按商店 ID 认 |
| `electron/plugins/automation-ipc.ts:491` 起 | 自动升级会下载 zip 并重载。商店版由 Edge 更新，要跳过 |
| `electron/plugins/automation-ipc.ts:628` 起的安装入口 | Edge 先走商店，失败再走现在的办法。原来装过的那一份要先移除，避免两份同时连 |
| `electron/services/browser-extension-relay.ts:494` | 不用改：来源校验接受任意扩展 ID |

两件事要先定：

- 安装包是按用户安装的（`electron-builder.yml:344` `perMachine: false`），写 `HKLM` 需要管理员权限，会弹系统授权框。微软文档只写了 `HKLM`，`HKCU` 行不行没有验证。
- 商店版里没有 `pairing.json`，装好后要用户在配对页点一次「允许」。要做到不用点，得另做本机消息程序，并把 `nativeMessaging` 权限加回来。

## 查证结果（2026-12-23）

- **国内能打开 Edge 商店，也能下载扩展**：在 getdear.cn 服务器（出口在中国大陆）上实测，商店首页返回 200；下载一个 1.7 MB 的在架扩展返回 200，用时 2.4 秒，下载节点是国内 IP。这是机房网络，客户店里的网络没有测。
- **Partner Center 在那台服务器上打不开**（安全连接建立失败，试了两次）；同一台服务器能打开微软登录页。李博的网络可能也需要换线路，没有验证。
- **Edge 109（Win7）能不能从商店装：没有查到官方说法，也没有在 Win7 真机上测。** 只测到一点：带版本号 109 请求下载接口，三个在架扩展都照常返回，和版本号 143 的结果一样，说明下载接口不按版本拦。商店网页在 109 上能不能点「获取」、装上后能不能用，要在 Win7 机器上试。
- 远程代码与 `userScripts`：没有查到 Edge 对 `userScripts` 或 `debugger` 的专门审核口径。

## 扩展现在的行为

- **断开与重新连接**：点工具栏图标，菜单上方状态行有「断开」，断开后变成「重新连接」；侧栏对话里也有「重新连接」。
  默认是连接。断开后重启浏览器也不会自己连回，配对信息保留，重新连接不用再配对。
  剪藏走 `berrytrace://` 链接，不走这条连接，断开后仍会打开客户端。
- **图标**：设置、高亮、阅读模式用莓莓印记的标记。出包脚本发现原版宝石图形会报错。
  设置里各 AI 服务商的图标保留，只用来标明用户选的是哪一家。
- **语言**：没手动选过语言时跟随浏览器；中文浏览器默认中文，繁体地区默认繁体。手动选过的以选择为准。

## 风险

1. **远程代码（最大）**：客户端能发 JavaScript 让扩展执行，审核员可能按「MV3 不允许远程代码」拒绝。见 `permissions.md`。
2. **权限很重**：`debugger` 加全站权限，审核可能更慢或要求补充说明。
3. **审核员要能跑起来**：离了桌面客户端大部分功能不能用，没有测试账号和步骤很可能被退回。
4. **单一用途**：剪藏、标记、对话、自动化、录制放在一个扩展里，可能被认为用途过多。
5. **界面里的帮助链接没有真实页面**：指向 `getdear.cn/help/...`，官网返回的是通用页面。政策 1.1.3 查坏链接，提交前要补帮助页。
6. **解释器发给 AI 服务商的来源网址是 `berrytrace.com`**，不是官网 `getdear.cn`。先确认这个域名是不是自己的。
7. **来源是 Obsidian Web Clipper 改名版**：许可允许，包里已附许可和说明；商店里有原版，可能被问是否近似。

政策原文：<https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies>
