/**
 * 换设备用的备份包:一个 ZIP,装着角色卡、聊天文件、宝书设置和一份能直接看的摘要文字版。
 *
 * 宝书的记忆都存在聊天文件里:逐楼摘要在各条消息的 extra 上,总结、札记、规划、世界书建议、开场时间在文件头的
 * chat_metadata 里。所以带上聊天文件就带上了全部记忆,不另定格式。包里 characters/、chats/ 的放法与酒馆的
 * 数据文件夹相同,不经过本插件也能手动放回去。
 * 向量索引存在浏览器里,不导出:到了新设备,召回时会重新建立。
 */
import { hostGenerating } from '@/api/client';
import { leafValid } from '@/memory/apply';
import { isRecord } from '@/memory/compatibility';
import { renderHistoryNodes, selectHistoryNodesBefore } from '@/memory/inject';
import { MEMORY_KEY, type MemSummary } from '@/memory/types';
import { NOTES_DATA_KEY } from '@/notes/store';
import { buildSettingsBackup } from '@/settingsBackup';
import { getContext, type STMessage } from '@/st/context';
import { PLUGIN_VERSION } from '@/version';
import { HostError, listCharacters, listChats, openedChat, readCard, readChat, saveOpenChat, type HostCharacter } from './host';
import { ZipWriter } from './zip';

export const TRANSFER_FORMAT = 'prism-book-backup';
export const TRANSFER_VERSION = 1;
export const MANIFEST_FILE = '棱镜宝书备份.json';
export const SETTINGS_FILE = '宝书设置.json';
const TEXT_FOLDER = '摘要文字版';

type Rec = Record<string, unknown>;

/** 一个聊天里有多少宝书的记忆。 */
export interface ChatCounts {
  floors: number;
  /** 逐楼摘要 */
  leaves: number;
  /** 总结 */
  summaries: number;
  /** 札记 */
  notes: number;
}
export interface BackupChat extends ChatCounts {
  /** 聊天名(不带 .jsonl) */
  name: string;
  /** 在包里的位置 */
  path: string;
}
export interface BackupCharacter {
  /** 角色卡文件名 */
  avatar: string;
  name: string;
  /** 上次打开的聊天 */
  chat: string;
  /** 角色卡在包里的位置;空 = 没有导出成功 */
  card: string;
  chats: BackupChat[];
}
export interface BackupManifest {
  format: typeof TRANSFER_FORMAT;
  version: number;
  exportedAt: string;
  pluginVersion: string;
  characters: BackupCharacter[];
}

export interface ChatParts {
  /** 文件头;旧文件可能没有 */
  header: Rec | null;
  metadata: Rec;
  messages: STMessage[];
}

/** 聊天文件的第一项是文件头(没有正文),其余是消息。 */
export function splitChat(lines: unknown[]): ChatParts {
  const first = lines[0];
  const header = isRecord(first) && !('mes' in first) ? first : null;
  return {
    header,
    metadata: isRecord(header?.chat_metadata) ? header.chat_metadata : {},
    messages: (header ? lines.slice(1) : lines).filter(isRecord) as unknown as STMessage[],
  };
}

export function chatSummaries(metadata: Rec): MemSummary[] {
  const memory = metadata[MEMORY_KEY];
  return isRecord(memory) && Array.isArray(memory.summaries) ? memory.summaries.filter(isRecord) as unknown as MemSummary[] : [];
}

export function countChat(lines: unknown[]): ChatCounts {
  const { metadata, messages } = splitChat(lines);
  const notes = metadata[NOTES_DATA_KEY];
  return {
    floors: messages.length,
    leaves: messages.filter(m => !m.extra?.bbs_omit && leafValid(m)).length,
    summaries: chatSummaries(metadata).length,
    notes: isRecord(notes) && Array.isArray(notes.records) ? notes.records.length : 0,
  };
}

export const sumCounts = (list: ChatCounts[]): ChatCounts => list.reduce(
  (sum, c) => ({ floors: sum.floors + c.floors, leaves: sum.leaves + c.leaves, summaries: sum.summaries + c.summaries, notes: sum.notes + c.notes }),
  { floors: 0, leaves: 0, summaries: 0, notes: 0 },
);

/** 如「摘要 58 条、总结 6 条、札记 2 份」;什么都没有时为空。 */
export function countsText(counts: Omit<ChatCounts, 'floors'>): string {
  return [
    counts.leaves ? `摘要 ${counts.leaves} 条` : '',
    counts.summaries ? `总结 ${counts.summaries} 条` : '',
    counts.notes ? `札记 ${counts.notes} 份` : '',
  ].filter(Boolean).join('、');
}

/** 直接看的文字版:先是连贯的剧情(有总结的用总结,还没并进总结的用摘要),再是每一楼的摘要。没有摘要时为空。 */
export function chatText(title: string, lines: unknown[]): string {
  const { metadata, messages } = splitChat(lines);
  const story = selectHistoryNodesBefore(chatSummaries(metadata), messages, messages.length);
  if (!story.length) return '';
  const floors = selectHistoryNodesBefore([], messages, messages.length);
  const counts = countChat(lines);
  const parts = [`${title}\n共 ${counts.floors} 楼，${countsText(counts)}`];
  if (story.some(n => n.kind === 'comp')) parts.push(`== 剧情总结 ==\n\n${renderHistoryNodes(story)}`);
  if (floors.length) parts.push(`== 逐楼摘要 ==\n\n${floors.map(n => `#${n.msgIndex} ${renderHistoryNodes([n])}`).join('\n\n')}`);
  return parts.join('\n\n\n') + '\n';
}

/** 去掉文件名里不能用的字符,和酒馆存文件时的做法相同(角色名里可以有,文件名里没有)。 */
export const fileSafe = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f\u0080-\u009f]/g, '');

/** 如「棱镜宝书备份-说书人-2026-12-28-2130.zip」。 */
export function bundleFileName(who: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `棱镜宝书备份-${[...fileSafe(who).trim()].slice(0, 40).join('') || '未命名'}-${date}.zip`;
}

/** 导出当前聊天,还是全部角色的全部聊天。 */
export type TransferScope = 'chat' | 'all';
export interface TransferProblem {
  what: string;
  error: string;
}
export interface TransferHooks {
  signal: AbortSignal;
  progress(text: string): void;
}
export interface BundleResult {
  blob: Blob;
  name: string;
  characters: number;
  chats: number;
  counts: ChatCounts;
  problems: TransferProblem[];
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 连着这么多次都没连上酒馆,多半是它停了,停下来报错,不再一个个试。 */
const GIVE_UP_AFTER = 3;

/** 逐个处理聊天和角色卡:个别不成功的记进 problems、跳过(返回 undefined);连着几次都没连上酒馆就停下来报错。 */
export function eachTolerant(signal: AbortSignal, problems: TransferProblem[]) {
  let offline = 0;
  return async <T>(what: string, run: () => Promise<T>): Promise<T | undefined> => {
    try {
      const value = await run();
      offline = 0;
      return value;
    } catch (error) {
      if (signal.aborted) throw error;
      problems.push({ what, error: errorText(error) });
      // 酒馆拒绝了这一个、文件本身是坏的,都不耽误其余的
      offline = error instanceof HostError && !error.status ? offline + 1 : 0;
      if (offline >= GIVE_UP_AFTER) throw new Error(`${errorText(error)}，已经停下来`);
      return undefined;
    }
  };
}

interface Target {
  character: HostCharacter;
  chats: string[];
}

async function currentTarget(): Promise<Target[]> {
  const context = getContext();
  if (context?.groupId) throw new Error('现在打开的是群聊，这里只能导出单人聊天。群聊请用酒馆的「管理聊天文件」导出，摘要和总结都在导出的文件里');
  const open = openedChat();
  const character = listCharacters().find(c => c.avatar === open?.avatar);
  if (!open || !character) throw new Error('请先打开要导出的聊天');
  if (!context?.chat?.length) throw new Error('聊天还没有载入完，请稍等再导出');
  await saveOpenChat();
  return [{ character: { ...character, chat: open.chat }, chats: [open.chat] }];
}

async function allTargets({ signal, progress }: TransferHooks, problems: TransferProblem[]): Promise<Target[]> {
  // 正在聊的那个先存一次,免得漏掉还没写进文件的几句
  await saveOpenChat();
  const each = eachTolerant(signal, problems);
  const characters = listCharacters();
  const targets: Target[] = [];
  for (const [i, character] of characters.entries()) {
    progress(`正在清点聊天 ${i + 1}/${characters.length}`);
    const chats = await each(`${character.name}的聊天`, () => listChats(character.avatar, signal));
    if (chats?.length) targets.push({ character, chats });
  }
  if (!targets.length) throw new Error(problems[0] ? `${problems[0].what}没有导出：${problems[0].error}` : '还没有可以导出的聊天');
  return targets;
}

/**
 * 正打开着的聊天,文件里是不是已经有最后一句。酒馆存不成时不报错,只能读回来和页面里的对。
 * 别的聊天、还没载入完的不用对。
 */
function upToDate(character: HostCharacter, chat: string, lines: unknown[]): boolean {
  const open = openedChat();
  const now = getContext()?.chat ?? [];
  if (open?.avatar !== character.avatar || fileSafe(open.chat) !== fileSafe(chat) || !now.length) return true;
  const { messages } = splitChat(lines);
  return messages.length === now.length && messages[messages.length - 1].mes === now[now.length - 1].mes;
}

/** 收齐要导出的内容,打成一个 ZIP。 */
export async function buildBundle(scope: TransferScope, hooks: TransferHooks, now = new Date()): Promise<BundleResult> {
  const { signal, progress } = hooks;
  if (hostGenerating()) throw new Error('正在生成回复，等它结束再导出');
  const problems: TransferProblem[] = [];
  const targets = scope === 'chat' ? await currentTarget() : await allTargets(hooks, problems);
  const total = targets.reduce((sum, t) => sum + t.chats.length, 0);
  const each = eachTolerant(signal, problems);
  const zip = new ZipWriter(now);
  const encoder = new TextEncoder();
  const characters: BackupCharacter[] = [];
  let done = 0;
  for (const { character, chats } of targets) {
    const folder = character.avatar.replace(/\.png$/i, '');
    const entry: BackupCharacter = { avatar: character.avatar, name: character.name, chat: fileSafe(character.chat), card: '', chats: [] };
    for (const chat of chats) {
      done++;
      progress(total > 1 ? `正在导出 ${done}/${total}：${character.name}` : '正在导出…');
      await each(`${character.name}的聊天「${chat}」`, async () => {
        let lines = await readChat(character, chat, signal);
        if (!upToDate(character, chat, lines)) {
          await saveOpenChat();
          lines = await readChat(character, chat, signal);
          if (!upToDate(character, chat, lines)) {
            const error = '酒馆还没有把最新的几楼存进文件';
            if (scope === 'chat') throw new Error(error);
            problems.push({ what: `${character.name}的聊天「${chat}」里最新的几楼`, error });
          }
        }
        if (!lines.length) throw new Error('文件是空的');
        if (scope === 'chat' && !splitChat(lines).messages.length) throw new Error('文件里还没有内容');
        // 正打开着的聊天名字取自页面,可能带着文件名里没有的字符
        const name = fileSafe(chat);
        const path = `chats/${folder}/${name}.jsonl`;
        await zip.add(path, encoder.encode(lines.map(line => JSON.stringify(line)).join('\n')));
        entry.chats.push({ name, path, ...countChat(lines) });
        // 文字版只是方便看,认不出的旧数据排不出来时不影响聊天本身
        let text = '';
        try { text = chatText(`${character.name}：${chat}`, lines); } catch (error) { console.warn('[棱镜宝书] 摘要文字版没有生成', error); }
        if (text) await zip.add(`${TEXT_FOLDER}/${folder}/${name}.txt`, encoder.encode(text));
      });
    }
    if (!entry.chats.length) continue;
    await each(`${character.name}的角色卡`, async () => {
      const path = `characters/${character.avatar}`;
      await zip.add(path, await readCard(character.avatar, signal), true);
      entry.card = path;
    });
    characters.push(entry);
  }
  if (!characters.length) throw new Error(`${problems[0].what}没有导出：${problems[0].error}`);
  const settings = getContext()?.extensionSettings;
  if (settings) await zip.add(SETTINGS_FILE, encoder.encode(JSON.stringify(buildSettingsBackup(settings, now, 'personal'), null, 2)));
  const manifest: BackupManifest = { format: TRANSFER_FORMAT, version: TRANSFER_VERSION, exportedAt: now.toISOString(), pluginVersion: PLUGIN_VERSION, characters };
  await zip.add(MANIFEST_FILE, encoder.encode(JSON.stringify(manifest, null, 2)));
  if (signal.aborted) throw new Error('已停止');
  const chats = characters.flatMap(c => c.chats);
  return {
    blob: zip.finish(),
    name: bundleFileName(scope === 'chat' ? characters[0].name : '全部聊天', now),
    characters: characters.length,
    chats: chats.length,
    counts: sumCounts(chats),
    problems,
  };
}

/** 交给浏览器下载。TT 酒馆接走没挂到页面上的 a[download],另存成文件。 */
export function downloadBundle(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
