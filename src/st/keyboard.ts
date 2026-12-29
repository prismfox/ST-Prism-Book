const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const guardedRoots = new WeakSet<ShadowRoot>();

function pathContainsEditable(event: KeyboardEvent): boolean {
  return event.composedPath().some(node =>
    node instanceof HTMLInputElement ||
    node instanceof HTMLTextAreaElement ||
    node instanceof HTMLSelectElement ||
    (node instanceof HTMLElement && node.isContentEditable),
  );
}

/**
 * ST 的全局快捷键里会动到聊天的几个:
 * - 方向键翻页、编辑上一条。带修饰键的 ST 本身会忽略,继续放行可避免影响其它全局组合快捷键;
 * - Ctrl+Enter 重新生成上一条回复(输入框里有字时是发送),Alt+Enter 继续生成。规划讨论也用 Ctrl+Enter 发送。
 */
function isChatHotkey(event: KeyboardEvent): boolean {
  if (event.key === 'Enter') return event.ctrlKey || event.altKey;
  return ARROW_KEYS.has(event.key) && !(event.ctrlKey || event.shiftKey || event.altKey || event.metaKey);
}

/**
 * 防止 Shadow DOM 内编辑控件里按的键继续冒泡到 ST 全局快捷键。
 * 只截断传播,不 preventDefault,故光标移动、选项切换和数字增减仍由控件正常处理。
 */
export function guardEditableKeys(root: ShadowRoot): void {
  if (guardedRoots.has(root)) return;
  guardedRoots.add(root);
  root.addEventListener('keydown', event => {
    if (event instanceof KeyboardEvent && isChatHotkey(event) && pathContainsEditable(event)) event.stopPropagation();
  });
}
