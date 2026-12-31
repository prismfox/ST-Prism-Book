import { describe, expect, it } from 'vitest';
import { extractJsonObject, strayThinkCloseAt } from './json';

const result = { summary: 'The confirmed facts.' };
const json = JSON.stringify(result);
const record = 'F1 | source 1 | confirmed fact\nCoverage: F1 | confirmed facts';

describe('extractJsonObject with visible audit records', () => {
  it.each([
    `${json}`,
    `<thinking>\n${record}\n</thinking>\n${json}`,
    `<think>\n${record}\n</think>\n${json}`,
    `${record}\n</thinking>\n${json}`,
    `<THINKING>\n${record}\n</THINKING>\n${json}`,
    `<thinking>\n${record}\n{"summary":"not the final result"}\n</thinking>\n${json}`,
    `${record}\n{"summary":"not the final result"}\n</thinking>\n${json}`,
  ])('only parses the final result [%#]: %s', raw => {
    expect(extractJsonObject(raw)).toEqual(result);
  });

  it('keeps batch results unchanged and does not persist the audit', () => {
    const batch = {
      floors: [{ n: 1, summary: 'The first floor.', timeStart: '2030/1/1 10:00', timeEnd: '2030/1/1 10:05' }],
    };
    expect(extractJsonObject(`<thinking>${record}</thinking>${JSON.stringify(batch)}`)).toEqual(batch);
  });

  it.each([
    `<thinking>${record}</thinking>`,
    `${record}</thinking>`,
    '<thinking>{"summary":"an unfinished audit, not a final answer"}',
    '<think>{"summary":"an unfinished audit, not a final answer"}',
    `<thinking>${record}</thinking><thinking>{"summary":"a second unfinished audit"}`,
    `<thinking>${record}</thinking>{"summary":`,
  ])('does not accept audit-only or truncated output: %s', raw => {
    expect(extractJsonObject(raw)).toBeNull();
  });
});

// 开着预填充时,个别模型在最终 JSON 后面再写一个闭合标签;2026-12-30 的真实模型实测里 30 楼出现 2 次,整条回复被判成没有结果。
describe('extractJsonObject with a stray closing tag after the result', () => {
  it.each([
    `${record}\n</thinking>\n${json}\n</thinking>`,
    `${record}\n</thinking>\n${json}\n</thinking>\n</thinking>  `,
    `<thinking>\n${record}\n</thinking>\n${json}\n</thinking>`,
    `${record}\n</think>\n${json}</THINKING>`,
    `${record}\n</thinking>\n\`\`\`json\n${json}\n\`\`\`\n</thinking>`,
    `${record}\n{"summary":"not the final result"}\n</thinking>\n${json}\n</thinking>`,
  ])('still parses the final result [%#]: %s', raw => {
    expect(extractJsonObject(raw)).toEqual(result);
  });

  // 前面的思考块不管怎么写,只要到结果那里都已收尾,就读得出
  it.each([
    `<thinking>A<thinking>B</thinking>C</thinking>${json}</thinking>`,
    `${record}</thinking></thinking>${json}</thinking>`,
    `${record}</thinking><think></think>${json}</thinking>`,
    `<think>a</think>  \n<thinking>b</thinking>\n${json}\n</thinking>`,
  ])('reads the result once every audit block before it has been closed [%#]: %s', raw => {
    expect(extractJsonObject(raw)).toEqual(result);
  });

  it('reads a result that itself contains a character whose lower case is longer', () => {
    expect(extractJsonObject('核对</thinking>{"summary":"İstanbul"}</thinking>')).toEqual({ summary: 'İstanbul' });
  });

  it('reads a result whose strings contain braces, brackets and escaped quotes', () => {
    const tricky = { summary: 'The confirmed facts.', note: 'a } and { inside, and a \\" quote ] too' };
    expect(extractJsonObject(`${record}</thinking>\n${JSON.stringify(tricky)}\n</thinking>`)).toEqual(tricky);
  });

  it.each([
    // 只有末尾这一个闭合标签:前面全是核对,里面的 JSON 是草稿
    `${record}\n{"summary":"a draft inside the audit"}\n</thinking>`,
    '{"summary":"a draft inside the audit"}</thinking>',
    // 两个闭合标签之间不只是一个 JSON 对象
    `${record}</thinking>a second audit {"summary":"a draft"}</thinking>`,
    `${record}</thinking>{"summary":"a draft"} and more audit</thinking>`,
    `<thinking>${record}</thinking><thinking>{"summary":"a second audit"}</thinking>`,
    `${record}</thinking></thinking>`,
  ])('does not accept a draft that only precedes a closing tag: %s', raw => {
    expect(extractJsonObject(raw)).toBeNull();
  });

  it('reports where the result ends, and -1 when the last closing tag is not a stray one', () => {
    const head = `${record}</thinking>\n${json}`;
    expect(strayThinkCloseAt(`${head}\n</thinking>\n`)).toBe(head.length);
    expect(strayThinkCloseAt(`${head} </think></THINKING>`)).toBe(head.length);
    expect(strayThinkCloseAt(head)).toBe(-1);
    expect(strayThinkCloseAt(`${record}</thinking>`)).toBe(-1);
    expect(strayThinkCloseAt(`${json}</thinking>`)).toBe(-1);
    expect(strayThinkCloseAt('')).toBe(-1);
  });

  // 结果后面另有一个思考块:末尾的闭合标签是给那个块收尾的,不是多写的。1.5.3 读得出前面的结果,不能变。
  it.each([
    `<thinking>${record}</thinking>${json}<thinking>one more look {"x":1}</thinking>`,
    `${record}</thinking>${json} <think> {"draft":2}</think>`,
    `<thinking>${record}</thinking>${json}<thinking>draft \`\`\`json\n{"summary":"a draft"}\n\`\`\`</thinking>`,
    `${record}</thinking>\n${json}\n<thinking>\nchanged my mind:\n\`\`\`json\n{"summary":"a draft"}\n\`\`\`\n</thinking>`,
  ])('keeps the result that precedes a trailing audit block [%#]: %s', raw => {
    expect(extractJsonObject(raw)).toEqual(result);
  });

  // 结果后面的思考块里有引号、括号、围栏:末尾的闭合标签仍然是那个块的,1.5.3 读得出的结果不能变。
  it.each([
    ['核对</thinking>{"a":"他说"好"} <think> 又及 "}</think>', { a: '他说"好' }],
    ['核对</thinking>{"summary":"他说"好"} <think> 草稿 ```json\n{"summary":"draft"}\n``` 又及 "}</think>', { summary: '他说"好' }],
    ['核对</thinking>{“a”:“x{”} <think> 再看 }</think>', { a: 'x{' }],
  ])('keeps the 1.5.3 result when the trailing audit block could balance quotes or braces [%#]', (raw, expected) => {
    expect(strayThinkCloseAt(raw)).toBe(-1);
    expect(extractJsonObject(raw)).toEqual(expected);
  });

  it.each([
    // 结果在还开着的思考块里面:按先后数,到结果那里层数不为 0
    `<thinking>${record}<thinking>second pass</thinking>{"summary":"a draft"}</thinking>`,
    '核对</thinking><thinking>再核对<thinking>细看</thinking>{"summary":"draft"}</thinking>',
    '1. 地点：没变。\n输出字段：summary\n</thinking>\n<thinking>\n再检查一遍格式，示例是：\n<thinking>\n1. 地点：…\n</thinking>\n{"summary":"draft"}\n</thinking>',
    `${record}</thinking>{"x":1}<thinking>\`\`\`json\n{"summary":"a draft"}\n\`\`\`</thinking></thinking>`,
    // 结果前面有落在思考之外的文字:核对里照格式打的草稿、前言
    `1. location: tea house. A draft in the required format:\n<thinking>\n1. location\n</thinking>\n{"summary":"a draft"}\n</thinking>`,
    `a draft: \`\`\`json\n{"summary":"a draft in the audit"}\n\`\`\`\n<thinking>second pass</thinking>${json}</thinking>`,
    `a preface<thinking>${record}</thinking>${json}</thinking>`,
    `${'İ'.repeat(20)}</thinking>草稿如下，仅供参考{"summary":"draft"}</thinking>`,
    // 核对里有小写后变长的字符:原来的步骤按小写后的下标切原串会偏,这种回复不认
    `${'İ'.repeat(20)}</thinking>草稿如下，仅供参考<thinking>x</thinking>{"summary":"draft"}</thinking>`,
    // 最后一个闭合标签和末尾标签之间不是「整段一个对象」
    `${record}</thinking>{"a":1} \`\`\`json\n{"summary":"a draft"}\n\`\`\` {"b":2}</thinking>`,
    `${record}</thinking>\`\`\`json\n{"a":1}\n\`\`\`\n\`\`\`json\n{"summary":"a draft"}\n\`\`\`</thinking>`,
    '核对</thinking>{"a":"x"y"} ```json\n{"summary":"a draft"}\n``` {"b":"z}</thinking>',
    // 结果不是对象:数组里套着一个对象,主流程会去读里面那个
    '核对</thinking>[{"summary":"x"}]</thinking>',
    // 对象的字符串里有围栏:主流程会去读围栏里的东西,所以不认
    '核对</thinking>{"summary":"他写了 ```{}``` 然后走了"}</thinking>',
    '核对</thinking>{"summary":"示例 ```{“a”:1}``` 完"}</thinking>',
    // 围栏不是正好一对包住整段的
    '核对</thinking>```json\n{"summary":"x"}</thinking>',
    '核对</thinking>```json\n结果：{"summary":"x"}\n```</thinking>',
    '核对</thinking>```json\n{"summary":"x"}\n````</thinking>',
    '核对</thinking>``` json\n{"summary":"x"}\n```</thinking>',
    '核对</thinking>```json\n{"summary":"写了 ``` 就走了"}\n```</thinking>',
    // 对象的字符串里有思考标签:开标签、成对的、前面没有别的闭合标签的
    `<thinking>${record}</thinking>{"summary":"it says <thinking> here"}</thinking>`,
    '核对</thinking>{"summary":"it says <thinking> here"}</thinking>',
    '核对</thinking>{"summary":"甲<think>乙</think>丙"}</thinking>',
    '{"summary":"他在<think>想</think>事情"}</thinking>',
  ])('does not read a draft out of an audit [%#]: %s', raw => {
    expect(strayThinkCloseAt(raw.trim())).toBe(-1);
    expect(extractJsonObject(raw)).toBeNull();
  });

  // 闭合标签写在结果自己的字符串里,结果后面又多写一个:「最后一个闭合标签」其实是正文,它后面只是半截对象。
  // 半截按括号数下来可以正好配平,补上转义引号还读得出,读出的缺了前面的字段(1.5.4 会这样读)。
  it.each([
    '{"note":"</thinking>{","time":"第三天","summary":"她说\\"好。"}</thinking>',
    '核对完毕</thinking>{"note":"</thinking>{","time":"第三天","summary":"她说\\"好。"}</thinking>',
    '<thinking>核对完毕</thinking>{"note":"见上 </think> {","summary":"她说\\"好\\"。"}\n</think>',
    '{"k":"</think>{","x":"\\""}</think>',
    '```json\n{"k":"</think>```{","x":"\\""}\n```</think>',
  ])('does not read the tail of a result whose own string contains a closing tag [%#]: %s', raw => {
    expect(strayThinkCloseAt(raw.trim())).toBe(-1);
    expect(extractJsonObject(raw)).toBeNull();
  });

  // 结果本身没有问题,只是这一步保守起见不救,仍按 1.5.3 的办法处理(读不出、重试)
  it.each([
    // 核对里有小写后变长的字符
    `${'İ'.repeat(11)}</thinking>{"summary":"x"}</thinking>`,
    // 对象的字符串里有一个围栏符
    '核对</thinking>{"summary":"写了 ``` 就走了"}</thinking>',
    // 末尾不是真的闭合标签:K 是开尔文符号(U+212A),别处的正则也不认它
    '核对</thinking>{"summary":"x"}</thin\u212A>',
    // 结果要靠容错解析才读得出(没转义的引号、中文引号、尾随逗号):这一步只认原样合法的
    '核对</thinking>{"summary":"他说"好"呀"}</thinking>',
    '核对</thinking>{“summary”:“x”}</thinking>',
    '核对</thinking>{"summary":"x",}</thinking>',
  ])('leaves these to the 1.5.3 behaviour [%#]: %s', raw => {
    expect(strayThinkCloseAt(raw.trim())).toBe(-1);
    expect(extractJsonObject(raw)).toBeNull();
  });

  // 下面三条不管这一步认不认,最后都读不出东西,所以直接看这一步的判断
  it.each([
    `${record}</thinking>{"a":1} text {"b":2}</thinking>`,
    `${record}</thinking>{"summary":"unbalanced"</thinking>`,
    `${record}</thinking>${json}</thinking>\nthat is all.`,
  ])('does not treat the closing tag as stray [%#]: %s', raw => {
    expect(strayThinkCloseAt(raw.trim())).toBe(-1);
    expect(extractJsonObject(raw)).toBeNull();
  });

  it('stays fast on long whitespace, many unclosed opening tags, and an unclosed fence', () => {
    const spaced = `${record}</thinking>{${' '.repeat(100_000)}"summary":"The confirmed facts."${'\n'.repeat(100_000)}}</thinking>`;
    const opened = `${'</think>'.repeat(100_000)}${'<think>'.repeat(100_000)}{}</think>`;
    const unclosedFence = `${record}</thinking>\`\`\`json${' '.repeat(500_000)}{"a":1}</thinking>`;
    const started = performance.now();
    expect(extractJsonObject(spaced)).toEqual(result);
    expect(strayThinkCloseAt(opened)).toBe(-1);
    expect(strayThinkCloseAt(unclosedFence)).toBe(-1);
    expect(extractJsonObject(unclosedFence)).toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

/**
 * 与 1.5.3 的读法对拍。下面是 1.5.3 里 extractJsonObject 去思考标签的那几步(原样抄下,只为对照):
 *  - 1.5.3 读得出的,现在读出的结果必须相同;
 *  - 1.5.3 读不出、现在读得出的,只能是这一种:回复以闭合标签结尾,去掉以后思考块都已收尾,
 *    最后一个闭合标签后面的原文里没有思考标签、原样就是一个合法的 JSON 对象(可带一对围栏),读出的就是它;
 *    而且没有哪个合法的对象从更前面一直写到这里、把那个闭合标签包在自己的字符串里。
 */
describe('extractJsonObject against the 1.5.3 reading', () => {
  const before153 = (raw: string): unknown => {
    let s = raw.trim();
    s = s.replace(/<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
    if (/^<think(?:ing)?\b/i.test(s)) return null;
    if (s.match(/<\/think(?:ing)?>/gi)) {
      const lastClose = Math.max(s.toLowerCase().lastIndexOf('</think>'), s.toLowerCase().lastIndexOf('</thinking>'));
      if (lastClose >= 0) {
        const close = s.slice(lastClose).match(/^<\/think(?:ing)?>/i)?.[0] ?? '';
        s = s.slice(lastClose + close.length).trim();
      }
    }
    // 其余步骤(围栏、取括号、四次解析)这次没有改:标签都去掉以后交给现在的函数,走的就是那几步
    return /<\/?think(?:ing)?\b/i.test(s) ? undefined : extractJsonObject(s);
  };
  // 固定种子的随机数,失败时能重现
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const parts = ['<think>', '</think>', '<thinking>', '</thinking>', '<THINKING a="1">', '</Thinking>', '```json\n', '```', '\n', ' ', '{', '}', '"summary"', ':', '"x"', ',', '"',
    '{"summary":"x"}', '{"summary":"y"}', '{"a":1}', 'audit text', '核对', 'İ', '{"summary":"has </thinking> inside"}', '{"summary":"x",}', '[', ']',
    '{"a":"他说"好"}', '{“a”:“x{”}', '{"summary":"写了 ```{}``` 走了"}', '又及 "}', '再看 }', '{"summary":"说到 <think> 这个词"}',
    // 闭合标签写在对象自己的字符串里,后半截按括号数正好配平
    '{"note":"</thinking>{","summary":"她说\\"好"}', '{"k":"</think>{","x":"\\""}', '{"k":"</think>{"', ',"x":"\\""}'];
  const results = ['{"summary":"x"}', '\n{"summary":"y"}\n', '```json\n{"summary":"x"}\n```', '{"a":"他说"好"呀"}', '{"summary":"写了 ```{}``` 走了"}', '{“a”:“x{”}'];
  const ends = ['</thinking>', '</think>', '</thinking>\n</thinking>', ' </THINKING> ', '</thinking>', ''];

  it('never changes what 1.5.3 could read, and only adds the stray-closing-tag case', () => {
    const next = rng(20261230);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
    let reached = 0;
    let added = 0;
    for (let n = 0; n < 20_000; n++) {
      let raw = '';
      for (let k = Math.floor(next() * 9); k > 0; k--) raw += pick(parts);
      // 一半的样本以闭合标签结尾,其中一部分正好是「…闭合标签 + 一段像结果的东西 + 闭合标签」
      if (next() < 0.5) raw += (next() < 0.6 ? pick(['</thinking>', '</think>', '']) + pick(results) : '') + pick(ends);
      const now = extractJsonObject(raw);
      const at = strayThinkCloseAt(raw.trim());
      if (at >= 0) {
        reached++;
        // 这一步认了的,自己再按定义核一遍:层数、位置、原文
        const head = raw.trim().slice(0, at);
        let depth = 0;
        let from = -1;
        for (const tag of head.matchAll(/<\/think(?:ing)?>|<think(?:ing)?\b/gi)) {
          if (tag[0].startsWith('</')) { depth = Math.max(0, depth - 1); from = tag.index + tag[0].length; } else depth++;
        }
        const between = head.slice(from).trim();
        expect([depth, from >= 0, /<\/?think/i.test(between)], JSON.stringify(raw)).toEqual([0, true, false]);
        expect(/^(?:```(?:json)?\s*)?\{[\s\S]*\}(?:\s*```)?$/i.test(between), JSON.stringify(raw)).toBe(true);
        expect((between.match(/```/g) ?? []).length === 0 || (between.startsWith('```') && between.endsWith('```') && (between.match(/```/g) ?? []).length === 2), JSON.stringify(raw)).toBe(true);
        // 去掉那一对围栏以后,原样就是合法的 JSON,读出的就是它(不经容错解析)
        const inner = between.startsWith('```') ? between.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim() : between;
        let strict: unknown;
        expect(() => { strict = JSON.parse(inner); }, JSON.stringify(raw)).not.toThrow();
        expect(now, JSON.stringify(raw)).toEqual(strict);
        // 没有哪个合法的对象从更前面一直写到结果末尾、把最后一个闭合标签包在自己的字符串里
        for (let open = head.indexOf('{'); open !== -1 && open < from; open = head.indexOf('{', open + 1)) {
          expect(() => JSON.parse(head.slice(open)), JSON.stringify(raw)).toThrow();
        }
      }
      const was = before153(raw);
      if (was === undefined) continue; // 去掉标签后还剩标签的怪样本,1.5.3 的后几步没法单独对照
      if (was !== null) {
        expect(at, JSON.stringify(raw)).toBe(-1);
        expect(now, JSON.stringify(raw)).toEqual(was);
        continue;
      }
      if (now === null) continue;
      added++;
      expect(at, JSON.stringify(raw)).toBeGreaterThanOrEqual(0);
      expect(now, JSON.stringify(raw)).toEqual(before153(raw.trim().slice(0, at)));
    }
    // 生成器确实走到了新加的那一步,否则上面的断言是空转
    expect(reached).toBeGreaterThan(300);
    expect(added).toBeGreaterThan(100);
  }, 120_000);
});
