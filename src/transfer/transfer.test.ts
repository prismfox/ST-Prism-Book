import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiSettings, hydrateSettings } from '@/api/settings';
import { engineState } from '@/memory/engine';
import { npcRefileState } from '@/memory/npcRefile';
import { notesRun } from '@/notes/service';
import { outlineRun } from '@/outline/service';
import { worldbookRun } from '@/worldbook/service';
import { buildBundle, bundleFileName, countChat, MANIFEST_FILE, SETTINGS_FILE, type BackupManifest, type TransferHooks, type TransferScope } from './bundle';
import { __setHostScript, openChat } from './host';
import { containsChat, freeName, openSource, restore } from './restore';
import { exportChats, exportNotice, importChats, importNotice, readSource, stopTransfer, transferState } from './run';
import { ai, chatFile, leaf, makeDevice, summary, user, type Device } from './testDevice';
import { readZip, ZipWriter } from './zip';

// 从一台设备导出、到另一台设备导入。两台设备是内存里的替身(testDevice.ts),按原版酒馆的接口存取,不连网络。
type Rec = Record<string, any>;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const savedSettings = JSON.stringify(apiSettings);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.assign(apiSettings, JSON.parse(savedSettings));
  Object.assign(transferState, { running: '', progress: '', notice: null });
});

const CHAT = '说书人 - 2026-12-28@21h30m00s';
const NOTE = { version: 1, records: [{ id: 'n1', createdAt: 1, floor: 1, swipe: 0, sourceHash: 'h', text: '札记正文', questions: [] }], decisions: [] };
/** 五楼:两楼有摘要并进了一条总结,一楼还没并进总结,番外不算 */
const story = () => chatFile([
  user('开始吧'), ai('第一段正文', leaf('l1', '初次见面', { timeStart: '2020年1月1日 08:00' })), ai('第二段正文', leaf('l2', '一起吃饭')),
  { ...ai('番外', leaf('l3', '番外的摘要')), extra: { bbs_leaf: leaf('l3', '番外的摘要'), bbs_omit: true } }, ai('第三段正文', leaf('l4', '下了一场雪')),
], { baibai_book: { version: 2, summaries: [summary('s1', '两人相识，一起吃了饭', ['l1', 'l2'])] }, prism_book_notes: NOTE, prism_book_outline: { version: 1, draft: null, active: { id: 'o1', title: '规划' } } });

const hooks = (signal = new AbortController().signal): TransferHooks & { steps: string[] } => {
  const steps: string[] = [];
  return { signal, steps, progress: text => { steps.push(text); } };
};
const oldDevice = () => makeDevice().character('说书人.png', '说书人', { '旧聊天': chatFile([ai('旧的正文')]), [CHAT]: story() });
async function take(device: Device, scope: TransferScope = 'all'): Promise<File> {
  device.use();
  const result = await buildBundle(scope, hooks(), new Date(2026, 11, 28, 21, 30));
  return new File([result.blob], result.name);
}
async function put(device: Device, file: File, settings = true) {
  device.use();
  hydrateSettings();
  return restore(await openSource(file), { settings }, hooks());
}
/** 除了酒馆的写入核对码,内容应当一样 */
const withoutIntegrity = (lines: unknown[] | undefined) => { const copy = clone(lines) as Rec[]; delete copy[0].chat_metadata.integrity; return copy; };
const integrity = (lines: unknown[] | undefined): unknown => (lines?.[0] as Rec).chat_metadata.integrity;
async function repack(file: File, change: (name: string, data: Uint8Array) => [string, Uint8Array] | null): Promise<File> {
  const zip = new ZipWriter();
  for (const entry of await readZip(file)) {
    const next = change(entry.name, await entry.bytes());
    if (next) await zip.add(...next);
  }
  return new File([zip.finish()], file.name);
}
const text = (data: Uint8Array) => new TextDecoder().decode(data);
/** TT 酒馆读到坏行:已经回了 200,读内容时抛出带原因的普通错误 */
const brokenLine = () => new Response(new ReadableStream({ start(c) { c.error(new Error('Invalid chat record at line 3')); } }));

describe('导出', () => {
  it('当前聊天：先存盘再读，包里有角色卡、聊天原文、设置、清单和文字版', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    device.settings.baibai_book = { keepRecent: 5, channels: [{ id: 'a', name: '渠道', url: 'https://a.example', key: 'sk-secret' }] };
    const result = await buildBundle('chat', hooks(), new Date(2026, 11, 28, 21, 30));
    expect(device.saveChat).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ name: '棱镜宝书备份-说书人-2026-12-28-2130.zip', characters: 1, chats: 1, counts: { floors: 5, leaves: 3, summaries: 1, notes: 1 }, problems: [] });
    const files = new Map((await readZip(result.blob)).map(e => [e.name, e]));
    expect([...files.keys()].sort()).toEqual(['characters/说书人.png', `chats/说书人/${CHAT}.jsonl`, SETTINGS_FILE, `摘要文字版/说书人/${CHAT}.txt`, MANIFEST_FILE].sort());
    const lines = text(await files.get(`chats/说书人/${CHAT}.jsonl`)!.bytes()).split('\n').map(line => JSON.parse(line));
    expect(lines).toEqual(story());
    const manifest = JSON.parse(text(await files.get(MANIFEST_FILE)!.bytes())) as BackupManifest;
    expect(manifest).toMatchObject({ format: 'prism-book-backup', version: 1, characters: [{ avatar: '说书人.png', name: '说书人', chat: CHAT, card: 'characters/说书人.png', chats: [{ name: CHAT, leaves: 3, summaries: 1 }] }] });
    const settings = text(await files.get(SETTINGS_FILE)!.bytes());
    expect(settings).toContain('"keepRecent": 5');
    expect(settings).toContain('"mode": "personal"');
    expect(settings).not.toContain('sk-secret');
    expect(text(await files.get(`摘要文字版/说书人/${CHAT}.txt`)!.bytes())).toBe([
      `说书人：${CHAT}\n共 5 楼，摘要 3 条、总结 1 条、札记 1 份`,
      '== 剧情总结 ==\n\n【2020年1月1日 08:00 - 2日 20:00】两人相识，一起吃了饭\n\n下了一场雪',
      '== 逐楼摘要 ==\n\n#1 【2020年1月1日 08:00】初次见面\n\n#2 一起吃饭\n\n#4 下了一场雪',
    ].join('\n\n\n') + '\n');
  });

  it('没打开聊天、打开的是群聊时说明原因，不去读文件', async () => {
    const device = oldDevice().use();
    await expect(buildBundle('chat', hooks())).rejects.toThrow('请先打开要导出的聊天');
    device.open('说书人.png', CHAT).state.groupId = 'g';
    await expect(buildBundle('chat', hooks())).rejects.toThrow('现在打开的是群聊');
    expect(device.requests).toEqual([]);
  });

  it('全部聊天：没有聊天的角色不带，读不出来的跳过并记下', async () => {
    const device = oldDevice().character('空.png', '没聊过').character('乙.png', '乙', { 好的: chatFile([ai('正文', undefined, '乙')]), 坏的: chatFile([ai('正文', undefined, '乙')]) }).use();
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name === '坏的' ? 500 : undefined);
    device.open('说书人.png', CHAT);
    const watch = hooks();
    const result = await buildBundle('all', watch, new Date(2026, 11, 28));
    expect(device.saveChat).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ name: '棱镜宝书备份-全部聊天-2026-12-28-0000.zip', characters: 2, chats: 3, problems: [{ what: '乙的聊天「坏的」', error: '酒馆返回 HTTP 500' }] });
    expect(watch.steps.at(0)).toBe('正在清点聊天 1/3');
    expect(watch.steps.at(-1)).toBe('正在导出 4/4：乙');
    const names = (await readZip(result.blob)).map(e => e.name);
    expect(names).toContain('chats/说书人/旧聊天.jsonl');
    expect(names.join('\n')).not.toMatch(/坏的|空|没聊过/);
  });

  it('角色卡没导出来时聊天照样带上', async () => {
    const device = oldDevice().use();
    device.failWhen(url => url === '/api/characters/export' ? 404 : undefined);
    const result = await buildBundle('all', hooks());
    expect(result.chats).toBe(2);
    expect(result.problems).toEqual([{ what: '说书人的角色卡', error: '酒馆返回 HTTP 404' }]);
    const manifest = JSON.parse(text(await (await readZip(result.blob)).find(e => e.name === MANIFEST_FILE)!.bytes())) as BackupManifest;
    expect(manifest.characters[0].card).toBe('');
  });

  it('还没写进文件的几楼，先存再导出', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    device.messages.push(ai('刚聊的一句'));
    const result = await buildBundle('chat', hooks());
    expect(result.counts.floors).toBe(6);
    expect(device.file('说书人.png', CHAT)).toHaveLength(7);
  });

  it('聊天还没载入完：不存盘、不把文件存成空的；全部聊天照文件里的导出', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    device.messages.length = 0; // 酒馆换聊天、重新载入时先清空再读
    await expect(buildBundle('chat', hooks())).rejects.toThrow('聊天还没有载入完，请稍等再导出');
    expect(await buildBundle('all', hooks())).toMatchObject({ chats: 2, counts: { floors: 6 }, problems: [] });
    expect(device.saveChat).not.toHaveBeenCalled();
    expect(device.file('说书人.png', CHAT)).toEqual(story());
  });

  it('酒馆悄悄没存成：再存一次；还是不行就说明，不当成导全了', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    device.messages.push(ai('刚聊的一句'));
    device.state.unsaved = 1;
    expect((await buildBundle('chat', hooks())).counts.floors).toBe(6);
    device.messages.push(ai('又聊了一句'));
    device.state.unsaved = 9;
    await expect(buildBundle('chat', hooks())).rejects.toThrow('酒馆还没有把最新的几楼存进文件');
    const all = await buildBundle('all', hooks());
    expect(all).toMatchObject({ chats: 2, counts: { floors: 7 }, problems: [{ what: `说书人的聊天「${CHAT}」里最新的几楼`, error: '酒馆还没有把最新的几楼存进文件' }] });
  });

  it('存盘那一刻酒馆正好清空了聊天：不把空的当成导好了', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    device.saveChat.mockImplementationOnce(async () => { device.messages.length = 0; device.chats.get('说书人.png')!.set(CHAT, [story()[0]]); });
    await expect(buildBundle('chat', hooks())).rejects.toThrow('文件里还没有内容');
  });

  it('正在生成回复时不导出，免得最后一楼只有半截', async () => {
    const device = oldDevice().use().open('说书人.png', CHAT);
    vi.stubGlobal('document', { body: { dataset: { generating: 'true' } } });
    await expect(buildBundle('chat', hooks())).rejects.toThrow('正在生成回复，等它结束再导出');
    await expect(buildBundle('all', hooks())).rejects.toThrow('正在生成回复，等它结束再导出');
    expect(device.requests).toEqual([]);
  });

  it('正打开着的聊天名字里有文件名不能用的字符：包里用文件名的写法，别的软件也解得开', async () => {
    const device = makeDevice().character('甲.png', 'A/B:C?', { 'ABC - 雨夜': chatFile([ai('正文', undefined, '甲')]) }).use().open('甲.png', 'A\\B:C? - 雨夜');
    const result = await buildBundle('chat', hooks());
    expect((await readZip(result.blob)).map(e => e.name)).toContain('chats/甲/ABC - 雨夜.jsonl');
    const other = makeDevice();
    expect((await put(other, new File([result.blob], result.name))).added).toMatchObject([{ name: 'ABC - 雨夜' }]);
  });

  it('空的、酒馆读不出的聊天文件再多，也不耽误导出其余的', async () => {
    const files: Record<string, unknown[]> = Object.fromEntries(['一', '二', '三', '四'].map(name => [name, []]));
    const device = makeDevice().character('甲.png', '甲', { ...files, 五: chatFile([ai('正文')]) }).use();
    const result = await buildBundle('all', hooks());
    expect(result.chats).toBe(1);
    expect(result.problems).toHaveLength(4);
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name !== '五' ? 500 : undefined);
    expect((await buildBundle('all', hooks())).chats).toBe(1);
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name !== '五' ? brokenLine() : undefined);
    const broken = await buildBundle('all', hooks());
    expect(broken.chats).toBe(1);
    expect(broken.problems).toHaveLength(4);
    expect(broken.problems[0].error).toBe('酒馆读不出这个文件：Invalid chat record at line 3');
  });

  it('连着三次连不上酒馆就停下来报错，不给一份残缺的备份', async () => {
    const files = Object.fromEntries(['一', '二', '三', '四', '五'].map(name => [name, chatFile([ai('正文')])]));
    const device = makeDevice().character('甲.png', '甲', files).use();
    device.failWhen(url => url === '/api/chats/get' ? new TypeError('Failed to fetch') : undefined);
    await expect(buildBundle('all', hooks())).rejects.toThrow('连不上酒馆服务器，已经停下来');
    expect(device.requests.filter(r => r.url === '/api/chats/get')).toHaveLength(3);
    // 不是连着的就接着导出
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name !== '三' ? new TypeError('Failed to fetch') : undefined);
    expect(await buildBundle('all', hooks())).toMatchObject({ chats: 1, problems: [{ what: '甲的聊天「一」' }, { what: '甲的聊天「二」' }, { what: '甲的聊天「四」' }, { what: '甲的聊天「五」' }] });
  });

  it('还没有聊天时说明原因；中途停止时不再往下读', async () => {
    await expect(buildBundle('all', (makeDevice().character('空.png', '没聊过').use(), hooks()))).rejects.toThrow('还没有可以导出的聊天');
    const device = oldDevice().use();
    const control = new AbortController();
    device.failWhen(url => { if (url === '/api/chats/get') control.abort(); return undefined; });
    await expect(buildBundle('all', hooks(control.signal))).rejects.toThrow();
    expect(device.requests.filter(r => r.url === '/api/chats/get')).toHaveLength(1);
    // 最后一步才停的,也不给文件
    const late = new AbortController();
    device.failWhen(url => { if (url === '/api/characters/export') late.abort(); return undefined; });
    await expect(buildBundle('all', hooks(late.signal))).rejects.toThrow('已停止');
  });

  it('文件名去掉不能用的字符，太长的截短', () => {
    const at = new Date(2026, 0, 2, 3, 4);
    expect(bundleFileName('A/B:C*?"<>|', at)).toBe('棱镜宝书备份-ABC-2026-01-02-0304.zip');
    expect(bundleFileName('???', at)).toBe('棱镜宝书备份-未命名-2026-01-02-0304.zip');
    expect([...bundleFileName('长'.repeat(200), at)]).toHaveLength(40 + '棱镜宝书备份--2026-01-02-0304.zip'.length);
  });
});

describe('在新设备上导入', () => {
  it('全新的设备：加上角色卡，聊天原样写进去，进酒馆就是上次的聊天', async () => {
    const file = await take(oldDevice());
    const device = makeDevice();
    const result = await put(device, file);
    expect(result).toMatchObject({ skipped: 0, characters: ['说书人'], broken: 0, problems: [], stopped: false, counts: { floors: 6, leaves: 3, summaries: 1, notes: 1 } });
    expect(device.names('说书人.png')).toEqual(['旧聊天', CHAT]);
    expect(withoutIntegrity(device.file('说书人.png', CHAT))).toEqual(withoutIntegrity(story()));
    expect(device.cards.get('说书人.png')).toEqual({ name: '说书人', chat: CHAT });
    // 写入核对码每份都是新的
    expect(integrity(device.file('说书人.png', CHAT))).toMatch(/^[0-9a-f-]{36}$/);
    expect(integrity(device.file('说书人.png', CHAT))).not.toBe(integrity(device.file('说书人.png', '旧聊天')));
  });

  it('再导入一次同样的备份：全部跳过，什么都不写', async () => {
    const file = await take(oldDevice());
    const device = makeDevice();
    await put(device, file);
    const writes = device.writes();
    // 打开过的聊天,酒馆会往文件头里写自己的东西,插件会补运行记号
    (device.file('说书人.png', CHAT)![0] as Rec).chat_metadata = { ...(device.file('说书人.png', CHAT)![0] as Rec).chat_metadata, integrity: 'new-device', tainted: true, prism_book_summary_delay: 2 };
    const again = await put(device, file);
    expect(again).toMatchObject({ added: [], skipped: 2, characters: [], problems: [] });
    expect(device.writes()).toBe(writes);
    expect(device.cards.size).toBe(1);
  });

  it('同名但内容不同：另存一份，原来的不动；再来一份不同的接着编号', async () => {
    const file = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const own = chatFile([user('开始吧'), ai('这台设备上聊的是另一段')]);
    const device = makeDevice().character('说书人.png', '说书人', { [CHAT]: own });
    const result = await put(device, file);
    expect(result.added).toMatchObject([{ name: `${CHAT}（导入）`, renamed: true }]);
    expect(device.file('说书人.png', CHAT)).toEqual(own);
    expect(withoutIntegrity(device.file('说书人.png', `${CHAT}（导入）`))).toEqual(withoutIntegrity(story()));
    // 上次另存的那份已经有了,不再存一份
    expect(await put(device, file)).toMatchObject({ added: [], skipped: 1 });
    const later = oldDevice();
    later.chats.get('说书人.png')!.set(CHAT, [...story(), ai('旧设备上又聊了一句')]);
    const next = await put(device, await take(later.use().open('说书人.png', CHAT), 'chat'));
    expect(next.added).toMatchObject([{ name: `${CHAT}（导入 2）` }]);
    expect(device.names('说书人.png')).toEqual([CHAT, `${CHAT}（导入）`, `${CHAT}（导入 2）`]);
  });

  it('在新设备上接着聊过的，再导入旧备份时跳过', async () => {
    const file = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const longer = [...story(), ai('新设备上又聊了一句', leaf('l5', '新的摘要'))] as Rec[];
    longer[0].chat_metadata.prism_book_outline.active.currentChapter = 2;
    const device = makeDevice().character('说书人.png', '说书人', { [CHAT]: longer });
    expect(await put(device, file)).toMatchObject({ added: [], skipped: 1 });
    // 备份里多了一份札记:本机没有,就不能算已经有了
    const noted = oldDevice();
    (noted.chats.get('说书人.png')!.get(CHAT)![0] as Rec).chat_metadata.prism_book_notes.records.push({ ...NOTE.records[0], id: 'n2', text: '后来写的札记' });
    expect((await put(device, await take(noted.use().open('说书人.png', CHAT), 'chat'))).added).toHaveLength(1);
    // 新确认的安排同理;本机把安排标成已完成的不算不同
    const decided = (status: string) => { const lines = clone(story()) as Rec[]; lines[0].chat_metadata.prism_book_notes.decisions = [{ id: 'd1', noteId: 'n1', questionId: 'q', text: '安排', status, createdAt: 1 }]; return lines; };
    expect(containsChat(longer, decided('pending'))).toBe(false);
    expect(containsChat([...decided('completed'), ai('又聊了一句')], decided('pending'))).toBe(true);
  });

  it('旧设备上改过名的角色卡：文件名照旧，上传时不带 JSON 的内容类型', async () => {
    const device = makeDevice();
    await put(device, await take(makeDevice().character('旧名字.png', '说书人', { [CHAT]: story() })));
    expect([...device.cards.keys()]).toEqual(['旧名字.png']);
    expect(device.names('旧名字.png')).toEqual([CHAT]);
    const upload = device.requests.find(r => r.url === '/api/characters/import')!;
    expect(upload.headers).toEqual({ 'X-CSRF-Token': 't' });
    expect(device.requests.find(r => r.url === '/api/chats/save')!.headers['Content-Type']).toBe('application/json');
  });

  it('只差大小写的两个聊天名（安卓、Linux 上可以有）：都带过来，不互相覆盖', async () => {
    const device = makeDevice();
    await put(device, await take(makeDevice().character('甲.png', '甲', { Chat: chatFile([ai('大写的')]), chat: chatFile([ai('小写的')]) })));
    expect(device.names('甲.png')).toEqual(['Chat', 'chat（导入）']);
  });

  it('同名角色用了别的头像文件：放进这个角色，不再加一张卡', async () => {
    const device = makeDevice().character('说书人2.png', '说书人');
    const result = await put(device, await take(oldDevice()));
    expect(result.characters).toEqual([]);
    expect(device.names('说书人2.png')).toHaveLength(2);
    expect(device.cards.get('说书人2.png')!.chat).toBe('');
  });

  it('头像文件名相同、其实是另一个角色：不覆盖，另加一张卡', async () => {
    const device = makeDevice().character('说书人.png', '别的角色');
    const result = await put(device, await take(oldDevice()));
    expect(result.characters).toEqual(['说书人']);
    expect(device.cards.get('说书人.png')).toEqual({ name: '别的角色', chat: '' });
    expect(device.names('说书人1.png')).toEqual(['旧聊天', CHAT]);
  });

  it('备份里有两张重名的卡：各是各的，不并到一起', async () => {
    const source = makeDevice().character('甲1.png', '甲', { 第二张: chatFile([ai('第二张卡的聊天')]) }).character('甲.png', '甲', { 第一张: chatFile([ai('第一张卡的聊天')]) });
    const file = await take(source);
    const fresh = makeDevice();
    expect((await put(fresh, file)).characters).toEqual(['甲', '甲']);
    expect([fresh.names('甲.png'), fresh.names('甲1.png')]).toEqual([['第一张'], ['第二张']]);
    // 本机已有其中一张:另一张照样新加;TT 酒馆不指定文件名,按先后也对得上
    const half = makeDevice(true).character('甲.png', '甲');
    expect((await put(half, file)).characters).toEqual(['甲']);
    expect([half.names('甲.png'), half.names('甲1.png')]).toEqual([['第一张'], ['第二张']]);
    // 本机只有一张、文件名都对不上:只对应其中一张
    const other = makeDevice().character('甲9.png', '甲');
    expect((await put(other, file)).characters).toHaveLength(1);
    expect([...other.cards.keys()].map(avatar => other.names(avatar).length)).toEqual([1, 1]);
  });

  it('没有角色卡、这里也没有这个角色：说明原因，其余照常', async () => {
    const source = oldDevice().character('乙.png', '乙', { 聊天: chatFile([ai('正文', undefined, '乙')]) });
    source.failWhen((url, body) => url === '/api/characters/export' && body.avatar_url === '说书人.png' ? 500 : undefined);
    const device = makeDevice();
    const result = await put(device, await take(source));
    expect(result.problems).toEqual([{ what: '说书人的 2 个聊天', error: '这台设备上没有这个角色，请先导入角色卡' }]);
    expect(device.names('乙.png')).toEqual(['聊天']);
    // 角色卡加不进来:写明聊天也没有导入
    const refuses = makeDevice();
    refuses.failWhen(url => url === '/api/characters/import' ? 500 : undefined);
    const refused = await put(refuses, await take(source));
    expect(refused.problems).toEqual([{ what: '乙的角色卡和 1 个聊天', error: '酒馆返回 HTTP 500' }, { what: '说书人的 2 个聊天', error: '这台设备上没有这个角色，请先导入角色卡' }]);
    expect(refuses.writes()).toBe(0);
  });

  it('坏掉的行略过并计数，丢了的文件记下来', async () => {
    const file = await repack(await take(oldDevice()), (name, data) => {
      if (name.includes('旧聊天.jsonl')) return null;
      return name.endsWith(`${CHAT}.jsonl`) ? [name, new TextEncoder().encode(text(data).replace(/\n(?=[^\n]*第二段正文)/, '\n{"断了": \n'))] : [name, data];
    });
    const device = makeDevice();
    const result = await put(device, file);
    expect(result).toMatchObject({ broken: 1, problems: [{ what: '说书人的聊天「旧聊天」', error: '备份里没有这个文件' }] });
    expect(withoutIntegrity(device.file('说书人.png', CHAT))).toEqual(withoutIntegrity(story()));
  });

  it('TT 酒馆会去掉聊天名末尾的 .jsonl：先去掉再核对重名，不盖掉已有的', async () => {
    const file = await take(makeDevice().character('甲.png', '甲', { '存档1.jsonl': chatFile([ai('旧设备的存档')]) }));
    const own = chatFile([ai('这台设备上另一份存档')]);
    const device = makeDevice(true).character('甲.png', '甲', { 存档1: own });
    expect((await put(device, file)).added).toMatchObject([{ name: '存档1（导入）' }]);
    expect(device.file('甲.png', '存档1')).toEqual(own);
    // 导入后接着聊,再导入一次:认得出已经有了
    device.chats.get('甲.png')!.get('存档1（导入）')!.push(ai('又聊了一句'));
    expect(await put(device, file)).toMatchObject({ added: [], skipped: 1 });
    expect(device.file('甲.png', '存档1（导入）')).toHaveLength(3);
  });

  it('没核对出重名时（列表读错、别的窗口刚写的）不覆盖：写之前先按名字读一次，酒馆再按写入核对码拒绝', async () => {
    const file = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const own = chatFile([ai('这台设备上的')], { integrity: 'mine' });
    const old = clone(own) as Rec[];
    delete old[0].chat_metadata.integrity; // 更早的酒馆写的文件没有核对码
    for (const [mine, blind] of [[own, false], [own, true], [old, false]] as const) {
      const device = makeDevice().character('说书人.png', '说书人', { [CHAT]: mine as unknown[] });
      device.failWhen((url, body) => url === '/api/characters/chats' ? Response.json({ error: true }) : blind && body.allow_not_found ? Response.json([]) : undefined);
      const result = await put(device, file);
      expect(result).toMatchObject({ added: [], problems: [{ what: `说书人的聊天「${CHAT}」`, error: '这台设备上已经有同名的聊天，没有覆盖' }] });
      expect(device.file('说书人.png', CHAT)).toEqual(mine);
      expect(device.writes()).toBe(blind ? 1 : 0);
    }
  });

  it('本机同名的那份坏了、读不出来：备份里的另存一份，坏的不动', async () => {
    const file = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const device = makeDevice(true).character('说书人.png', '说书人', { [CHAT]: chatFile([ai('坏的')]) });
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name === CHAT ? brokenLine() : undefined);
    expect((await put(device, file)).added).toMatchObject([{ name: `${CHAT}（导入）` }]);
  });

  it('别的窗口刚加的同名角色卡，这个页面还不知道：不覆盖，另加一张', async () => {
    const device = makeDevice().character('甲.png', '甲').use();
    device.cards.set('说书人.png', { name: '说书人', chat: '', from: '另一个窗口改过的' });
    const result = await put(device, await take(oldDevice()));
    expect(result.characters).toEqual(['说书人']);
    expect(device.cards.get('说书人.png')).toMatchObject({ from: '另一个窗口改过的' });
    expect(device.names('说书人1.png')).toHaveLength(2);
  });

  it('新加的角色接在列表末尾，正打开着的聊天还是原来那个角色的', async () => {
    const device = makeDevice().character('赵.png', '赵', { 正在聊: chatFile([ai('正文')]) }).use().open('赵.png', '正在聊');
    const result = await put(device, await take(oldDevice()));
    expect(result.refresh).toBe(false);
    expect(device.listed.map(c => `${c.avatar} ${c.name} ${c.chat}`)).toEqual(['赵.png 赵 正在聊', `说书人.png 说书人 ${CHAT}`]);
    expect(device.state).toMatchObject({ characterId: 0, chatId: '正在聊' });
    expect(device.getCharacters).not.toHaveBeenCalled();
  });

  it('酒馆不能单独载入角色、或没读出来时，提醒刷新页面，列表里不留空的一项', async () => {
    const file = await take(oldDevice());
    const device = makeDevice().character('甲.png', '甲').use();
    __setHostScript({});
    expect((await restore(await openSource(file), { settings: false }, hooks())).refresh).toBe(true);
    const other = makeDevice().character('甲.png', '甲').use();
    __setHostScript({ getOneCharacter: async () => {} });
    const result = await restore(await openSource(file), { settings: false }, hooks());
    expect(result.refresh).toBe(true);
    expect([device.listed.length, other.listed.length]).toEqual([1, 1]);
    const offline = makeDevice().character('甲.png', '甲').use();
    __setHostScript({ getOneCharacter: async () => { throw new TypeError('Failed to fetch'); } });
    expect((await restore(await openSource(file), { settings: false }, hooks())).refresh).toBe(true);
    expect(offline.listed).toHaveLength(1);
    expect(importNotice(result).text).toContain('新加的角色要刷新页面才会出现在角色列表里。');
  });

  it('角色名本身以 .png 结尾：聊天放进对的文件夹', async () => {
    const source = makeDevice().character('图.png.png', '图.png', { 聊天: chatFile([ai('正文')]) });
    const device = makeDevice();
    await put(device, await take(source));
    expect(device.names('图.png.png')).toEqual(['聊天']);
    expect(device.names('图.png')).toEqual([]);
  });

  it('包里的设置坏了：聊天照样导入，说明设置没有导入；设置很大时照常导入', async () => {
    const source = oldDevice();
    source.settings.baibai_book = { ...clone(apiSettings), keepRecent: 9, varsGlobalTemplate: { json: {}, meaning: '很长的说明'.repeat(500_000), rule: '' } };
    const file = await take(source);
    expect((await openSource(file)).settings?.settings.baibai_book).toMatchObject({ keepRecent: 9 });
    const broken = await repack(file, (name, data) => [name, name === SETTINGS_FILE ? new TextEncoder().encode('{坏了') : data]);
    const result = await put(makeDevice(), broken);
    expect(result.added).toHaveLength(2);
    expect(result.problems).toEqual([{ what: '宝书设置', error: '文件不是有效的 JSON' }]);
  });

  it('设置认不出来、一项也没导入时，也要说', async () => {
    const source = oldDevice();
    source.settings.prism_book_notes_settings = { version: 99, channel: {} };
    const result = await put(makeDevice(), await take(source));
    expect(result.added).toHaveLength(2);
    expect(importNotice(result)).toEqual({ tone: 'warn', text: expect.stringMatching(/^已导入 2 个聊天（.*这些设置没有导入，保持原样：札记设置（文件里这一项的格式或版本认不出来）。$/) });
  });

  it('酒馆拒绝的跳过，接着写其余的；连不上了才停，已经写好的留着，角色照样收尾', async () => {
    const files = Object.fromEntries(['一', '二', '三', '四', '五', '六'].map(name => [name, chatFile([ai(`${name}的正文`)])]));
    const file = await take(makeDevice().character('甲.png', '甲', files, '一'));
    const refuses = makeDevice();
    refuses.failWhen((url, body) => url === '/api/chats/save' && body.file_name !== '六' ? 500 : undefined);
    expect(await put(refuses, file)).toMatchObject({ added: [{ name: '六' }], problems: { length: 5 } });
    const device = makeDevice();
    device.failWhen((url, body) => url === '/api/chats/save' && body.file_name !== '一' ? new TypeError('Failed to fetch') : undefined);
    const result = await put(device, file);
    expect(device.names('甲.png')).toEqual(['一']);
    expect(result.added).toHaveLength(1);
    expect(result.problems.at(-1)).toEqual({ what: '其余的聊天', error: '连不上酒馆服务器，已经停下来' });
    expect(device.writes()).toBe(4);
    expect(device.cards.get('甲.png')!.chat).toBe('一');
  });

  it('中途停止：不再写，已经写好的留着，设置不导入', async () => {
    const source = oldDevice();
    source.settings.baibai_book = { keepRecent: 7 };
    const file = await take(source);
    const device = makeDevice().use();
    const control = new AbortController();
    device.failWhen(url => { if (url === '/api/chats/save') control.abort(); return undefined; });
    const result = await restore(await openSource(file), { settings: true }, hooks(control.signal));
    expect(result.stopped).toBe(true);
    expect(result.settings).toBeNull();
    expect(device.writes()).toBe(1);
  });

  it('解开后重新打包、外面多套了一层文件夹的也认', async () => {
    const file = await repack(await take(oldDevice()), (name, data) => [`棱镜宝书备份/${name}`, data]);
    const device = makeDevice();
    expect((await put(device, file)).added).toHaveLength(2);
  });

  it('TT 酒馆：不指定角色卡文件名，变量模板跟着换到新文件名下', async () => {
    const source = makeDevice().character('旧名字.png', '说书人', { [CHAT]: story() });
    source.settings.baibai_book = { ...clone(apiSettings), varsTemplateByChar: { '旧名字.png': { json: { 好感: 1 }, meaning: '好感度', rule: '' } } };
    const file = await take(source);
    const device = makeDevice(true);
    const result = await put(device, file);
    const upload = device.requests.find(r => r.url === '/api/characters/import')!;
    expect(upload.body.has('preserved_name')).toBe(false);
    expect(device.names('说书人.png')).toEqual([CHAT]);
    expect(result.settings?.result.failed).toEqual([]);
    expect(Object.keys(apiSettings.varsTemplateByChar)).toEqual(['说书人.png']);
  });

  it('不要设置时不导入设置', async () => {
    const source = oldDevice();
    source.settings.baibai_book = { ...clone(apiSettings), keepRecent: 9 };
    const file = await take(source);
    expect((await put(makeDevice(), file, false)).settings).toBeNull();
    expect(apiSettings.keepRecent).not.toBe(9);
    expect((await put(makeDevice(), file, true)).settings?.result.applied).toHaveLength(1);
    expect(apiSettings.keepRecent).toBe(9);
  });
});

describe('选中的文件', () => {
  const jsonl = (lines: unknown[]) => lines.map(line => JSON.stringify(line)).join('\n');

  it('酒馆自己导出的聊天：放进同名的角色，正打开着的那个优先', async () => {
    const file = new File([jsonl(story())], `${CHAT}.jsonl`);
    const device = makeDevice().character('说书人.png', '说书人').character('说书人1.png', '说书人').use().open('说书人1.png', '别的');
    const result = await put(device, file);
    expect(result.added).toMatchObject([{ avatar: '说书人1.png', name: CHAT, counts: { leaves: 3, summaries: 1 } }]);
    expect(await put(makeDevice(), file)).toMatchObject({ added: [], problems: [{ what: '说书人的 1 个聊天' }] });
    // 旧版酒馆在文件头里写着角色名;没有文件头的更早的文件也认
    const old = await openSource(new File([jsonl([{ user_name: '我', character_name: '旧角色', chat_metadata: {} }, ...story().slice(1)])], '旧.jsonl'));
    expect(old.characters[0]).toMatchObject({ name: '旧角色', chats: [{ name: '旧' }] });
    expect((await openSource(new File([jsonl(story().slice(1))], '无头.jsonl'))).characters[0].name).toBe('说书人');
  });

  it('群聊的记录说明导不进来，不塞进某个成员的单人聊天', async () => {
    const group = chatFile([user('大家好'), { ...ai('我先说', undefined, '甲'), original_avatar: '甲.png' } as never, { ...ai('轮到我了', undefined, '乙'), original_avatar: '乙.png' } as never]);
    makeDevice().character('甲.png', '甲').use();
    await expect(openSource(new File([jsonl(group)], '群聊.jsonl'))).rejects.toThrow('这是群聊的记录');
    // 群里有旁白的也是群聊;单人聊天里用 /sendas 加了一句的不是
    const narrated = [...group, { name: 'System', is_user: false, is_system: false, mes: '夜深了', extra: { type: 'narrator' } }];
    await expect(openSource(new File([jsonl(narrated)], '群聊.jsonl'))).rejects.toThrow('这是群聊的记录');
    const single = [...story(), { ...ai('你好', undefined, '路人甲'), original_avatar: 'none' }];
    expect((await openSource(new File([jsonl(single)], '单人.jsonl'))).characters[0].name).toBe('说书人');
  });

  it('设置备份：只有设置', async () => {
    const device = makeDevice().use();
    device.settings.baibai_book = { keepRecent: 5 };
    const { buildSettingsBackup } = await import('@/settingsBackup');
    const source = await openSource(new File([JSON.stringify(buildSettingsBackup(device.settings), null, 2)], '棱镜宝书设置.json'));
    expect(source).toMatchObject({ characters: [], settings: { format: 'prism-book-settings' } });
  });

  it('认不出的文件说清楚该选哪个', async () => {
    const other = new ZipWriter();
    await other.add('readme.txt', new TextEncoder().encode('别的压缩包'));
    await expect(openSource(new File([other.finish()], 'a.zip'))).rejects.toThrow('这个压缩包不是棱镜宝书的备份。请选择在旧设备的「设置 → 数据与迁移 → 换设备」里导出的 .zip 文件');
    await expect(openSource(new File(['随便写点什么'], 'a.txt'))).rejects.toThrow('认不出这个文件');
    await expect(openSource(new File(['{"a":1}'], 'a.json'))).rejects.toThrow('认不出这个文件');
    await expect(openSource(new File([jsonl(chatFile([user('只有我说话')]))], 'a.jsonl'))).rejects.toThrow('看不出这份聊天是哪个角色的');
    const newer = await repack(await take(oldDevice()), (name, data) => [name, name === MANIFEST_FILE ? new TextEncoder().encode(text(data).replace('"version": 1', '"version": 2')) : data]);
    await expect(openSource(newer)).rejects.toThrow('来自更新的棱镜宝书');
  });
});

describe('这台设备上是不是已经有了', () => {
  const change = (edit: (copy: Rec[]) => void) => { const copy = clone(story()) as Rec[]; edit(copy); return copy; };

  it('正文、各页回复、番外标记、摘要、总结、手动修改、札记、规划有一样不同，就不算已经有', () => {
    expect(containsChat(story(), story())).toBe(true);
    const edits: Array<(copy: Rec[]) => void> = [
      c => { c[2].mes = '改过的正文'; }, c => { c[2].is_user = true; }, c => { c[2].swipe_id = 1; }, c => { c[2].swipes = []; }, c => { c[2].swipes = ['另一页改过']; }, c => { c[2].extra.bbs_omit = true; }, c => { c.pop(); },
      c => { delete c[2].extra.bbs_leaf; }, c => { c[2].extra.bbs_leaf.text = '改过的摘要'; }, c => { c[2].extra.bbs_leaf.id = '重新摘要'; }, c => { c[2].extra.bbs_leaf.delta = { time: '变了' }; },
      c => { c[0].chat_metadata.baibai_book.summaries = []; }, c => { c[0].chat_metadata.baibai_book.summaries[0].text = '改过的总结'; },
      c => { delete c[0].chat_metadata.prism_book_notes; }, c => { c[0].chat_metadata.prism_book_outline.active.title = '改过的规划'; },
    ];
    for (const edit of edits) expect(containsChat(change(edit), story()), edit.toString()).toBe(false);
    const manual = change(c => { c[2].extra.bbs_leaf.manualOps = { items: { add: [{ name: '伞' }] } }; });
    expect(containsChat(story(), manual)).toBe(false);
    // 另一页回复和它上面的摘要也要在
    const pages = change(c => { c[2].swipes = [c[2].mes, '另一页']; c[2].swipe_info = [{ extra: {} }, { extra: { bbs_leaf: leaf('l9', '另一页的摘要', { swipe: 1 }) } }]; });
    expect(containsChat(story(), pages)).toBe(false);
    expect(containsChat(pages, story())).toBe(true);
    expect(containsChat(change(c => { c[2].swipes = [c[2].mes, '另一页']; }), pages)).toBe(false);
    expect(containsChat(pages, pages)).toBe(true);
    const template = change(c => { c[0].chat_metadata.baibai_book.varsTemplate = { json: { 好感: 0 }, meaning: '', rule: '' }; });
    expect(containsChat(story(), template)).toBe(false);
    const empty = change(c => { c[0].chat_metadata.baibai_book.varsTemplate = { json: {}, meaning: '', rule: '' }; });
    expect(containsChat(story(), empty)).toBe(true);
  });

  it('导入后插件自己补的档案、酒馆写的文件头不算不同', () => {
    const opened = change(c => { c[2].extra.bbs_leaf.enriched = [{ name: '说书人' }]; c[0].chat_metadata.integrity = 'x'; c[0].chat_metadata.prism_book_npc_enrich = {}; });
    expect(containsChat(opened, story())).toBe(true);
  });

  it('另起的名字不和已有的重复，不分大小写；太长的截短到酒馆能存的长度', () => {
    expect(freeName('聊天', new Set())).toBe('聊天');
    expect(freeName('Chat', new Set(['chat']))).toBe('Chat（导入）');
    expect(freeName('聊天（导入）', new Set(['聊天（导入）', '聊天']))).toBe('聊天（导入 2）');
  });

  it('太长的名字截短到酒馆能存的长度，截短不算同名', async () => {
    const file = await take(makeDevice().character('甲.png', '甲', { ['长'.repeat(83)]: chatFile([ai('一份')]) }));
    const device = makeDevice();
    const first = await put(device, file);
    expect(first.added).toMatchObject([{ name: '长'.repeat(73), renamed: false }]);
    expect(await put(device, file)).toMatchObject({ added: [], skipped: 1 });
    device.chats.get('甲.png')!.set('长'.repeat(73), chatFile([ai('另一份')]));
    const [again] = (await put(device, file)).added;
    expect(again).toMatchObject({ name: `${'长'.repeat(73)}（导入）`, renamed: true });
    expect(new TextEncoder().encode(`${again.name}.jsonl`).length).toBeLessThan(255);
  });

  it('数量按摘要页的口径：番外楼和翻到别的分页的摘要不算', () => {
    expect(countChat(story())).toEqual({ floors: 5, leaves: 3, summaries: 1, notes: 1 });
    expect(countChat(change(c => { c[2].swipe_id = 1; })).leaves).toBe(2);
    expect(countChat([])).toEqual({ floors: 0, leaves: 0, summaries: 0, notes: 0 });
  });
});

describe('进度和结果', () => {
  const stubDownload = () => {
    const clicks: Array<{ download: string; href: string }> = [];
    vi.stubGlobal('document', { createElement: () => { const a = { href: '', download: '', click: () => { clicks.push({ download: a.download, href: a.href }); } }; return a; } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:backup');
    return clicks;
  };

  it('导出：下载文件并写明里面有什么；进行中不能再开始一次', async () => {
    const clicks = stubDownload();
    const device = oldDevice().use().open('说书人.png', CHAT);
    const first = exportChats('chat');
    expect(transferState.running).toBe('export');
    await exportChats('all');
    await first;
    expect(clicks).toEqual([{ href: 'blob:backup', download: expect.stringMatching(/^棱镜宝书备份-说书人-.*\.zip$/) }]);
    expect(transferState).toMatchObject({ running: '', progress: '', notice: { tone: 'ok', text: expect.stringMatching(/^已导出 棱镜宝书备份-说书人-.*\.zip（摘要 3 条、总结 1 条、札记 1 份）。$/) } });
    expect(device.requests.filter(r => r.url === '/api/chats/get')).toHaveLength(1);
  });

  it('导出全部有漏的，在哪一页都会提醒', async () => {
    stubDownload();
    const device = oldDevice().use();
    const said: string[] = [];
    Object.assign(window, { toastr: { success: (t: string) => said.push('成功 ' + t), warning: (t: string) => said.push('提醒 ' + t) } });
    await exportChats('all');
    device.failWhen((url, body) => url === '/api/chats/get' && body.file_name === '旧聊天' ? 500 : undefined);
    await exportChats('all');
    expect(said).toEqual(['成功 全部聊天已导出。', '提醒 已导出，有 1 项没有成功，见设置页「换设备」。']);
  });

  it('内容正在传的时候也停得下来', async () => {
    stubDownload();
    const device = oldDevice().use();
    // 响应头到了,内容一直传不完;取消请求时浏览器让读取正文失败
    device.failWhen((url, _body, signal) => url === '/api/chats/get' ? new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('[')); signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); },
    })) : undefined);
    const running = exportChats('all');
    await vi.waitFor(() => expect(device.requests.some(r => r.url === '/api/chats/get')).toBe(true));
    stopTransfer();
    await running;
    expect(transferState).toMatchObject({ running: '', notice: { text: '已停止，没有导出文件。' } });
  });

  it('导出失败、停止都有话说', async () => {
    const clicks = stubDownload();
    const device = oldDevice().use();
    await exportChats('chat');
    expect(transferState.notice).toEqual({ tone: 'error', text: '导出失败：请先打开要导出的聊天。' });
    device.failWhen(url => { if (url === '/api/chats/get') stopTransfer(); return undefined; });
    await exportChats('all');
    expect(transferState.notice).toEqual({ tone: 'warn', text: '已停止，没有导出文件。' });
    expect(clicks).toEqual([]);
  });

  it('只导入一个聊天时直接打开它；有好几个时不切换', async () => {
    const single = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const all = await take(oldDevice());
    const device = makeDevice().character('甲.png', '甲', { 正在聊: chatFile([ai('正文')]) }).use().open('甲.png', '正在聊');
    await importChats((await readSource(single))!, { settings: false });
    expect(device.state).toMatchObject({ characterId: 1, chatId: CHAT });
    expect(transferState.notice).toEqual({ tone: 'ok', text: '已导入 1 个聊天（摘要 3 条、总结 1 条、札记 1 份），新加了 1 个角色。' });
    const other = makeDevice().character('甲.png', '甲', { 正在聊: chatFile([ai('正文')]) }).use().open('甲.png', '正在聊');
    await importChats((await readSource(all))!, { settings: false });
    expect(other.state).toMatchObject({ characterId: 0, chatId: '正在聊' });
  });

  it('切走之前先把原来的聊天存好', async () => {
    const single = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    const device = makeDevice().character('甲.png', '甲', { 正在聊: chatFile([ai('正文')]) }).use().open('甲.png', '正在聊');
    device.messages[0].extra = { bbs_leaf: leaf('刚写好', '还没存进文件的摘要') };
    await importChats((await readSource(single))!, { settings: false });
    expect(device.state.chatId).toBe(CHAT);
    expect((device.file('甲.png', '正在聊')![1] as Rec).extra.bbs_leaf.text).toBe('还没存进文件的摘要');
  });

  it('正在生成、写摘要、写札记时不切走，说明在哪里打开', async () => {
    const single = await take(oldDevice().use().open('说书人.png', CHAT), 'chat');
    for (const [busy, done] of [
      [() => vi.stubGlobal('document', { body: { dataset: { generating: 'true' } } }), () => vi.stubGlobal('document', undefined)],
      [() => { engineState.running = true; }, () => { engineState.running = false; }],
      [() => { notesRun.busy = true; }, () => { notesRun.busy = false; }],
      [() => { worldbookRun.busy = true; }, () => { worldbookRun.busy = false; }],
      [() => { outlineRun.busy = true; }, () => { outlineRun.busy = false; }],
      [() => { npcRefileState.running = true; }, () => { npcRefileState.running = false; }],
    ]) {
      const device = makeDevice().character('甲.png', '甲', { 正在聊: chatFile([ai('正文')]) }).use().open('甲.png', '正在聊');
      busy();
      await importChats((await readSource(single))!, { settings: false });
      done();
      expect(device.state).toMatchObject({ characterId: 0, chatId: '正在聊' });
      expect(transferState.notice).toEqual({ tone: 'ok', text: '已导入 1 个聊天（摘要 3 条、总结 1 条、札记 1 份），新加了 1 个角色。在酒馆的「管理聊天文件」里可以打开它。' });
    }
  });

  it('选错文件时说明原因', async () => {
    makeDevice().use();
    expect(await readSource(new File(['x'], 'a.txt'))).toBeUndefined();
    expect(transferState.notice?.text).toMatch(/^导入失败：认不出这个文件。请选择.*\.zip 文件。$/);
    const reading = readSource(new File([story().map(line => JSON.stringify(line)).join('\n')], '聊天.jsonl'));
    stopTransfer();
    expect(await reading).toBeUndefined();
    expect(transferState.notice).toEqual({ tone: 'warn', text: '已停止，没有导入。' });
  });

  it('酒馆正在生成、切不过去时返回没有打开', async () => {
    const device = oldDevice().character('乙.png', '乙', { 聊天: chatFile([ai('正文')]) }).use().open('说书人.png', CHAT);
    expect(await openChat('没有.png', '聊天')).toBe(false);
    device.state.busy = true;
    expect(await openChat('乙.png', '聊天')).toBe(false);
    device.state.busy = false;
    expect(await openChat('乙.png', '聊天')).toBe(true);
    expect(await openChat('说书人.png', '旧聊天')).toBe(true);
    expect(device.state).toMatchObject({ characterId: 0, chatId: '旧聊天' });
    device.state.stuck = true;
    expect(await openChat('说书人.png', CHAT)).toBe(false);
  });

  it('结果写清楚新增、跳过、改名、没成功的', () => {
    const counts = { floors: 9, leaves: 4, summaries: 0, notes: 0 };
    const none = { added: [], counts: { floors: 0, leaves: 0, summaries: 0, notes: 0 }, skipped: 0, characters: [], refresh: false, broken: 0, problems: [], settings: null, stopped: false };
    const one = (name: string, renamed = false) => ({ avatar: 'a.png', character: '甲', name, counts, renamed });
    expect(importNotice({ ...none, skipped: 1 })).toEqual({ tone: 'ok', text: '这个聊天这台设备上已经有了，没有重复导入。' });
    expect(importNotice({ ...none, skipped: 3 }).text).toBe('这 3 个聊天这台设备上已经有了，没有重复导入。');
    expect(importNotice(none).text).toBe('没有需要导入的内容，都和这台设备上的一样。');
    expect(importNotice({ ...none, counts, added: [one('聊天（导入）', true)] }).text).toBe('已导入 1 个聊天（摘要 4 条）。和已有的同名、内容不同，另存为「聊天（导入）」。');
    expect(importNotice({ ...none, counts, added: [one('一'), one('二（导入）', true), one('三（导入）', true)], skipped: 2, broken: 1, stopped: true })).toEqual({
      tone: 'warn', text: '已停止。已导入 3 个聊天（摘要 4 条）。另有 2 个这台设备上已经有了，没有重复导入。其中 2 个和已有的同名、内容不同，另存为「二（导入）」等。有 1 行读不出来，已略过。',
    });
    const problems = Array.from({ length: 7 }, (_, i) => ({ what: `聊天${i + 1}`, error: '坏了' }));
    expect(importNotice({ ...none, problems })).toEqual({ tone: 'error', text: '没有导入：聊天1（坏了）；聊天2（坏了）；聊天3（坏了）；聊天4（坏了）；聊天5（坏了）；另有 2 项。' });
    const result = { blob: new Blob(), name: '备份.zip', characters: 2, chats: 5, counts, problems: problems.slice(0, 1) };
    expect(exportNotice(result, false)).toEqual({ tone: 'warn', text: '已导出 备份.zip（2 个角色的 5 个聊天，摘要 4 条）。没有导出：聊天1（坏了）。' });
    expect(exportNotice({ ...result, problems: [] }, true)).toMatchObject({ tone: 'busy', text: expect.stringMatching(/^已交给 TT 酒馆保存 备份\.zip（.*）。.*「导出完成」/) });
  });
});
