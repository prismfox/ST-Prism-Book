/**
 * 换设备用到的酒馆接口:角色列表、聊天文件的读写、角色卡的导出导入。原版酒馆和 TT 酒馆的地址和参数相同。
 * 聊天直接按文件读写(/api/chats/get、/api/chats/save),不经过正在打开的聊天;写的时候只写新文件名,见 restore.ts。
 */
import { getContext } from '@/st/context';

export interface HostCharacter {
  /** 角色卡文件名,如「说书人.png」 */
  avatar: string;
  name: string;
  /** 上次打开的聊天(不带 .jsonl) */
  chat: string;
}

/** 酒馆那边出的错。status 为 0 是没连上或没等到,其余是酒馆拒绝了这一个文件。 */
export class HostError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

/** 一次请求最多等多久,连同把内容传完:从外网连回家里的酒馆时,大聊天要传好一会儿。 */
const TIMEOUT_MS = 300_000;

const TAKEN = '这台设备上已经有同名的聊天，没有覆盖';

async function refused(response: Response): Promise<HostError> {
  let reason: unknown;
  try { reason = (await response.json() as { error?: unknown } | null)?.error; } catch { /* 没有写原因 */ }
  return new HostError(reason === 'integrity' ? TAKEN : `酒馆返回 HTTP ${response.status}`, response.status);
}

async function request<T>(url: string, body: unknown, read: (response: Response) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const headers = { ...(getContext()?.getRequestHeaders?.() ?? {}) } as Record<string, string>;
  const form = body instanceof FormData;
  if (form) {
    // 表单的 Content-Type 要由浏览器带上分隔符
    for (const key of Object.keys(headers)) if (key.toLowerCase() === 'content-type') delete headers[key];
  } else headers['Content-Type'] = 'application/json';
  if (signal?.aborted) throw new Error('已停止');
  const control = new AbortController();
  const stop = () => control.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: 'POST', headers, body: form ? body : JSON.stringify(body), cache: 'no-store', signal: control.signal });
    if (!response.ok) throw await refused(response);
    // 内容收完才算完:只收到响应头时,照样要能停、能超时
    return await read(response);
  } catch (error) {
    if (signal?.aborted) throw new Error('已停止');
    if (control.signal.aborted) throw new HostError('等了五分钟，酒馆还没有传完');
    if (error instanceof HostError) throw error;
    // 浏览器没连上、传到一半断了,抛的都是 TypeError
    if (error instanceof TypeError) throw new HostError('连不上酒馆服务器');
    // 其余只是这一个文件的事:TT 酒馆一边读文件一边核对,坏行在这里报出来
    throw new Error(error instanceof SyntaxError ? '酒馆返回的内容读不出来' : `酒馆读不出这个文件：${String(error instanceof Error ? error.message : error).slice(0, 100)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
const json = (response: Response): Promise<unknown> => response.json();
const nothing = async (): Promise<void> => {};

const withoutExtension = (name: string) => name.replace(/\.jsonl$/, '');

export function listCharacters(): HostCharacter[] {
  return (getContext()?.characters ?? [])
    .filter(c => !!c && typeof c.avatar === 'string' && !!c.avatar && c.avatar !== 'none')
    .map(c => ({ avatar: c.avatar, name: String(c.name ?? ''), chat: typeof c.chat === 'string' ? withoutExtension(c.chat) : '' }));
}

/** 正打开着的单人聊天;群聊、没有打开聊天时为 null。 */
export function openedChat(): { avatar: string; chat: string } | null {
  const context = getContext();
  const avatar = context?.groupId ? undefined : context?.characters?.[Number(context?.characterId)]?.avatar;
  const chat = context?.getCurrentChatId?.();
  return avatar && chat ? { avatar, chat } : null;
}

/** 把正打开着的聊天存进文件。酒馆换聊天、重新载入时先清空消息再去读,这期间不能存,否则会把文件存成空的。 */
export async function saveOpenChat(): Promise<void> {
  const context = getContext();
  if (context?.getCurrentChatId?.() && context.chat?.length) await context.saveChat();
}

/** 这个角色有哪些聊天(不带 .jsonl)。没有聊天文件夹时酒馆返回 { error: true },按没有算。 */
export async function listChats(avatar: string, signal?: AbortSignal): Promise<string[]> {
  const list = await request('/api/characters/chats', { avatar_url: avatar, simple: true }, json, signal);
  if (!Array.isArray(list)) return [];
  return list.map(item => withoutExtension(String((item as { file_name?: unknown } | null)?.file_name ?? ''))).filter(Boolean);
}

/** 一个聊天文件的全部内容:第一项是文件头,其余是消息。 */
export async function readChat(character: Pick<HostCharacter, 'avatar' | 'name'>, chat: string, signal?: AbortSignal): Promise<unknown[]> {
  const lines = await request('/api/chats/get', { ch_name: character.name, file_name: chat, avatar_url: character.avatar }, json, signal);
  return Array.isArray(lines) ? lines : [];
}

/**
 * 写一个新的聊天文件,已经有同名的就不写。调用前按聊天列表核对过重名,这里再防两道:先按这个名字读一次;
 * 文件头里带新的写入核对码(chat_metadata.integrity)、不加 force,酒馆发现同名文件的核对码不同就拒绝写入。
 */
export async function writeChat(character: Pick<HostCharacter, 'avatar' | 'name'>, chat: string, lines: unknown[], signal?: AbortSignal): Promise<void> {
  // 没有这个文件时:原版酒馆返回空数组;TT 酒馆不写明 allow_not_found 会报错、还弹红色提示
  const there = await request('/api/chats/get', { ch_name: character.name, file_name: chat, avatar_url: character.avatar, allow_not_found: true }, json, signal);
  if (Array.isArray(there) && there.length) throw new HostError(TAKEN, 409);
  await request('/api/chats/save', { ch_name: character.name, file_name: chat, chat: lines, avatar_url: character.avatar }, nothing, signal);
}

/** 角色卡图片(内含角色资料;酒馆导出时会去掉收藏和聊天记录的名字)。 */
export async function readCard(avatar: string, signal?: AbortSignal): Promise<Uint8Array> {
  const data = new Uint8Array(await request('/api/characters/export', { format: 'png', avatar_url: avatar }, r => r.arrayBuffer(), signal));
  if (data.length < 8 || data[0] !== 0x89 || data[1] !== 0x50) throw new Error('酒馆没有返回角色卡图片');
  return data;
}

/** 酒馆里有没有这张角色卡。看服务器上的,不看页面里的列表:别的窗口刚加的,这个页面不知道。 */
export async function cardExists(avatar: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await request('/api/characters/get', { avatar_url: avatar }, nothing, signal);
    return true;
  } catch (error) {
    if (error instanceof HostError && error.status === 404) return false;
    throw error;
  }
}

/**
 * 导入一张角色卡,返回酒馆存下的文件名。keepName 为 true 时沿用原来的文件名:酒馆会覆盖同名的卡,
 * 所以要先用 cardExists 确认没有。
 */
export async function importCard(data: Uint8Array, avatar: string, keepName: boolean, signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append('avatar', new File([data as Uint8Array<ArrayBuffer>], avatar, { type: 'image/png' }));
  form.append('file_type', 'png');
  if (keepName) form.append('preserved_name', avatar);
  const result = await request('/api/characters/import', form, json, signal) as { file_name?: unknown } | null;
  if (typeof result?.file_name !== 'string' || !result.file_name) throw new Error('酒馆没有收下这张角色卡');
  // 返回的名字不带扩展名;名字本身以 .png 结尾的角色也要再补一个
  return `${result.file_name}.png`;
}

/** 新加的角色下次打开时进哪个聊天。 */
export async function setLastChat(avatar: string, chat: string, signal?: AbortSignal): Promise<void> {
  await request('/api/characters/merge-attributes', { avatar, chat }, nothing, signal);
}

interface HostScript {
  getOneCharacter?: (avatar: string) => Promise<void>;
  printCharactersDebounced?: () => void;
}
let script: () => Promise<HostScript> = () => {
  // 变量持有路径,避免 Vite/vue-tsc 把它当本地模块解析
  const path = '/script.js';
  return import(/* @vite-ignore */ path) as Promise<HostScript>;
};
/** 测试用:换成假的酒馆主程序。 */
export function __setHostScript(fake: HostScript): void {
  script = async () => fake;
}

/**
 * 让新加的角色出现在酒馆的角色列表里,返回有没有做到。接在列表末尾,不整个重新载入:重新载入后各角色的序号会变,
 * 旧版酒馆不会跟着改当前角色,下次存盘就存到别的角色名下;宝书的规划、札记也按序号认正在聊的角色。
 */
export async function showCharacters(avatars: string[]): Promise<boolean> {
  const { getOneCharacter, printCharactersDebounced } = await script();
  if (typeof getOneCharacter !== 'function') return false;
  let shown = true;
  for (const avatar of avatars) {
    const list = getContext()?.characters;
    if (!list) return false;
    const holder = { avatar, name: '', chat: '' };
    if (!list.some(c => c?.avatar === avatar)) list.push(holder);
    try {
      // 酒馆读出这张卡,替换掉刚才占位的那一项
      await getOneCharacter(avatar);
    } finally {
      // 没读出来就撤掉占位的,不留一个没有名字的角色
      const left = list.indexOf(holder);
      if (left >= 0) { list.splice(left, 1); shown = false; }
    }
  }
  printCharactersDebounced?.();
  return shown;
}

/** 打开某个角色的某个聊天;返回有没有打开成功。 */
export async function openChat(avatar: string, chat: string): Promise<boolean> {
  const context = getContext();
  const index = (context?.characters ?? []).findIndex(c => c?.avatar === avatar);
  if (!context || index < 0) return false;
  const here = () => {
    const now = getContext();
    return !now?.groupId && String(now?.characterId) === String(index);
  };
  if (!here()) {
    if (typeof context.selectCharacterById !== 'function') return false;
    await context.selectCharacterById(index);
    if (!here()) return false;
  }
  if (getContext()?.getCurrentChatId?.() !== chat) {
    if (typeof context.openCharacterChat !== 'function') return false;
    await context.openCharacterChat(chat);
  }
  return here() && getContext()?.getCurrentChatId?.() === chat;
}
