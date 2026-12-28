import { afterEach, describe, expect, it, vi } from 'vitest';
import { uuid } from './uuid';

afterEach(() => { vi.unstubAllGlobals(); });

describe('随机编号', () => {
  it('从局域网地址打开酒馆、浏览器没有 crypto.randomUUID 时，照样给出同样格式、不重复的编号', () => {
    const real = crypto;
    const format = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(uuid()).toMatch(format);
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a) });
    const made = Array.from({ length: 50 }, uuid);
    for (const id of made) expect(id).toMatch(format);
    expect(new Set(made).size).toBe(50);
  });

  it('需要编号的地方都用它，不直接用 crypto.randomUUID', () => {
    const files = Object.entries(import.meta.glob<string>('../**/*.{ts,vue}', { query: '?raw', import: 'default', eager: true }));
    const direct = files.filter(([file, source]) => !/\.test\.ts$|testSetup|testEnv|testDevice/.test(file) && /crypto\.randomUUID/.test(source)).map(([file]) => file);
    expect(direct).toEqual(['./uuid.ts']);
  });
});
