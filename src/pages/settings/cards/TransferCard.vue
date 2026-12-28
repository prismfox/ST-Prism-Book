<script setup lang="ts">
/* 换设备：把聊天（含全部记忆）、角色卡和宝书设置存成一个压缩包，在新设备上导回来。打包与恢复见 src/transfer/。 */
import Collapsible from '@/components/Collapsible.vue';
import Icon from '@/components/Icon.vue';
import InfoTip from '@/components/InfoTip.vue';
import ModalShell from '@/components/ModalShell.vue';
import { describeImportPlan, planSettingsImport, type ImportPlan } from '@/settingsBackup';
import { getContext } from '@/st/context';
import { countsText, sumCounts } from '@/transfer/bundle';
import { listCharacters } from '@/transfer/host';
import { matchCharacters, type TransferSource } from '@/transfer/restore';
import { exportChats, importChats, readSource, skippedSettings, stopTransfer, transferState } from '@/transfer/run';
import { computed, ref, shallowRef } from 'vue';
import { TONE_CLASS } from '../notice';

const fileInput = ref<HTMLInputElement | null>(null);
const source = shallowRef<TransferSource | null>(null);
const settingsPlan = shallowRef<ImportPlan | null>(null);
const withSettings = ref(true);
const dialogOpen = ref(false);
const running = computed(() => transferState.running !== '');

async function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // 允许再次选同一个文件
  if (!file) return;
  const opened = await readSource(file);
  if (!opened) return;
  const plan = opened.settings ? planSettingsImport(opened.settings, getContext()?.extensionSettings ?? {}) : null;
  settingsPlan.value = plan?.hasChanges ? plan : null;
  if (!opened.characters.length && !settingsPlan.value) {
    const skipped = plan ? skippedSettings(plan) : [];
    transferState.notice = skipped.length
      ? { tone: 'warn', text: `没有导入：${skipped.join('；')}。` }
      : { tone: 'ok', text: '没有需要导入的内容，设置和这台设备上的一样。' };
    return;
  }
  source.value = opened;
  withSettings.value = true;
  dialogOpen.value = true;
}

const origin = computed(() => {
  const at = new Date(source.value?.exportedAt || NaN);
  const version = source.value?.pluginVersion;
  return [Number.isNaN(at.getTime()) ? '' : `备份于 ${at.toLocaleString('zh-CN', { hour12: false })}`, version ? `棱镜宝书 ${version}` : ''].filter(Boolean).join('，');
});
const rows = computed(() => {
  const characters = source.value?.characters ?? [];
  const matched = matchCharacters(characters, listCharacters());
  return characters.map((character, i) => ({
    name: character.name,
    detail: [`${character.chats.length} 个聊天`, countsText(sumCounts(character.chats.map(c => c.counts)))].filter(Boolean).join('，'),
    status: matched[i] ? '' : character.card ? '新角色' : '缺角色卡',
  }));
});

function closeDialog() {
  dialogOpen.value = false;
}
function confirmImport() {
  const picked = source.value;
  if (!picked) return;
  closeDialog();
  void importChats(picked, { settings: withSettings.value });
}
</script>

<template>
  <!-- 导出、导入还在进行时回到这一页，直接展开着看进度 -->
  <Collapsible class="prism-settings-card" title="换设备" section="transfer" :open="running">
    <div class="bbs-backup-row">
      <span class="bbs-field-label">导出<InfoTip label="导出" text="存成一个压缩包：聊天（摘要、总结、札记、规划都在里面）、角色卡、宝书设置，另有一份可以直接看的摘要文字版。&#10;不含 API 密钥、世界书、预设、用户设定、群聊，和还没聊过的角色。里面有聊天正文，请不要发给别人。" /></span>
      <span class="bbs-transfer-actions">
        <button class="bbs-btn" type="button" :disabled="running" @click="exportChats('chat')"><Icon name="download" />导出当前聊天</button>
        <button class="bbs-btn" type="button" :disabled="running" @click="exportChats('all')"><Icon name="download" />导出全部聊天</button>
      </span>
    </div>
    <div class="bbs-backup-row">
      <span class="bbs-field-label">导入<InfoTip label="导入" text="选旧设备上导出的压缩包，或酒馆自己导出的 .jsonl 聊天。先列出里面有什么，确认后才导入。&#10;不会覆盖这台设备上已有的聊天：一样的跳过，同名但内容不同的另存一份；没有的角色会一起加上。" /></span>
      <button class="bbs-btn" type="button" :disabled="running" @click="fileInput?.click()"><Icon name="upload" />选择备份文件…</button>
      <!-- 不写 accept：安卓的文件选择器会把 .zip 和 .jsonl 当成不认识的类型，灰着选不了 -->
      <input ref="fileInput" type="file" hidden @change="onFile" />
    </div>
    <div v-if="running" class="bbs-callout bbs-transfer-progress" role="status">
      <span>{{ transferState.progress }}</span>
      <button class="bbs-btn bbs-btn-sm" type="button" @click="stopTransfer">停止</button>
    </div>
    <p v-else-if="transferState.notice" class="bbs-callout prism-inline-notice" :class="TONE_CLASS[transferState.notice.tone]" :role="transferState.notice.tone === 'error' ? 'alert' : 'status'">{{ transferState.notice.text }}</p>

    <ModalShell :open="dialogOpen" title="导入备份" class="prism-settings-modal" @close="closeDialog">
      <p v-if="origin" class="bbs-transfer-origin">{{ origin }}</p>
      <ul v-if="rows.length" class="bbs-transfer-list">
        <li v-for="(row, i) in rows" :key="i">
          <span class="bbs-transfer-who"><b>{{ row.name }}</b><span>{{ row.detail }}</span></span>
          <span v-if="row.status" class="bbs-transfer-status" :class="{ 'is-warning': row.status === '缺角色卡' }">{{ row.status }}</span>
        </li>
      </ul>
      <template v-if="settingsPlan">
        <label class="bbs-switch-row">
          <span class="bbs-field-label">宝书设置</span>
          <input v-model="withSettings" type="checkbox" role="switch" class="bbs-switch" aria-label="同时导入宝书设置" />
        </label>
        <details v-if="withSettings" class="bbs-disclosure bbs-transfer-settings">
          <summary>会改动的设置</summary>
          <p v-for="(line, i) in describeImportPlan(settingsPlan)" :key="i">{{ line }}</p>
        </details>
      </template>
      <template #footer>
        <span class="bbs-modal-foot-spacer"></span>
        <button class="bbs-btn" type="button" @click="closeDialog">取消</button>
        <button class="bbs-btn bbs-btn-primary" type="button" :disabled="!rows.length && !withSettings" @click="confirmImport">导入</button>
      </template>
    </ModalShell>
  </Collapsible>
</template>

<style scoped>
.bbs-transfer-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
.bbs-transfer-progress { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 14px 0 0; font-variant-numeric: tabular-nums; }
.bbs-transfer-progress > span { min-width: 0; }
.bbs-transfer-progress > .bbs-btn { flex: 0 0 auto; }

/* 导入前的清单：角色一行，聊天和记忆的数量在名字下面 */
.bbs-modal > .bbs-transfer-origin { margin-top: -10px; font-size: 13px; color: var(--bbs-ink-muted); }
.bbs-transfer-list { max-height: 42vh; margin: 0; padding: 0; overflow-y: auto; overscroll-behavior: contain; list-style: none; }
.bbs-transfer-list li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 0; }
.bbs-transfer-list li + li { border-top: .5px solid var(--bbs-line); }
.bbs-transfer-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 13px; line-height: 1.6; color: var(--bbs-ink-muted); }
.bbs-transfer-who b { font-size: 15px; font-weight: 600; color: var(--bbs-ink); }
.bbs-transfer-status { flex: 0 0 auto; padding: 2px 10px; border-radius: var(--bbs-radius-pill); background: var(--bbs-accent-soft); font-size: 12px; color: var(--bbs-accent); }
.bbs-transfer-status.is-warning { background: var(--bbs-warning-soft); color: var(--bbs-warning); }
.bbs-transfer-list ~ .bbs-switch-row { border-top: .5px solid var(--bbs-line-strong); }
.bbs-transfer-settings { margin-top: -10px; }
.bbs-transfer-settings p { margin: 0 0 8px; font-size: 13px; line-height: 1.7; color: var(--bbs-ink-soft); }
@media (max-width: 640px) { .bbs-transfer-actions > .bbs-btn { flex: 1 1 136px; } }
</style>
