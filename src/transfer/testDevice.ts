/**
 * 测试用的「一台设备」:在内存里按酒馆的做法存角色卡和聊天文件(见 host.ts 用到的几个地址),不连网络。照着真酒馆的几处:
 * 没有聊天文件夹时 /api/characters/chats 返回 { error: true };读不到的聊天返回空数组;写聊天就是整份覆盖,
 * 不带 force 时先比文件头里的核对码,对不上回 400;存盘存的是页面里的消息,不管它是不是空的,存不成也不报错;
 * 导入角色卡时重名的在后面加数字,指定文件名就覆盖;TT 酒馆把聊天名末尾的 .jsonl 去掉一次。
 */
import { vi } from 'vitest';
import type { LeafExtra } from '@/memory/types';
import type { STContext, STMessage } from '@/st/context';
import { __setHostScript } from './host';

type Rec = Record<string, any>;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const leaf = (id: string, text: string, extra: Partial<LeafExtra> = {}): LeafExtra => ({ id, text, delta: {}, createdAt: 1, v: 1, swipe: 0, ...extra });
export const ai = (mes: string, bbs_leaf?: LeafExtra, name = '说书人'): STMessage => ({ name, is_user: false, is_system: false, mes, swipe_id: 0, swipes: [mes], extra: bbs_leaf ? { bbs_leaf } : {} });
export const user = (mes: string): STMessage => ({ name: '我', is_user: true, is_system: false, mes, extra: {} });
export const summary = (id: string, text: string, childIds: string[], level = 1) => ({ id, text, level, createdAt: 2, auto: true, childIds, timeStart: '2020年1月1日 08:00', timeEnd: '2020年1月2日 20:00' });
/** 一份酒馆聊天文件的全部内容 */
export const chatFile = (messages: STMessage[], metadata: Rec = {}): unknown[] => [{ chat_metadata: { integrity: 'old-device', ...metadata }, user_name: 'unused', character_name: 'unused' }, ...messages];

export function makeDevice(tauri = false) {
  const cards = new Map<string, { name: string; chat: string; from?: string }>();
  const chats = new Map<string, Map<string, unknown[]>>();
  const requests: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  /** 让某个请求失败:返回状态码、抛出网络错误,或者直接给出这个回复 */
  let fault: ((url: string, body: any, signal: AbortSignal) => number | Error | Response | undefined) | undefined;
  const settings: Rec = {};
  const state = {
    characterId: undefined as number | undefined, chatId: undefined as string | undefined, groupId: undefined as string | undefined,
    /** 正在生成,切不了角色 */
    busy: false,
    /** 打开聊天不起作用 */
    stuck: false,
    /** 接下来几次存盘悄悄不成功 */
    unsaved: 0,
  };
  /** 页面里的角色列表和正打开着的聊天 */
  const listed: Array<{ avatar: string; name: string; chat: string }> = [];
  const messages: STMessage[] = [];
  let metadata: Rec = {};
  const disk = (name: string) => (tauri ? name.replace(/\.jsonl$/, '') : name).replace(/[\\/:*?"<>|]/g, '');
  const at = (avatar: string, name: string) => chats.get(avatar)?.get(disk(name));
  const write = (avatar: string, name: string, lines: unknown[]) => { chats.set(avatar, (chats.get(avatar) ?? new Map<string, unknown[]>()).set(disk(name), clone(lines))); };
  const load = () => {
    const lines = clone(at(listed[state.characterId!]?.avatar, state.chatId!) ?? []) as Rec[];
    metadata = lines[0]?.chat_metadata ?? {};
    messages.splice(0, messages.length, ...lines.slice(1) as unknown as STMessage[]);
  };
  const png = (card: Rec) => new Uint8Array([...PNG, ...new TextEncoder().encode(JSON.stringify(card))]);

  async function handle(url: string, body: any): Promise<unknown> {
    switch (url) {
      case '/api/characters/chats': {
        const found = chats.get(body.avatar_url);
        return found ? [...found.keys()].map(name => ({ file_name: `${name}.jsonl`, file_id: name })) : { error: true };
      }
      case '/api/chats/get': return clone(at(body.avatar_url, body.file_name) ?? []);
      case '/api/chats/save': {
        const old = (at(body.avatar_url, body.file_name)?.[0] as Rec | undefined)?.chat_metadata?.integrity;
        if (!body.force && old && old !== body.chat[0]?.chat_metadata?.integrity) return Response.json({ error: 'integrity' }, { status: 400 });
        write(body.avatar_url, body.file_name, body.chat);
        return { ok: true };
      }
      case '/api/characters/get': return cards.has(body.avatar_url) ? { avatar: body.avatar_url, ...cards.get(body.avatar_url) } : new Response('', { status: 404 });
      case '/api/characters/export': {
        const { chat: _chat, ...card } = cards.get(body.avatar_url)!;
        return png(card);
      }
      case '/api/characters/import': {
        const card = JSON.parse(new TextDecoder().decode(new Uint8Array(await (body.get('avatar') as File).arrayBuffer()).slice(PNG.length)));
        const keep = body.get('preserved_name');
        let file = keep ? String(keep).replace(/\.png$/, '') : card.name;
        for (let i = 1; !keep && cards.has(`${file}.png`); i++) file = card.name + i;
        cards.set(`${file}.png`, { ...card, chat: `${card.name} - 新聊天` });
        return { file_name: file };
      }
      case '/api/characters/merge-attributes': Object.assign(cards.get(body.avatar)!, { chat: body.chat }); return new Response('OK');
      default: throw new Error(`没有准备的接口：${url}`);
    }
  }
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body instanceof FormData ? init.body : JSON.parse(String(init.body));
    requests.push({ url, body, headers: { ...(init.headers as Record<string, string>) } });
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const failure = fault?.(url, body, init.signal!);
    if (failure instanceof Error) throw failure;
    if (failure instanceof Response) return failure;
    if (failure) return new Response('', { status: failure });
    const result = await handle(url, body);
    if (result instanceof Response) return result;
    return result instanceof Uint8Array ? new Response(result as Uint8Array<ArrayBuffer>) : Response.json(result);
  });
  const saveChat = vi.fn(async () => {
    if (state.unsaved > 0) { state.unsaved--; return; }
    if (state.groupId || state.characterId === undefined) return;
    write(listed[state.characterId].avatar, state.chatId!, [{ chat_metadata: metadata, user_name: 'unused', character_name: 'unused' }, ...messages]);
  });
  const getCharacters = vi.fn(async () => { listed.splice(0, listed.length, ...[...cards].map(([avatar, card]) => ({ avatar, name: card.name, chat: card.chat }))); });
  const context = (): STContext => ({
    chat: messages, chatMetadata: metadata, characters: listed, characterId: state.characterId, groupId: state.groupId,
    getCurrentChatId: () => state.chatId, getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 't' }),
    extensionSettings: settings, saveSettingsDebounced: vi.fn(), saveChat, getCharacters,
    selectCharacterById: async (id: number) => { if (!state.busy) { Object.assign(state, { characterId: id, groupId: undefined, chatId: listed[id].chat }); load(); } },
    openCharacterChat: async (name: string) => { if (!state.stuck) { state.chatId = name; load(); } },
  } as unknown as STContext);

  return {
    cards, chats, requests, settings, state, messages, listed, saveChat, getCharacters,
    /** 接下来的操作都发生在这台设备上 */
    use() {
      if (!listed.length) void getCharacters();
      vi.stubGlobal('window', { SillyTavern: { getContext: context }, addEventListener: vi.fn(), dispatchEvent: vi.fn() });
      vi.stubGlobal('fetch', fetch);
      vi.stubGlobal('__TAURI_RUNNING__', tauri ? true : undefined);
      __setHostScript({
        getOneCharacter: async avatar => { const card = cards.get(avatar), i = listed.findIndex(c => c.avatar === avatar); if (card && i >= 0) listed[i] = { avatar, name: card.name, chat: card.chat }; },
        printCharactersDebounced: vi.fn(),
      });
      return this;
    },
    character(avatar: string, name: string, files: Record<string, unknown[]> = {}, chat = Object.keys(files).at(-1) ?? '') {
      cards.set(avatar, { name, chat });
      if (Object.keys(files).length) chats.set(avatar, new Map(Object.entries(clone(files))));
      listed.push({ avatar, name, chat });
      return this;
    },
    open(avatar: string, chat: string) {
      Object.assign(state, { characterId: listed.findIndex(c => c.avatar === avatar), chatId: chat, groupId: undefined });
      load();
      return this;
    },
    failWhen(rule: typeof fault) { fault = rule; },
    file: (avatar: string, chat: string) => chats.get(avatar)?.get(chat),
    names: (avatar: string) => [...(chats.get(avatar)?.keys() ?? [])],
    writes: () => requests.filter(r => r.url === '/api/chats/save').length,
  };
}
export type Device = ReturnType<typeof makeDevice>;
