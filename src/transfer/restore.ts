/**
 * 导入备份包(见 bundle.ts)。也接受酒馆自己导出的 .jsonl 聊天(宝书的记忆就在里面)和宝书的设置备份。
 *
 * 不改动、不覆盖这台设备上已有的聊天:正文和记忆这里都有了的跳过,同名但内容不同的另存一份。
 * 角色按角色卡文件名和名字对应,没有的用备份里的角色卡新加。
 */
import { SETTINGS_KEY } from '@/api/settings';
import { onTauriTavern } from '@/api/tauriTavern';
import { getLeaf } from '@/memory/apply';
import { isRecord } from '@/memory/compatibility';
import { INITIAL_TIME_KEY } from '@/memory/timeTag';
import { MEMORY_KEY } from '@/memory/types';
import { NOTES_DATA_KEY } from '@/notes/store';
import { DISCUSSION_DATA_KEY } from '@/outline/discussionStore';
import { OUTLINE_DATA_KEY } from '@/outline/store';
import { applySettingsImport, BACKUP_FORMAT, parseSettingsBackup, planSettingsImport, type ImportPlan, type ImportResult, type SettingsBackup } from '@/settingsBackup';
import { getContext, type STMessage } from '@/st/context';
import { uuid } from '@/st/uuid';
import { WORLDBOOK_DATA_KEY } from '@/worldbook/store';
import {
  chatSummaries, countChat, eachTolerant, errorText, fileSafe, MANIFEST_FILE, SETTINGS_FILE, splitChat, sumCounts, TRANSFER_FORMAT, TRANSFER_VERSION,
  type ChatCounts, type TransferHooks, type TransferProblem,
} from './bundle';
import { cardExists, HostError, importCard, listCharacters, listChats, openedChat, readChat, setLastChat, showCharacters, writeChat, type HostCharacter } from './host';
import { looksLikeZip, readZip, type ZipEntry } from './zip';

type Rec = Record<string, unknown>;

export interface SourceChat {
  name: string;
  counts: ChatCounts;
  /** broken:读不出来的行数 */
  read(): Promise<{ lines: unknown[]; broken: number }>;
}
export interface SourceCharacter {
  /** 角色卡文件名;酒馆导出的 .jsonl 里没有,为空 */
  avatar: string;
  name: string;
  /** 上次打开的聊天 */
  chat: string;
  card: (() => Promise<Uint8Array>) | null;
  chats: SourceChat[];
}
/** 选中的文件里有什么。 */
export interface TransferSource {
  exportedAt: string;
  pluginVersion: string;
  characters: SourceCharacter[];
  settings: SettingsBackup | null;
  /** 包里的设置读不出来时的原因;聊天照常可以导入 */
  settingsIssue: string;
}

const HOW = '请选择在旧设备的「设置 → 数据与迁移 → 换设备」里导出的 .zip 文件';
/** 单个聊天文件的上限:字符串再长浏览器也放不下。 */
const MAX_TEXT = 400 * 1024 * 1024;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const decode = (data: Uint8Array): string => new TextDecoder().decode(data);

/** 逐行读 .jsonl;个别行坏了跳过并计数,其余照常。 */
export function parseJsonl(content: string): { lines: unknown[]; broken: number } {
  const lines: unknown[] = [];
  let broken = 0;
  for (const line of content.replace(/^\ufeff/, '').split('\n')) {
    if (!line.trim()) continue;
    try { lines.push(JSON.parse(line)); } catch { broken++; }
  }
  return { lines, broken };
}

/** 包里的设置坏了或认不出来,不耽误聊天。 */
async function settingsFrom(entry: ZipEntry | undefined): Promise<Pick<TransferSource, 'settings' | 'settingsIssue'>> {
  if (!entry) return { settings: null, settingsIssue: '' };
  try {
    const parsed = parseSettingsBackup(decode(await entry.bytes()), Infinity);
    return parsed.ok ? { settings: parsed.backup, settingsIssue: '' } : { settings: null, settingsIssue: parsed.error.replace(/^导入失败：/, '').split('。')[0] };
  } catch (error) {
    return { settings: null, settingsIssue: errorText(error) };
  }
}

async function fromZip(entries: ZipEntry[]): Promise<TransferSource> {
  // 解开后重新打包的,外面可能多套了一层文件夹
  const at = entries.find(e => e.name === MANIFEST_FILE || e.name.endsWith(`/${MANIFEST_FILE}`));
  if (!at) throw new Error(`这个压缩包不是棱镜宝书的备份。${HOW}。`);
  const root = at.name.slice(0, -MANIFEST_FILE.length);
  const files = new Map(entries.filter(e => e.name.startsWith(root)).map(e => [e.name.slice(root.length).normalize('NFC'), e]));
  const file = (path: unknown) => files.get(text(path).normalize('NFC'));
  let manifest: unknown;
  try { manifest = JSON.parse(decode(await at.bytes())); } catch (error) { throw new Error(`备份的清单读不出来（${errorText(error)}）。`); }
  if (!isRecord(manifest) || manifest.format !== TRANSFER_FORMAT || !Array.isArray(manifest.characters)) throw new Error(`这个压缩包不是棱镜宝书的备份。${HOW}。`);
  if (number(manifest.version) > TRANSFER_VERSION) throw new Error('这份备份来自更新的棱镜宝书，请先把这台设备上的棱镜宝书更新到最新版本，再导入。');
  const characters = manifest.characters.filter(isRecord).map((c): SourceCharacter => {
    const card = file(c.card);
    return {
      avatar: /^[^\\/]+\.png$/i.test(text(c.avatar)) ? text(c.avatar) : '',
      name: text(c.name),
      chat: text(c.chat),
      card: card ? () => card.bytes() : null,
      chats: (Array.isArray(c.chats) ? c.chats.filter(isRecord) : []).map((chat): SourceChat => ({
        name: text(chat.name),
        counts: { floors: number(chat.floors), leaves: number(chat.leaves), summaries: number(chat.summaries), notes: number(chat.notes) },
        read: async () => {
          const entry = file(chat.path);
          if (!entry) throw new Error('备份里没有这个文件');
          return parseJsonl(decode(await entry.bytes()));
        },
      })),
    };
  });
  return { exportedAt: text(manifest.exportedAt), pluginVersion: text(manifest.pluginVersion), characters, ...await settingsFrom(file(SETTINGS_FILE)) };
}

/** 酒馆导出的聊天属于哪个角色:文件头写着的(旧版酒馆),或第一条角色消息的名字。 */
function speaker(lines: unknown[]): string {
  const { header, messages } = splitChat(lines);
  const named = text(header?.character_name);
  return named && named !== 'unused' ? named : text(messages.find(m => !m.is_user && (!m.is_system || m.extra?.bbs_hidden))?.name);
}

/**
 * 群聊的文件头和单人聊天一样,只有消息上多记着是哪个成员说的(original_avatar)。
 * 单人聊天里用 /sendas 加的几句也带着它,所以要角色说的每一句都有才算;旁白等带 type 的不看。
 */
function isGroupChat(lines: unknown[]): boolean {
  const said = splitChat(lines).messages.filter(m => !m.is_user && !m.is_system && !m.extra?.type);
  return said.length > 0 && said.every(m => 'original_avatar' in m);
}

/** 读出选中的文件里有什么;认不出来时抛出能直接显示的说明。 */
export async function openSource(file: File): Promise<TransferSource> {
  if (await looksLikeZip(file)) return fromZip(await readZip(file));
  if (file.size > MAX_TEXT) throw new Error(`文件太大，不像是聊天或备份。${HOW}。`);
  const content = await file.text();
  const parsed = parseJsonl(content);
  const first = parsed.lines[0];
  if (isRecord(first) && ('chat_metadata' in first || 'user_name' in first || 'mes' in first)) {
    if (isGroupChat(parsed.lines)) throw new Error('这是群聊的记录，这里只能导入单人聊天。群聊请在酒馆里打开那个群，用「管理聊天文件」导入。');
    const name = speaker(parsed.lines);
    if (!name) throw new Error('看不出这份聊天是哪个角色的，没有导入。');
    const chat = chatName(file.name.replace(/\.txt$/i, ''), name);
    return { exportedAt: '', pluginVersion: '', settings: null, settingsIssue: '', characters: [{ avatar: '', name, chat, card: null, chats: [{ name: chat, counts: countChat(parsed.lines), read: async () => parsed }] }] };
  }
  let whole: unknown = null;
  try { whole = JSON.parse(content); } catch { /* 下面按认不出来处理 */ }
  if (isRecord(whole) && whole.format === BACKUP_FORMAT) {
    const settings = parseSettingsBackup(content);
    if (!settings.ok) throw new Error(settings.error.replace(/^导入失败：/, ''));
    return { exportedAt: text(settings.backup.exportedAt), pluginVersion: text(settings.backup.pluginVersion), characters: [], settings: settings.backup, settingsIssue: '' };
  }
  throw new Error(`认不出这个文件。${HOW}。`);
}

/**
 * 备份里的各个角色对应这台设备上的哪一个:角色卡文件名和名字都相同的优先(酒馆导出的 .jsonl 没有角色卡,正打开着的角色优先),
 * 再按名字找。一个本机角色只对应一个:备份里两张重名的卡是两个角色,不能并到一起。
 */
export function matchCharacters(sources: Array<Pick<SourceCharacter, 'avatar' | 'name'>>, locals: HostCharacter[]): Array<HostCharacter | undefined> {
  const open = openedChat()?.avatar;
  const free = new Set(locals);
  const take = (source: Pick<SourceCharacter, 'avatar' | 'name'>, avatar?: string) => {
    const found = [...free].find(c => c.name.trim() === source.name.trim() && (avatar === undefined || c.avatar === avatar));
    if (found) free.delete(found);
    return found;
  };
  const exact = sources.map(source => take(source, source.avatar || open || ''));
  return sources.map((source, i) => exact[i] ?? take(source));
}

/** 键顺序无关的比较 */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',')}}`;
  return JSON.stringify(value ?? null);
}
/** 备份里有的,本机也要有而且相同;备份里没有的不比较。 */
const kept = (mine: unknown, theirs: unknown): boolean => theirs == null || stable(mine) === stable(theirs);

/** 一楼(或它的一页回复)上的摘要。 */
function sameLeaf(own: STMessage, message: STMessage): boolean {
  const theirs = getLeaf(message);
  const mine = getLeaf(own);
  // 只比内容;导入后插件自己补的档案、运行记号不算
  return !theirs || (!!mine && mine.id === theirs.id && mine.text === theirs.text
    && kept(mine.delta, theirs.delta) && kept(mine.manualOps, theirs.manualOps) && kept(mine.migratedDelta, theirs.migratedDelta));
}

/** 一楼的正文、各页回复、番外标记和摘要,本机这一楼是不是都有。本机多几页没关系。 */
function sameFloor(own: STMessage, message: STMessage): boolean {
  if (text(own.mes) !== text(message.mes) || !!own.is_user !== !!message.is_user || (own.swipe_id ?? 0) !== (message.swipe_id ?? 0)) return false;
  if (!!own.extra?.bbs_omit !== !!message.extra?.bbs_omit || !sameLeaf(own, message)) return false;
  const pages = (m: STMessage) => (Array.isArray((m as unknown as Rec).swipe_info) ? (m as unknown as Rec).swipe_info as STMessage[] : []);
  return (Array.isArray(message.swipes) ? message.swipes : []).every((page, i) => text(own.swipes?.[i]) === text(page))
    && pages(message).every((page, i) => !isRecord(page) || sameLeaf(pages(own)[i], page));
}

/** 按编号对:备份里的每一条,本机都有同样文字的一条。 */
function sameEntries(mine: unknown, theirs: unknown): boolean {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
  const have = new Map(list(mine).map(r => [r.id, text(r.text)]));
  return list(theirs).every(r => have.get(r.id) === text(r.text));
}
/** 备份里的札记本机都有,由札记确认的安排也都在(安排的状态、文字导入后可以改,只看有没有)。 */
function sameNotes(mine: Rec, theirs: Rec): boolean {
  const notes = (metadata: Rec) => (isRecord(metadata[NOTES_DATA_KEY]) ? metadata[NOTES_DATA_KEY] : {});
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord).map(d => d.id) : []);
  const have = new Set(ids(notes(mine).decisions));
  return sameEntries(notes(mine).records, notes(theirs).records) && ids(notes(theirs).decisions).every(id => have.has(id));
}

/** 文件头里由用户写下或确认过的内容(总结另外按条比较)。其余是运行记录,打开聊天后会变,不比较。 */
const WRITTEN_KEYS = [NOTES_DATA_KEY, OUTLINE_DATA_KEY, DISCUSSION_DATA_KEY, WORLDBOOK_DATA_KEY, INITIAL_TIME_KEY];
function chatTemplate(metadata: Rec): unknown {
  const memory = metadata[MEMORY_KEY];
  const template = isRecord(memory) ? memory.varsTemplate : undefined;
  return isRecord(template) && ((isRecord(template.json) && Object.keys(template.json).length) || template.meaning || template.rule) ? template : null;
}

/**
 * 备份里的这份聊天,本机这份是不是都有了:每条正文、摘要、总结和札记都在。一样长时,规划等也要相同;
 * 本机更长(导入后又接着聊了)时,规划之类会跟着剧情变,不比较。
 */
export function containsChat(local: unknown[], backup: unknown[]): boolean {
  const mine = splitChat(local);
  const theirs = splitChat(backup);
  if (theirs.messages.length > mine.messages.length) return false;
  if (!theirs.messages.every((message, i) => sameFloor(mine.messages[i], message))) return false;
  if (!sameEntries(chatSummaries(mine.metadata), chatSummaries(theirs.metadata)) || !sameNotes(mine.metadata, theirs.metadata)) return false;
  return theirs.messages.length < mine.messages.length
    || (WRITTEN_KEYS.every(key => kept(mine.metadata[key], theirs.metadata[key])) && kept(chatTemplate(mine.metadata), chatTemplate(theirs.metadata)));
}

const COPY = /（导入(?: \d+)?）$/;
const bytes = (value: string): number => new TextEncoder().encode(value).length;
/** 文件名最长 255 字节,留出「（导入 99）.jsonl」的位置;超长时酒馆会截断,就和这里核对过的名字对不上了。 */
const MAX_NAME_BYTES = 220;
/** 备份里的聊天名在这台设备上存成什么。TT 酒馆会去掉名字末尾的 .jsonl,这里先去掉,免得和核对过的名字对不上。 */
function chatName(name: string, fallback: string): string {
  const safe = fileSafe(name).replace(/(\.jsonl)+$/i, '');
  return clip(safe.trim() ? safe : fileSafe(fallback).trim() || '聊天');
}
function clip(name: string): string {
  const chars = [...name];
  while (bytes(chars.join('')) > MAX_NAME_BYTES) chars.pop();
  return chars.join('');
}
/** 名字被占用时另起一个:「…（导入）」「…（导入 2）」。文件系统可能不分大小写,按小写比较。 */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const stem = name.replace(COPY, '');
  for (let n = 1; ; n++) {
    const candidate = `${stem}（导入${n > 1 ? ` ${n}` : ''}）`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** 换一个新的写入核对码:这是一份新文件;同名文件已经在的话,核对码对不上,酒馆会拒绝写入(见 writeChat)。 */
function forThisDevice(lines: unknown[]): unknown[] {
  const { header, metadata } = splitChat(lines);
  return [{ user_name: 'unused', character_name: 'unused', ...header, chat_metadata: { ...metadata, integrity: uuid() } }, ...(header ? lines.slice(1) : lines)];
}

export interface RestoreResult {
  added: Array<{ avatar: string; character: string; name: string; counts: ChatCounts; renamed: boolean }>;
  counts: ChatCounts;
  /** 本机已经有、跳过的聊天 */
  skipped: number;
  /** 新加的角色 */
  characters: string[];
  /** 新加的角色还没有出现在酒馆的列表里,要刷新页面 */
  refresh: boolean;
  /** 读不出来、略过的行数 */
  broken: number;
  problems: TransferProblem[];
  settings: { plan: ImportPlan; result: ImportResult } | null;
  stopped: boolean;
}

/** 角色卡文件名在这台设备上变了(原来的名字被占用)时,角色变量模板跟着换到新文件名下。 */
function settingsForThisDevice(backup: SettingsBackup, avatars: ReadonlyMap<string, string>): SettingsBackup {
  const main = backup.settings[SETTINGS_KEY];
  if (!isRecord(main) || !isRecord(main.varsTemplateByChar)) return backup;
  const templates = Object.fromEntries(Object.entries(main.varsTemplateByChar).map(([avatar, template]) => [avatars.get(avatar) ?? avatar, template]));
  return { ...backup, settings: { ...backup.settings, [SETTINGS_KEY]: { ...main, varsTemplateByChar: templates } } };
}

/** 按备份导入。停止时已经写好的保留,照样把新角色收尾。 */
export async function restore(source: TransferSource, options: { settings: boolean }, { signal, progress }: TransferHooks): Promise<RestoreResult> {
  const result: RestoreResult = { added: [], counts: sumCounts([]), skipped: 0, characters: [], refresh: false, broken: 0, problems: [], settings: null, stopped: false };
  const total = source.characters.reduce((sum, c) => sum + c.chats.length, 0);
  const locals = listCharacters();
  const matched = new Map(matchCharacters(source.characters, locals).map((local, i) => [source.characters[i], local]));
  const each = eachTolerant(signal, result.problems);
  const avatars = new Map<string, string>();
  const created = new Map<string, SourceCharacter>();
  let done = 0;
  try {
    // 按角色卡文件名排好再加:重名的几张卡(「甲.png」「甲1.png」)加进来还是原来的文件名
    for (const character of [...source.characters].sort((a, b) => a.avatar.length - b.avatar.length || (a.avatar < b.avatar ? -1 : 1))) {
      if (!character.chats.length) continue;
      let target = matched.get(character);
      if (!target && character.card) {
        progress(`正在添加角色：${character.name}`);
        const card = character.card;
        const avatar = await each(`${character.name}的角色卡和 ${character.chats.length} 个聊天`, async () => {
          // 指定文件名会覆盖同名的卡,先问服务器有没有。TT 酒馆指定文件名时先按替换处理,没有同名的会弹红色报错,那里就不指定
          const keep = !!character.avatar && !onTauriTavern() && !await cardExists(character.avatar, signal);
          return importCard(await card(), character.avatar || 'character.png', keep, signal);
        });
        if (avatar) {
          target = { avatar, name: character.name, chat: '' };
          created.set(avatar, character);
          result.characters.push(character.name);
        }
      } else if (!target) {
        result.problems.push({ what: `${character.name}的 ${character.chats.length} 个聊天`, error: '这台设备上没有这个角色，请先导入角色卡' });
      }
      if (!target) { done += character.chats.length; continue; }
      const { avatar } = target;
      if (character.avatar) avatars.set(character.avatar, avatar);
      const names = await each(`${character.name}的聊天`, () => listChats(avatar, signal));
      if (!names) { done += character.chats.length; continue; }
      const taken = new Set(names.map(n => n.toLowerCase()));
      for (const chat of character.chats) {
        done++;
        progress(total > 1 ? `正在导入 ${done}/${total}：${character.name}` : '正在导入…');
        await each(`${character.name}的聊天「${chat.name}」`, async () => {
          const { lines, broken } = await chat.read();
          if (!lines.length) throw new Error('文件是空的或已经损坏');
          const wanted = chatName(chat.name, character.name);
          const stem = wanted.replace(COPY, '').toLowerCase();
          for (const name of names.filter(n => n.replace(COPY, '').toLowerCase() === stem)) {
            // 本机那份读不出来(文件坏了)时按不同处理,另存一份
            const local = await readChat({ avatar, name: character.name }, name, signal).catch((error: unknown) => {
              if (signal.aborted || (error instanceof HostError && !error.status)) throw error;
              return null;
            });
            if (local && containsChat(local, lines)) { result.skipped++; return; }
          }
          const name = freeName(wanted, taken);
          await writeChat({ avatar, name: character.name }, name, forThisDevice(lines), signal);
          taken.add(name.toLowerCase());
          names.push(name);
          result.broken += broken;
          result.added.push({ avatar, character: character.name, name, counts: countChat(lines), renamed: name !== wanted });
        });
      }
    }
  } catch (error) {
    if (!signal.aborted) result.problems.push({ what: '其余的聊天', error: errorText(error) });
    else result.stopped = true;
  }
  result.counts = sumCounts(result.added.map(a => a.counts));
  if (created.size) {
    // 新加的角色第一次打开时进旧设备上最后聊的那个聊天,否则酒馆会另开一个新的
    for (const [avatar, character] of created) {
      const chats = result.added.filter(a => a.avatar === avatar);
      const last = chats.find(a => a.name === chatName(character.chat, '')) ?? chats[chats.length - 1];
      if (last) await setLastChat(avatar, last.name).catch((error: unknown) => console.warn('[棱镜宝书] 没有设好角色的当前聊天', error));
    }
    result.refresh = !await showCharacters([...created.keys()]).catch((error: unknown) => {
      console.warn('[棱镜宝书] 新角色没有加进列表', error);
      return false;
    });
  }
  if (source.settingsIssue) result.problems.push({ what: '宝书设置', error: source.settingsIssue });
  if (source.settings && options.settings && !result.stopped) {
    try {
      const plan = planSettingsImport(settingsForThisDevice(source.settings, avatars), getContext()?.extensionSettings ?? {});
      if (plan.hasChanges || plan.sections.some(s => s.status === 'skip')) result.settings = { plan, result: plan.hasChanges ? applySettingsImport(plan) : { applied: [], failed: [] } };
    } catch (error) {
      result.problems.push({ what: '宝书设置', error: errorText(error) });
    }
  }
  return result;
}
