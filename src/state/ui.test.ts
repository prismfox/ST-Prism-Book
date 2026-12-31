import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('界面偏好与设置同步', () => {
  it('导入设置备份整体替换界面偏好后，主题、按钮、悬浮球立即改用新值；再改其中一项时其他项不会被改回', async () => {
    vi.resetModules();
    const context = await import('@/st/context');
    const settings = await import('@/api/settings');
    const stored = clone(settings.apiSettings) as unknown as Record<string, any>;
    stored.wiPatternsSeeded = true;
    stored.memoryBudgetMigrated = true;
    vi.spyOn(context, 'getContext').mockReturnValue({
      chat: [], chatMetadata: {}, extensionSettings: { baibai_book: stored }, saveSettingsDebounced: vi.fn(),
    } as unknown as import('@/st/context').STContext);
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
    const { ui } = await import('./ui');
    settings.hydrateSettings();
    await nextTick();
    expect(ui).toMatchObject({ theme: 'day', showOrb: false, showTopBar: false });

    const incoming = clone(settings.apiSettings);
    incoming.ui = { ...incoming.ui, theme: 'night', showOrb: true, showTopBar: true, orbSize: 60, navPosition: 'bottom' };
    settings.replaceApiSettings(incoming);
    await nextTick();
    expect(ui).toMatchObject({ theme: 'night', showOrb: true, showTopBar: true, orbSize: 60, navPosition: 'bottom' });

    // 之后改任意一项界面设置：只改这一项，导入的其他值保留
    ui.navTapClose = false;
    await nextTick();
    expect(settings.apiSettings.ui).toMatchObject({ theme: 'night', showOrb: true, showTopBar: true, orbSize: 60, navPosition: 'bottom', navTapClose: false });
  });

  it('导入的主题名认不出来时回退日间', async () => {
    vi.resetModules();
    const context = await import('@/st/context');
    const settings = await import('@/api/settings');
    const stored = clone(settings.apiSettings) as unknown as Record<string, any>;
    stored.wiPatternsSeeded = true;
    vi.spyOn(context, 'getContext').mockReturnValue({
      chat: [], chatMetadata: {}, extensionSettings: { baibai_book: stored }, saveSettingsDebounced: vi.fn(),
    } as unknown as import('@/st/context').STContext);
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
    const { ui } = await import('./ui');
    settings.hydrateSettings();
    const incoming = clone(settings.apiSettings);
    incoming.ui = { ...incoming.ui, theme: 'neon', orbShape: 'star' };
    settings.replaceApiSettings(incoming);
    await nextTick();
    expect(ui).toMatchObject({ theme: 'day', orbShape: 'bookmark' });
  });
});

describe('阅读字号', () => {
  /** 用一份存好的设置起一遍（等于打开酒馆）；extensionSettings 传同一个对象再起一遍，等于刷新页面 */
  async function boot(extensionSettings: Record<string, any>) {
    vi.resetModules();
    const context = await import('@/st/context');
    const settings = await import('@/api/settings');
    const saveSettingsDebounced = vi.fn();
    vi.spyOn(context, 'getContext').mockReturnValue({
      chat: [], chatMetadata: {}, extensionSettings, saveSettingsDebounced,
    } as unknown as import('@/st/context').STContext);
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
    const state = await import('./ui');
    const before = state.ui.readSize;
    settings.hydrateSettings();
    await nextTick();
    return { settings, ui: state.ui, READ_SIZES: state.READ_SIZES, before, saveSettingsDebounced };
  }
  async function storedSettings(uiPrefs: Record<string, unknown>) {
    vi.resetModules();
    const stored = clone((await import('@/api/settings')).apiSettings) as unknown as Record<string, any>;
    Object.assign(stored, { wiPatternsSeeded: true, memoryBudgetMigrated: true, keepRecentMigrated: true });
    stored.ui = { ...stored.ui, ...uiPrefs };
    return stored;
  }

  it('一共五档，中间那档是默认；1.5.4 及更早存下的设置里没有这一项，载入后是默认档，也不会因此改写别的界面偏好', async () => {
    const stored = await storedSettings({ theme: 'night', orbSize: 60 });
    delete stored.ui.readSize;
    const { ui, settings, READ_SIZES, before } = await boot({ baibai_book: stored });
    expect(READ_SIZES.map(s => s.value)).toEqual(['xs', 'sm', 'md', 'lg', 'xl']);
    expect(READ_SIZES.map(s => s.label)).toEqual(['小', '较小', '默认', '较大', '大']);
    expect(before).toBe('md');
    expect(ui).toMatchObject({ readSize: 'md', theme: 'night', orbSize: 60 });
    expect(settings.apiSettings.ui).toMatchObject({ readSize: 'md', theme: 'night', orbSize: 60 });
  });

  it('选了一档就写进设置并保存；刷新页面后还是这一档', async () => {
    const extensionSettings: Record<string, any> = { baibai_book: await storedSettings({ theme: 'night' }) };
    const first = await boot(extensionSettings);
    expect(first.ui.readSize).toBe('md');
    first.saveSettingsDebounced.mockClear();
    first.ui.readSize = 'sm';
    await nextTick();
    await nextTick();
    expect(first.settings.apiSettings.ui).toMatchObject({ readSize: 'sm', theme: 'night' });
    expect(extensionSettings.baibai_book.ui).toMatchObject({ readSize: 'sm', theme: 'night' });
    expect(first.saveSettingsDebounced).toHaveBeenCalled();

    const second = await boot(extensionSettings);
    expect(second.before).toBe('md');
    expect(second.ui).toMatchObject({ readSize: 'sm', theme: 'night' });
  });

  it('导入设置备份后立即改用备份里的那一档；再改别的界面偏好不会把它改回去', async () => {
    const { ui, settings } = await boot({ baibai_book: await storedSettings({ readSize: 'xs' }) });
    expect(ui.readSize).toBe('xs');
    const incoming = clone(settings.apiSettings);
    incoming.ui = { ...incoming.ui, readSize: 'lg', theme: 'green' };
    settings.replaceApiSettings(incoming);
    await nextTick();
    expect(ui).toMatchObject({ readSize: 'lg', theme: 'green' });
    ui.navTapClose = false;
    await nextTick();
    expect(settings.apiSettings.ui).toMatchObject({ readSize: 'lg', theme: 'green', navTapClose: false });
  });

  it('存的档位认不出来时按默认档显示', async () => {
    for (const bad of ['huge', '', 'MD', '17px']) {
      const { ui } = await boot({ baibai_book: await storedSettings({ readSize: bad }) });
      expect(ui.readSize, bad).toBe('md');
    }
  });
});
