import { afterEach, describe, expect, it, vi } from 'vitest';
import { crc32, looksLikeZip, readZip, ZipWriter } from './zip';

afterEach(() => { vi.unstubAllGlobals(); });

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);
async function pack(files: Array<[name: string, data: Uint8Array, store?: boolean]>) {
  const zip = new ZipWriter(new Date(2026, 11, 28, 21, 30, 10));
  for (const file of files) await zip.add(...file);
  return zip.finish();
}
const raw = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
/** 所有出现的位置 */
function find(data: Uint8Array, part: Uint8Array): number[] {
  const at: number[] = [];
  for (let i = 0; i + part.length <= data.length; i++) if (part.every((b, k) => data[i + k] === b)) at.push(i);
  return at;
}

describe('ZIP 读写', () => {
  it('校验值和标准一致', () => {
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('写进去的都能原样读出来：中文名字、空文件、原样存的图片', async () => {
    const story = bytes('剧情'.repeat(5000));
    const image = Uint8Array.from({ length: 3000 }, (_, i) => (i * 97) & 255);
    const blob = await pack([['chats/说书人/说书人 - 2026-12-28.jsonl', story], ['空.txt', new Uint8Array()], ['characters/说书人.png', image, true]]);
    expect(blob.type).toBe('application/zip');
    expect(blob.size).toBeLessThan(story.length); // 文字压过
    expect(await looksLikeZip(blob)).toBe(true);
    const entries = await readZip(blob);
    expect(entries.map(e => [e.name, e.size])).toEqual([['chats/说书人/说书人 - 2026-12-28.jsonl', story.length], ['空.txt', 0], ['characters/说书人.png', 3000]]);
    expect(await entries[0].bytes()).toEqual(story);
    expect(await entries[1].bytes()).toEqual(new Uint8Array());
    expect(await entries[2].bytes()).toEqual(image);
    const whole = await raw(blob);
    expect(find(whole, image)).toHaveLength(1);
    // 标明文件名是 UTF-8,别的软件解开中文才不乱
    expect(new DataView(whole.buffer).getUint16(6, true) & 0x0800).toBe(0x0800);
    expect(new DataView(whole.buffer).getUint16(find(whole, Uint8Array.of(0x50, 0x4b, 1, 2))[0] + 8, true) & 0x0800).toBe(0x0800);
  });

  it('压了反而更大的内容原样存', async () => {
    const short = bytes('好');
    const blob = await pack([['a.txt', short]]);
    expect(find(await raw(blob), short)).toHaveLength(1);
    expect(await (await readZip(blob))[0].bytes()).toEqual(short);
  });

  it('浏览器没有压缩接口时原样存，读回来一样', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const data = bytes('剧情'.repeat(1000));
    const blob = await pack([['a.txt', data]]);
    expect(blob.size).toBeGreaterThan(data.length);
    expect(await (await readZip(blob))[0].bytes()).toEqual(data);
  });

  it('末尾带注释、含文件夹条目的压缩包也能读', async () => {
    const data = await raw(await pack([['夹/', new Uint8Array()], ['夹/a.txt', bytes('内容')]]));
    const note = bytes('由别的软件重新保存');
    const withNote = new Uint8Array([...data, ...note]);
    new DataView(withNote.buffer).setUint16(data.length - 2, note.length, true);
    const entries = await readZip(new Blob([withNote]));
    expect(entries.map(e => e.name)).toEqual(['夹/a.txt']);
    expect(text(await entries[0].bytes())).toBe('内容');
  });

  it('用反斜杠分文件夹的压缩包（PowerShell 压的）按斜杠认', async () => {
    const [entry] = await readZip(await pack([['chats\\甲\\a.jsonl', bytes('内容')]]));
    expect(entry.name).toBe('chats/甲/a.jsonl');
  });

  it('没有标明编码的中文名（Windows 自带的压缩）按 GB18030 认，整个包一起判断', async () => {
    // 「谁」的 GBK 字节碰巧也是合法的 UTF-8,单看它认不出来
    const names: Array<[placeholder: string, gbk: number[], name: string]> = [['ab.txt', [0xcb, 0xad], '谁.txt'], ['cd.txt', [0xbc, 0xd7], '甲.txt']];
    const data = await raw(await pack(names.map(([placeholder]) => [placeholder, bytes('内容' + placeholder)])));
    const view = new DataView(data.buffer);
    for (const [placeholder, gbk] of names) {
      const at = find(data, bytes(placeholder)).filter(i => view.getUint32(Math.max(0, i - 30), true) === 0x04034b50 || view.getUint32(Math.max(0, i - 46), true) === 0x02014b50);
      expect(at).toHaveLength(2);
      for (const [i, start] of at.entries()) {
        data.set(gbk, start);
        view.setUint16(start - (i ? 46 : 30) + (i ? 8 : 6), 0, true);
      }
    }
    const entries = await readZip(new Blob([data]));
    expect(entries.map(e => e.name)).toEqual(['谁.txt', '甲.txt']);
    expect(text(await entries[0].bytes())).toBe('内容ab.txt');
  });

  it('没有标明编码、其实是 UTF-8 的（macOS、Linux 的压缩命令）照 UTF-8 认', async () => {
    const data = await raw(await pack([['甲乙.txt', bytes('内容')]]));
    const view = new DataView(data.buffer);
    for (const [i, start] of find(data, bytes('甲乙.txt')).entries()) view.setUint16(start - (i ? 46 : 30) + (i ? 8 : 6), 0, true);
    expect((await readZip(new Blob([data]))).map(e => e.name)).toEqual(['甲乙.txt']);
  });

  it('没传完的压缩包、坏掉的内容都说清楚，不当成好的用', async () => {
    const data = await raw(await pack([['a.txt', bytes('一段够长的内容，压缩之后也有好些字节。'.repeat(20))], ['b.txt', bytes('好的')]]));
    await expect(readZip(new Blob([data.slice(0, -30)]))).rejects.toThrow('压缩包不完整');
    await expect(readZip(new Blob([data.slice(40)]))).rejects.toThrow('压缩包不完整');
    const broken = data.slice();
    broken[60] ^= 0xff;
    const entries = await readZip(new Blob([broken]));
    await expect(entries[0].bytes()).rejects.toThrow('文件损坏了，请重新导出');
    expect(text(await entries[1].bytes())).toBe('好的');
    const stored = await raw(await pack([['a.png', bytes('原样存的内容'), true]]));
    stored[find(stored, bytes('原样'))[0]] ^= 1;
    await expect((await readZip(new Blob([stored])))[0].bytes()).rejects.toThrow('文件损坏了，请重新导出');
  });

  it('不是压缩包的文件认得出来', async () => {
    expect(await looksLikeZip(new Blob(['{"chat_metadata":{}}\n{"mes":"很长的一段正文"}']))).toBe(false);
    expect(await looksLikeZip(new Blob(['PK']))).toBe(false);
  });
});
