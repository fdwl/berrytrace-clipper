import { describe, it, expect } from 'vitest';
import { hostOpenUrl } from './ohosProtocolOpenBridge';

const ohos = 'Mozilla/5.0 (PC; OpenHarmony 6.0) AppleWebKit/537.36 ArkWeb/6.0';
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0';
const msg = { action: 'openObsidianUrl', url: 'berrytrace://new?file=a&clipboard' };

describe('鸿蒙经中继交链接', () => {
  it('只在鸿蒙上接手客户端链接', () => {
    expect(hostOpenUrl(msg, ohos)).toBe(msg.url);
    expect(hostOpenUrl(msg, mac)).toBeNull();
    expect(hostOpenUrl({ ...msg, url: 'https://a.cn' }, ohos)).toBeNull();
    expect(hostOpenUrl({ action: 'other', url: msg.url }, ohos)).toBeNull();
  });
});
