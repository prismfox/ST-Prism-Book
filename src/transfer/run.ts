/** 换设备:导出和导入的进度、结果。放在模块里,切到别的页或关掉窗口再回来都还在。 */
import { hostGenerating } from '@/api/client';
import { onTauriTavern, TT_EXPORT_HINT } from '@/api/tauriTavern';
import { batchState, engineState, floorBackfillState } from '@/memory/engine';
import { npcEnrichState } from '@/memory/npcEnrich';
import { npcRefileState } from '@/memory/npcRefile';
import { notesRun } from '@/notes/service';
import { outlineProgress } from '@/outline/progress';
import { discussionRun, outlineRun } from '@/outline/service';
import type { Notice } from '@/pages/settings/notice';
import type { ImportPlan } from '@/settingsBackup';
import { toast } from '@/st/toast';
import { openBook } from '@/state/ui';
import { worldbookRun } from '@/worldbook/service';
import { reactive } from 'vue';
import { buildBundle, countsText, downloadBundle, errorText, type BundleResult, type TransferHooks, type TransferProblem, type TransferScope } from './bundle';
import { openChat, saveOpenChat } from './host';
import { openSource, restore, type RestoreResult, type TransferSource } from './restore';

export const transferState = reactive<{ running: '' | 'export' | 'open' | 'import'; progress: string; notice: Notice | null }>({ running: '', progress: '', notice: null });

const FAILED = { export: '导出失败', open: '导入失败', import: '导入失败' } as const;
const STOPPED = { export: '已停止，没有导出文件。', open: '已停止，没有导入。', import: '已停止。' } as const;
let control: AbortController | null = null;

export function stopTransfer(): void {
  control?.abort();
}

async function run<T>(kind: 'export' | 'open' | 'import', work: (hooks: TransferHooks) => Promise<T>): Promise<T | undefined> {
  if (transferState.running) return undefined;
  const current = control = new AbortController();
  Object.assign(transferState, { running: kind, progress: '', notice: null });
  try {
    return await work({ signal: current.signal, progress: text => { transferState.progress = text; } });
  } catch (error) {
    transferState.notice = current.signal.aborted
      ? { tone: 'warn', text: STOPPED[kind] }
      : { tone: 'error', text: `${FAILED[kind]}：${errorText(error).replace(/。$/, '')}。` };
    return undefined;
  } finally {
    transferState.running = '';
    transferState.progress = '';
    control = null;
  }
}

const SHOWN_PROBLEMS = 5;
/** 没有成功的几项和原因;太多时只列前几项。 */
function problemsText(label: string, problems: TransferProblem[]): string {
  if (!problems.length) return '';
  const shown = problems.slice(0, SHOWN_PROBLEMS).map(p => `${p.what}（${p.error}）`).join('；');
  return `${label}：${shown}${problems.length > SHOWN_PROBLEMS ? `；另有 ${problems.length - SHOWN_PROBLEMS} 项` : ''}。`;
}

export function exportNotice(result: BundleResult, inTauri: boolean): Notice {
  const inside = [result.chats > 1 ? `${result.characters} 个角色的 ${result.chats} 个聊天` : '', countsText(result.counts)].filter(Boolean).join('，');
  const what = `${result.name}${inside ? `（${inside}）` : ''}`;
  const problems = problemsText('没有导出', result.problems);
  if (inTauri) return { tone: problems ? 'warn' : 'busy', text: `已交给 TT 酒馆保存 ${what}。${TT_EXPORT_HINT}${problems}` };
  return { tone: problems ? 'warn' : 'ok', text: `已导出 ${what}。${problems}` };
}

/** 设置里没有导入的几项和原因(格式认不出来、本机处于只读保护)。 */
export const skippedSettings = (plan: ImportPlan): string[] => plan.sections.filter(s => s.status === 'skip').map(s => `${s.label}（${s.reason}）`);

export function importNotice(result: RestoreResult): Notice {
  const parts: string[] = [];
  if (result.stopped) parts.push('已停止。');
  const { added, skipped, characters } = result;
  if (added.length) {
    const counts = countsText(result.counts);
    parts.push(`已导入 ${added.length} 个聊天${counts ? `（${counts}）` : ''}${characters.length ? `，新加了 ${characters.length} 个角色` : ''}。`);
  }
  if (result.refresh) parts.push('新加的角色要刷新页面才会出现在角色列表里。');
  if (skipped) parts.push(added.length ? `另有 ${skipped} 个这台设备上已经有了，没有重复导入。` : `${skipped > 1 ? `这 ${skipped} 个聊天` : '这个聊天'}这台设备上已经有了，没有重复导入。`);
  const renamed = added.filter(a => a.renamed);
  if (renamed.length) parts.push(`${renamed.length > 1 ? `其中 ${renamed.length} 个` : added.length > 1 ? '其中 1 个' : ''}和已有的同名、内容不同，另存为「${renamed[0].name}」${renamed.length > 1 ? '等' : ''}。`);
  if (result.broken) parts.push(`有 ${result.broken} 行读不出来，已略过。`);
  if (result.settings) {
    const { plan, result: applied } = result.settings;
    if (applied.applied.length) parts.push('宝书设置已导入。');
    const kept = [...applied.failed.map(f => `${f.label}（${f.error}）`), ...skippedSettings(plan)];
    if (kept.length) parts.push(`这些设置没有导入，保持原样：${kept.join('；')}。`);
    if (applied.applied.length && plan.needKeys.length) parts.push(`可能需要填写密钥：${plan.needKeys.join('、')}。`);
  }
  if (result.problems.length) parts.push(problemsText('没有导入', result.problems));
  const nothing = !added.length && !skipped && !result.settings?.result.applied.length;
  if (!parts.length) parts.push('没有需要导入的内容，都和这台设备上的一样。');
  return { tone: nothing && result.problems.length ? 'error' : result.problems.length || result.broken || result.stopped || (result.settings && (result.settings.result.failed.length || skippedSettings(result.settings.plan).length)) ? 'warn' : 'ok', text: parts.join('') };
}

export async function exportChats(scope: TransferScope): Promise<void> {
  await run('export', async hooks => {
    const result = await buildBundle(scope, hooks);
    downloadBundle(result.blob, result.name);
    transferState.notice = exportNotice(result, onTauriTavern());
    // 聊天多时要等一会儿,可能已经切到别处去了;有漏的在这里也要说
    if (result.problems.length) toast(`已导出，有 ${result.problems.length} 项没有成功，见设置页「换设备」。`, 'warning');
    else if (scope === 'all' && !onTauriTavern()) toast('全部聊天已导出。', 'success');
  });
}

/** 读出选中的文件;认不出来时原因写在 notice 里,返回 undefined。 */
export const readSource = (file: File): Promise<TransferSource | undefined> => run('open', async ({ signal, progress }) => {
  progress('正在读取文件…');
  const source = await openSource(file);
  if (signal.aborted) throw new Error('已停止');
  return source;
});

/** 当前聊天里有没有正在进行的事:这时切走,做到一半的就作废了。 */
const busyHere = (): boolean => hostGenerating() || engineState.running || batchState.running || floorBackfillState.running
  || !!npcEnrichState.running || npcRefileState.running || notesRun.busy || outlineRun.busy || outlineProgress.busy || discussionRun.busy || worldbookRun.busy;

/** 切到刚导入的聊天。原来那个聊天里刚写好、还没存进文件的摘要,先存了再走。 */
async function switchTo(avatar: string, chat: string): Promise<boolean> {
  if (busyHere()) return false;
  try {
    await saveOpenChat();
    return await openChat(avatar, chat);
  } catch (error) {
    console.warn('[棱镜宝书] 没有打开导入的聊天', error);
    return false;
  }
}

export async function importChats(source: TransferSource, options: { settings: boolean }): Promise<void> {
  await run('import', async hooks => {
    const result = await restore(source, options, hooks);
    transferState.notice = importNotice(result);
    // 只导入一个聊天时直接打开它,到摘要页就能看到带过来的记忆
    const only = source.characters.reduce((sum, c) => sum + c.chats.length, 0) === 1 ? result.added[0] : undefined;
    if (only) {
      hooks.progress('正在打开聊天…');
      if (await switchTo(only.avatar, only.name)) openBook('summary');
      else transferState.notice.text += '在酒馆的「管理聊天文件」里可以打开它。';
    }
    toast(transferState.notice.text, ({ ok: 'success', busy: 'info', warn: 'warning', error: 'error' } as const)[transferState.notice.tone]);
  });
}
