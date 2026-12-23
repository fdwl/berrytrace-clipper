#!/usr/bin/env node
/**
 * 把 `npm run build:chrome` 的产物 dist/ 加工成可以提交 Microsoft Edge 加载项商店的 zip。
 *
 *   BT_LOWMEM=1 npm run build:chrome
 *   node store/build-edge-package.mjs            # 产出 store/berrytrace-edge-<版本>.zip
 *   node store/build-edge-package.mjs --keep-user-scripts   # 保留 userScripts 权限（见 permissions.md）
 *
 * 只读 dist/，不改它；App 自己安装的那份包不经过这里，行为不变。
 * 每一处改写都要求原文恰好出现一次，对不上就报错退出：上游改了页面时要当场知道，不能静默漏改。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const storeDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(storeDir, '..');
const require = createRequire(path.join(root, 'package.json'));
const yazl = require('yazl');

const keepUserScripts = process.argv.includes('--keep-user-scripts');
const dist = path.join(root, 'dist');
if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
	console.error('没有 dist/manifest.json，先跑 BT_LOWMEM=1 npm run build:chrome');
	process.exit(1);
}

const STORE_LOCALES = ['en', 'zh_CN'];
const STORE_TEXT = {
	en: {
		storeName: 'BerryTrace',
		storeDescription: 'Clip, highlight and annotate web pages, and let the BerryTrace desktop app work in this browser. Requires the desktop app.',
		commandAnnotate: 'Annotate page elements and send them to the BerryTrace desktop app',
	},
	zh_CN: {
		storeName: '莓莓印记',
		storeDescription: '剪藏、高亮、标记网页，并让莓莓印记桌面客户端在这个浏览器里替你操作网页。需要先安装桌面客户端。',
		commandAnnotate: '标记页面元素，发给莓莓印记桌面客户端',
	},
};

// 商店包允许出现的权限，每一条在 permissions.md 里都有理由。源码加了新权限时这里会报错：先补理由，再加进来。
const EXPLAINED_PERMISSIONS = new Set([
	'activeTab', 'clipboardWrite', 'contextMenus', 'sidePanel', 'storage', 'scripting', 'alarms', 'declarativeNetRequest', 'debugger', 'offscreen',
	...(keepUserScripts ? ['userScripts'] : []),
	'tabs',
]);

const DROPPED_PERMISSIONS = [
	'commands', // 不是权限名，写了只会得到一条「未知权限」警告
	'nativeMessaging', // 本版没有对应的本机程序，属于预留权限（政策 1.6）
	...(keepUserScripts ? [] : ['userScripts']),
];

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-package-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));
fs.cpSync(dist, work, { recursive: true, filter: (source) => !source.endsWith('.ts') });

const read = (file) => fs.readFileSync(path.join(work, file), 'utf8');
const write = (file, text) => fs.writeFileSync(path.join(work, file), text);

function replaceOnce(file, from, to) {
	const text = read(file);
	const count = typeof from === 'string' ? text.split(from).length - 1 : (text.match(new RegExp(from.source, from.flags + 'g')) || []).length;
	if (count !== 1) throw new Error(`${file}：要改的原文出现了 ${count} 次，应该恰好 1 次：${from}`);
	write(file, text.replace(from, () => to));
}

// ---------- manifest ----------
const manifest = JSON.parse(read('manifest.json'));
delete manifest.key;
delete manifest.update_url;
manifest.name = '__MSG_storeName__';
manifest.description = '__MSG_storeDescription__';
manifest.default_locale = 'en';
// 构建时第 4 段是内容哈希，不单调；商店要求每次提交都更大，所以只留手工升的前三段。
manifest.version = manifest.version.split('.').slice(0, 3).join('.');
manifest.permissions = manifest.permissions.filter((name) => !DROPPED_PERMISSIONS.includes(name));
manifest.host_permissions = ['<all_urls>'];
manifest.commands.toggle_annotate.description = '__MSG_commandAnnotate__';
write('manifest.json', JSON.stringify(manifest, null, '\t'));

// ---------- 语言：商店按 _locales 目录要求每种语言都写文案，只留中英 ----------
for (const locale of fs.readdirSync(path.join(work, '_locales'))) {
	if (!STORE_LOCALES.includes(locale)) fs.rmSync(path.join(work, '_locales', locale), { recursive: true });
}
for (const locale of STORE_LOCALES) {
	const file = `_locales/${locale}/messages.json`;
	const messages = JSON.parse(read(file));
	for (const [key, message] of Object.entries(STORE_TEXT[locale])) messages[key] = { message };
	write(file, JSON.stringify(messages, null, '\t'));
}

// ---------- 菜单：商店安装的扩展只能由商店更新（政策 1.2.4） ----------
replaceOnce('menu.html', '</style>', '\t#upd { display: none !important; }\n\t\t</style>');

// ---------- 设置页：去掉上游扩展的评分入口和更新日志 ----------
replaceOnce('settings.html', '</head>', '<style>#rate-extension, #changelog-link { display: none !important; }</style></head>');
let settingsScript = read('settings.js');
const upstreamStores = /https:\/\/(?:chromewebstore\.google\.com|addons\.mozilla\.org|apps\.apple\.com|microsoftedge\.microsoft\.com)\/[^"'`\s]+/g;
const upstreamCount = (settingsScript.match(upstreamStores) || []).length;
if (upstreamCount !== 4) throw new Error(`settings.js：上游商店链接有 ${upstreamCount} 个，应该是 4 个`);
write('settings.js', settingsScript.replace(upstreamStores, 'https://getdear.cn/'));

// ---------- 解释器请求头：发给 AI 服务商的应用名还是上游的名字，换成我们自己的 ----------
const upstreamAppTitle = '"X-Title":"Obsidian Web Clipper"';
const popupScript = read('popup.js');
if (!popupScript.includes(upstreamAppTitle)) throw new Error('popup.js：没找到上游应用名请求头，确认上游改法后再调整这一步');
write('popup.js', popupScript.replaceAll(upstreamAppTitle, '"X-Title":"BerryTrace"'));

// ---------- 欢迎页：说清楚还没配对，并在安装时告知数据处理（政策 1.5.1） ----------
replaceOnce('welcome.html', '现在这个浏览器已经和莓莓印记打通了。', '还差一步：安装并打开莓莓印记桌面客户端，再允许它连接这个浏览器。');
replaceOnce(
	'welcome.html',
	/<footer class="welcome-footer small">/,
	`<section class="welcome-steps" id="data-notice">
			<h2>这个扩展会处理哪些数据 / Data this extension handles</h2>
			<ul class="small text-muted">
				<li>你剪藏、标记、截图、录制，或让客户端替你操作网页时，相关网页的网址、标题、内容、截图和操作会发给<strong>你这台电脑上的</strong>莓莓印记客户端。没有允许连接之前，客户端不能读取或操作你的标签页。</li>
				<li>打开侧栏对话时，当前标签页的网址和标题会交给侧栏里的莓莓印记对话页，随你的消息一起告诉 Agent。</li>
				<li>你在设置里自己填了 AI 服务商和密钥并运行「解释器」时，网页内容会直接发给你选的那家服务商。</li>
				<li>剪藏历史和高亮只存在这个浏览器里。设置和模板（包括你填的 AI 密钥）存在浏览器的扩展同步存储里：你开了浏览器同步时，会随你的浏览器账号同步。</li>
				<li>When you clip, annotate, capture, record, or let the desktop app operate a page, that page's address, title, content, screenshots and actions are sent to the BerryTrace app on this computer. If you set up your own AI provider and run Interpreter, page content goes directly to that provider. When the side panel is open, the current tab's address and title are given to the BerryTrace chat page shown there. History and highlights stay in this browser; settings and templates, including any AI key you enter, use the browser's extension sync storage and follow your browser account if sync is on.</li>
			</ul>
		</section>

		<footer class="welcome-footer small">`,
);

// ---------- 第三方许可：中继代码来自 Playwright（Apache-2.0），发行时要附许可全文 ----------
const apache = fs.readFileSync(path.join(root, 'node_modules/typescript/LICENSE.txt'), 'utf8');
if (!apache.includes('Apache License')) throw new Error('取到的不是 Apache-2.0 许可全文');
write(
	'THIRD_PARTY_NOTICES.txt',
	`This extension is a modified version of Obsidian Web Clipper (MIT, see LICENSE).\n` +
		`It is not affiliated with or endorsed by Obsidian.\n\n` +
		`The browser relay contains modified code from Microsoft Playwright, Copyright (c) Microsoft Corporation,\n` +
		`licensed under the Apache License, Version 2.0:\n\n${apache}`,
);

// ---------- 自检：看最终内容，不看上面改没改 ----------
const files = fs
	.readdirSync(work, { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile())
	.map((entry) => path.relative(work, path.join(entry.parentPath ?? entry.path, entry.name)).split(path.sep).join('/'))
	.sort();
const final = JSON.parse(read('manifest.json'));
const problems = [];
for (const field of ['key', 'update_url']) if (field in final) problems.push(`manifest 里还有 ${field}`);
for (const name of DROPPED_PERMISSIONS) if (final.permissions.includes(name)) problems.push(`权限里还有 ${name}`);
for (const name of [...final.permissions, ...(final.optional_permissions ?? [])]) if (!EXPLAINED_PERMISSIONS.has(name)) problems.push(`权限 ${name} 在 permissions.md 里没有理由`);
if (!/^\d+\.\d+\.\d+$/.test(final.version)) problems.push(`版本号不是三段：${final.version}`);
if (files.includes('pairing.json')) problems.push('包里带了 pairing.json（配对口令）');
for (const file of files) if (/\.(map|pem|crx)$/.test(file)) problems.push(`不该进包：${file}`);
// 上游 Obsidian 宝石图标的路径开头。合并上游代码可能把它带回来（政策：不得使用他人商标）。
for (const file of files) if (/\.(html|js|css|svg)$/.test(file) && read(file).includes('M94.82 149.44')) problems.push(`${file} 里还有 Obsidian 图标`);
// 上游商店页的地址。带回来就会把用户引到原版扩展。
for (const file of files) if (/\.(html|js)$/.test(file) && /obsidian-web-clipper|web-clipper-obsidian/.test(read(file))) problems.push(`${file} 里还有上游扩展的商店地址或文件名`);
const manifestText = read('manifest.json');
for (const locale of STORE_LOCALES) {
	const messages = JSON.parse(read(`_locales/${locale}/messages.json`));
	for (const [, key] of manifestText.matchAll(/__MSG_(\w+)__/g)) if (!messages[key]?.message) problems.push(`${locale} 缺文案 ${key}`);
	if (messages.storeDescription.message.length > 132) problems.push(`${locale} 的 description 超过 132 字符`);
	if (/chrome/i.test(messages.storeName.message + messages.storeDescription.message)) problems.push(`${locale} 名称或描述里提到了 Chrome`);
}
const referenced = [
	final.background.service_worker,
	final.action.default_popup,
	final.side_panel?.default_path,
	final.options_ui?.page,
	...Object.values(final.icons),
	...final.content_scripts.flatMap((script) => [...(script.js ?? []), ...(script.css ?? [])]),
	...(final.web_accessible_resources ?? []).flatMap((group) => group.resources),
].filter((file) => file && !file.includes('*'));
for (const file of referenced) if (!files.includes(file)) problems.push(`manifest 引用了不存在的文件：${file}`);
for (const page of files.filter((file) => file.endsWith('.html'))) {
	for (const [, target] of read(page).matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^":?#]+)"/g)) {
		if (!files.includes(path.posix.normalize(target.replace(/^\//, '')))) problems.push(`${page} 引用了不存在的文件：${target}`);
	}
}
if (problems.length) {
	console.error(`自检没过：\n- ${problems.join('\n- ')}`);
	process.exit(1);
}

// ---------- 打包：manifest.json 在 zip 根；时间戳固定，同样的内容得到同样的包 ----------
const output = path.join(storeDir, `berrytrace-edge-${final.version}.zip`);
const zip = new yazl.ZipFile();
for (const file of files) zip.addBuffer(fs.readFileSync(path.join(work, file)), file, { mtime: new Date('2026-01-01T00:00:00Z') });
zip.end();
await new Promise((resolve, reject) => zip.outputStream.pipe(fs.createWriteStream(output)).on('close', resolve).on('error', reject));
console.log(`${output}\n${files.length} 个文件，${(fs.statSync(output).size / 1024 / 1024).toFixed(2)} MB\n权限：${final.permissions.join(', ')}`);
