// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast, type Rgb, type Rgba } from '@/state/stTheme';
import { DEFAULT_READ_SIZE, READ_SIZES, THEMES } from '@/state/ui';

/*
 * 配色和流畅度的底线：
 *   四套固定主题里，字落在纸、成组的面、浅底按钮、提示条上都看得清（跟随 ST 的见 state/stTheme.test.ts）；
 *   样式里没有逐帧重算的效果（毛玻璃、模糊、遮罩），滚动和切页才不掉帧。
 */
const css = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');
const block = (selector: string) => { const at = css.indexOf(`${selector} {`); expect(at, `theme.css 里没有 ${selector}`).toBeGreaterThan(-1); return css.slice(at, css.indexOf('\n}', at)); };
const tokens = (text: string) => Object.fromEntries([...text.matchAll(/--bbs-([a-z0-9-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const light = tokens(css.slice(css.indexOf('/* —— 浅底'), css.indexOf('/* —— 深底')));
const dark = tokens(block(".bbs-root[data-tone='dark']"));

const parse = (v: string): Rgba => {
  if (v[0] === '#') return [...[1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16)), 1] as Rgba;
  const n = v.match(/[\d.]+/g)!.map(Number);
  return [n[0], n[1], n[2], n[3] ?? 1];
};
const over = (c: Rgba, below: Rgb): Rgb => [0, 1, 2].map(i => c[i] * c[3] + below[i] * (1 - c[3])) as Rgb;

const fixed = THEMES.filter(t => t.tone !== 'host');

describe('固定主题的文字对比度', () => {
  it('除了跟随 ST，其余四套都在', () => {
    expect(fixed.map(t => t.value)).toEqual(['day', 'night', 'pastel', 'green']);
  });
  it.each(fixed)('$label', ({ value: id, tone }) => {
    const all: Record<string, string> = { ...light, ...(tone === 'dark' ? dark : {}), ...tokens(block(`.bbs-root[data-theme='${id}']`)) };
    const color = (name: string): Rgba => { const v = all[name], alias = /^var\(--bbs-([a-z0-9-]+)\)$/.exec(v); return alias ? color(alias[1]) : parse(v); };
    const paper = all.paper.split(',').map(Number) as Rgb, on = (name: string, below: Rgb) => over(color(name), below), read = (name: string, ground: Rgb) => contrast(on(name, ground), ground);
    const faces: [string, Rgb][] = [['纸', paper], ['成组的面', on('surface', paper)]];
    for (const [where, face] of faces) {
      const expectClear = (names: string[], ground: Rgb, what: string) => { for (const name of names) expect(read(name, ground), `${name} 在${where}${what}`).toBeGreaterThanOrEqual(4.5); };
      expectClear(['ink', 'ink-soft', 'ink-muted', 'accent', 'warning', 'danger'], face, '上');
      expectClear(['ink', 'ink-soft', 'ink-muted', 'accent', 'danger'], on('tint', face), '的浅底按钮上');
      expectClear(['ink'], on('tint-2', face), '的按下、选中底上');
      expectClear(['ink', 'accent'], on('accent-soft', face), '的浅强调底上');
      expectClear(['ink-soft', 'warning'], on('warning-soft', face), '的提醒底上');
      expectClear(['ink-soft', 'danger'], on('danger-soft', face), '的危险底上');
    }
    expect(read('ink-soft', on('surface-2', paper)), '普通提示条').toBeGreaterThanOrEqual(4.5);
    const fill = on('fill', paper);
    expect(contrast(on('accent-ink', fill), fill), '主按钮上的字').toBeGreaterThanOrEqual(4.5);
  });
});

describe('流畅度：样式里不放逐帧重算的效果', () => {
  const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
  const sources = [
    ...Object.entries(import.meta.glob<string>('../**/*.vue', { query: '?raw', import: 'default', eager: true }))
      .map(([file, source]) => ({ file, css: bare([...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n')) })),
    ...['./base.css', './theme.css', '../pages/settings/settings.css', '../components/floor/editForm.css'].map(file => ({ file, css: bare(readFileSync(new URL(file, import.meta.url), 'utf8')) })),
  ];
  it('没有毛玻璃、模糊、遮罩', () => {
    expect(sources.length).toBeGreaterThan(60);
    expect(sources.filter(s => /backdrop-filter|filter:(?!\s*(?:var\(--bbs-orb-shadow\)|none))|[;{]\s*(?:-webkit-)?mask(?:-image)?\s*:/.test(s.css)).map(s => s.file)).toEqual([]);
  });
  it('单独成层的只有滚动区、题头的景和顶部的渐隐', () => {
    expect(sources.filter(s => /will-change/.test(s.css)).map(s => s.file).sort()).toEqual(['../App.vue', '../components/PrismScene.vue', './base.css']);
  });
  it('颜色都取自主题，组件里不写死', () => {
    // 题头的景和光带是画面，不算界面配色；开关和滑块的圆点是白的，投影是黑的，深浅主题里都一样
    const own = sources.filter(s => !/theme\.css$|PrismScene\.vue$|LightBand\.vue$/.test(s.file)).flatMap(s => (s.css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? []).filter(c => !/^#fff$|^rgba\(0,0,0,\.\d+\)$|var\(--bbs-paper\)/.test(c)).map(c => `${s.file} ${c}`));
    expect(own).toEqual([]);
  });
});

/*
 * 阅读字号（设置 → 基本设置）：长文字的字号 = 这种宽度下原本的数 + 这一档加减的量。
 * 不去动它时要和没有这一项时一模一样，所以这里把「原本的数」按 1.5.4 写死，再照样式里的式子算一遍。
 */
describe('阅读字号', () => {
  const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
  const theme = bare(css);
  const vue = Object.entries(import.meta.glob<string>('../**/*.vue', { query: '?raw', import: 'default', eager: true }));
  const number = (value: string | undefined, unit = '') => {
    expect(value ?? '', `应是带 ${unit || '无'} 单位的数`).toMatch(new RegExp(`^-?(\\d+|\\d*\\.\\d+)${unit}$`));
    return parseFloat(value!);
  };

  const root = tokens(block('.bbs-root'));
  /** 某个断点里 .bbs-root 改掉的变量 */
  const at = (query: string) => {
    const found = new RegExp(`@media ${query.replace(/[()]/g, '\\$&')} \\{\\s*\\.bbs-root \\{([^}]*)\\}`).exec(theme);
    expect(found, `theme.css 里没有 @media ${query}`).not.toBeNull();
    return tokens(found![1]);
  };
  const widths = [
    { name: '电脑和手机', base: root },
    { name: '平板竖放和差不多宽的窗口', base: { ...root, ...at('(min-width: 641px) and (max-width: 1100px)') } },
    { name: '平板横放', base: { ...root, ...at('(min-width: 1101px) and (pointer: coarse)') } },
  ];
  /** 某一档的规则；没写规则时为 null */
  const level = (size: string) => {
    const found = new RegExp(`\\.bbs-root\\[data-read-size='${size}'\\] \\{([^}]*)\\}`).exec(theme);
    return found ? tokens(found[1]) : null;
  };
  /** 照 theme.css 里的式子，算出某种宽度、某一档的两个字号和行距 */
  const sizes = (base: Record<string, string>, size: string) => {
    const all = { ...base, ...(level(size) ?? {}) };
    const shift = number(all['read-shift'], 'px');
    return {
      read: Math.max(12, number(all['read-base'], 'px') + shift),
      read2: Math.max(12, number(all['read-2-base'], 'px') + shift),
      lh: Math.round((number(all['read-lh-base']) + number(all['read-lh-shift'])) * 100) / 100,
    };
  };
  const order = READ_SIZES.map(s => s.value as string);

  it('三个变量只在一处定义，按「原本的数 + 加减的量」算，最小 12px；断点里改的是原本的数', () => {
    expect(root.read).toBe('max(12px, var(--bbs-read-base) + var(--bbs-read-shift))');
    expect(root['read-2']).toBe('max(12px, var(--bbs-read-2-base) + var(--bbs-read-shift))');
    expect(root['read-lh']).toBe('calc(var(--bbs-read-lh-base) + var(--bbs-read-lh-shift))');
    // 字号的加减量要带单位才能和字号相加，行距的不带
    expect(root['read-shift']).toBe('0px');
    expect(root['read-lh-shift']).toBe('0');
    for (const name of ['read', 'read-2', 'read-lh']) expect(theme.match(new RegExp(`--bbs-${name}:`, 'g')), `--bbs-${name}`).toHaveLength(1);
  });

  it('默认档不写规则：各种宽度下和原来一样', () => {
    expect(order).toContain(DEFAULT_READ_SIZE);
    expect(level(DEFAULT_READ_SIZE)).toBeNull();
    expect(widths.map(w => sizes(w.base, DEFAULT_READ_SIZE))).toEqual([
      { read: 17, read2: 16, lh: 1.9 },
      { read: 15, read2: 15, lh: 1.8 },
      { read: 16, read2: 16, lh: 1.85 },
    ]);
  });

  it('其余每一档都有规则：一档比一档大，调小时行距收一点，调大时行距的倍数不变', () => {
    expect(order.filter(size => size !== DEFAULT_READ_SIZE && !level(size))).toEqual([]);
    expect([...theme.matchAll(/data-read-size='([^']*)'/g)].map(m => m[1]).filter(size => !order.includes(size))).toEqual([]);
    const rising = (list: number[]) => list.every((n, i) => i === 0 || n > list[i - 1]);
    const middle = order.indexOf(DEFAULT_READ_SIZE);
    for (const { name, base } of widths) {
      const all = order.map(size => sizes(base, size));
      expect(rising(all.map(s => s.read)), `${name}：${all.map(s => s.read).join(' ')}`).toBe(true);
      expect(rising(all.map(s => s.read2)), `${name}：${all.map(s => s.read2).join(' ')}`).toBe(true);
      expect(Math.min(...all.flatMap(s => [s.read, s.read2])), name).toBeGreaterThanOrEqual(12);
      expect(rising(all.slice(0, middle + 1).map(s => s.lh)), `${name}：${all.map(s => s.lh).join(' ')}`).toBe(true);
      expect(all.slice(middle).map(s => s.lh), name).toEqual(all.slice(middle).map(() => all[middle].lh));
      expect(Math.min(...all.map(s => s.lh)), name).toBeGreaterThanOrEqual(1.5);
    }
    expect(order.map(size => sizes(root, size).read)).toEqual([13, 15, 17, 19, 21]);
  });

  it('挂 .bbs-root 的三处都带上当前这一档', () => {
    const mounts = vue.flatMap(([file, source]) => [...source.matchAll(/<div[^>]*class="bbs-root[^>]*>/g)].map(m => ({ file, tag: m[0] })));
    expect(mounts.map(m => m.file).sort()).toEqual(['../App.vue', '../components/FloorPanel.vue', '../components/NotesCard.vue']);
    expect(mounts.filter(m => !m.tag.includes(':data-read-size="ui.readSize"')).map(m => m.file)).toEqual([]);
  });

  it('用阅读字体的长文字都跟着变：字号和行距不写死', () => {
    const rules = (text: string) => [...bare(text).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));
    const classes = (selector: string) => selector.match(/\.[\w-]+/g) ?? [];
    const long: string[] = [];
    const fixed: string[] = [];
    for (const [file, source] of vue) {
      const all = rules([...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n'));
      // 长文字：阅读字体、常规字重的 font 简写（名字和标题是 600、700）
      const own = all.filter(rule => /font:\s*400\s[^;]*var\(--bbs-font-reading\)/.test(rule.body));
      long.push(...own.map(rule => `${file} ${rule.selector}`));
      const names = new Set(own.flatMap(rule => classes(rule.selector)));
      // 同一个文件里再改这些文字的字号、行距的地方（窄屏、并排对比）也要跟着变
      for (const rule of all.filter(r => classes(r.selector).some(c => names.has(c)))) {
        for (const line of rule.body.split(';').map(s => s.trim())) {
          const [, property, value] = /^(font|font-size|line-height)\s*:\s*(.*)$/.exec(line) ?? [];
          // 换成界面字体的是占位的一句话，不算长文字
          if (!property || value.includes('var(--bbs-font-sans)')) continue;
          const size = property === 'line-height' || /--bbs-read(?!-lh)/.test(value);
          const height = property === 'font-size' || /--bbs-read-lh/.test(value);
          if (!size || !height) fixed.push(`${file} ${rule.selector} { ${line} }`);
        }
      }
    }
    expect(long.length, long.join('\n')).toBeGreaterThanOrEqual(10);
    expect(fixed).toEqual([]);
  });
});
