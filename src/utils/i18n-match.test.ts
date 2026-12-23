import { describe, it, expect } from 'vitest';
import { getAvailableLanguages, matchLanguageTag } from './i18n';

const codes = getAvailableLanguages().map(lang => lang.code).filter(code => code !== '');

describe('matchLanguageTag', () => {
	it.each([
		['zh-CN', 'zh_CN'],
		['zh', 'zh_CN'],
		['zh-SG', 'zh_CN'],
		['zh-Hans-HK', 'zh_CN'],
		['zh_CN', 'zh_CN'],
		['zh-TW', 'zh_TW'],
		['zh-HK', 'zh_TW'],
		['zh-Hant', 'zh_TW'],
		['pt-BR', 'pt_BR'],
		['pt-PT', 'pt'],
		['en-US', 'en'],
		['de-AT', 'de'],
		['xx-YY', 'en'],
	])('%s → %s', (tag, expected) => {
		expect(matchLanguageTag(tag, codes)).toBe(expected);
	});
});
