// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

let uiLanguage = 'zh-CN';
vi.mock('./browser-polyfill', () => ({
	default: {
		i18n: { getUILanguage: () => uiLanguage, getMessage: () => '' },
		runtime: { sendMessage: async () => undefined, onMessage: { addListener: () => undefined } },
		storage: { onChanged: { addListener: () => undefined }, local: { get: async () => ({}), set: async () => undefined }, sync: { get: async () => ({}), set: async () => undefined } }
	}
}));

import { createHighlighterMenu, refreshHighlighterMenu } from './highlighter';
import { initializeI18n } from './i18n';

const menuText = () => document.querySelector('.obsidian-highlighter-menu')?.textContent?.trim();

describe('highlighter menu language', () => {
	afterEach(() => { document.body.replaceChildren(); });

	it('redraws an already open menu in the browser language', async () => {
		uiLanguage = 'en-US';
		await initializeI18n();
		createHighlighterMenu();
		expect(menuText()).toBe('Select elements to highlight');

		uiLanguage = 'zh-CN';
		await initializeI18n();
		refreshHighlighterMenu();
		expect(menuText()).toBe('点选要高亮的内容');
	});

	it('does not open a menu that is closed', () => {
		refreshHighlighterMenu();
		expect(menuText()).toBeUndefined();
	});
});
