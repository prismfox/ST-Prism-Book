import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class El {}
class Input extends El {}
class TextArea extends El {}
class Select extends El {}
class Key {
  key: string; ctrlKey = false; altKey = false; shiftKey = false; metaKey = false; stopped = false;
  constructor(key: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>, private path: unknown[]) { this.key = key; Object.assign(this, mods); }
  composedPath() { return this.path; }
  stopPropagation() { this.stopped = true; }
}

/** 在宝书里按一个键,返回有没有被拦下(没拦就会传给酒馆) */
let press: (key: string, mods?: ConstructorParameters<typeof Key>[1], at?: unknown) => boolean;
let listeners: Array<(event: unknown) => void>;

beforeEach(async () => {
  for (const [name, value] of Object.entries({ HTMLElement: El, HTMLInputElement: Input, HTMLTextAreaElement: TextArea, HTMLSelectElement: Select, KeyboardEvent: Key })) vi.stubGlobal(name, value);
  const { guardEditableKeys } = await import('./keyboard');
  listeners = [];
  const root = { addEventListener: (_: string, fn: (event: unknown) => void) => { listeners.push(fn); } } as unknown as ShadowRoot;
  guardEditableKeys(root); guardEditableKeys(root);
  press = (key, mods = {}, at = new TextArea()) => { const event = new Key(key, mods, [at, new El()]); for (const fn of listeners) fn(event); return event.stopped; };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('宝书输入框里按的键不触发酒馆的快捷键', () => {
  it('同一个根只登记一次', () => { expect(listeners).toHaveLength(1); });

  it('Ctrl+Enter（酒馆：重新生成上一条）、Alt+Enter（酒馆：继续生成）拦下', () => {
    for (const at of [new TextArea(), new Input(), new Select()]) {
      expect(press('Enter', { ctrlKey: true }, at)).toBe(true);
      expect(press('Enter', { altKey: true }, at)).toBe(true);
      expect(press('Enter', { ctrlKey: true, altKey: true }, at)).toBe(true);
    }
  });

  it('方向键拦下，带修饰键的放行', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      expect(press(key)).toBe(true);
      expect(press(key, { ctrlKey: true })).toBe(false); expect(press(key, { shiftKey: true })).toBe(false);
    }
  });

  it('单独的 Enter、别的键，以及焦点不在输入框里时都不拦', () => {
    expect(press('Enter')).toBe(false); expect(press('Enter', { shiftKey: true })).toBe(false); expect(press('Escape')).toBe(false); expect(press('a', { ctrlKey: true })).toBe(false);
    expect(press('Enter', { ctrlKey: true }, new El())).toBe(false); expect(press('ArrowLeft', {}, new El())).toBe(false);
  });
});
