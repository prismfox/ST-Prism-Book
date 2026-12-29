/**
 * 检查与安装更新(做法同酒馆助手):
 * - 检查:请酒馆服务器对本扩展的安装目录执行 git fetch(/api/extensions/version),落后于安装来源时为「有新版本」。
 *   与酒馆「管理扩展」走同一条路,浏览器连不上 GitHub 也能查;新版本号和更新说明另由浏览器读取
 *   (各线路自己的文件、jsDelivr 依次尝试),都读不到只提示有新版本。
 * - 酒馆查不成(git fetch 失败或超时,国内连 GitHub 常见)时,改由浏览器去读版本号(先 GitLab,再 GitHub、jsDelivr);
 *   有新版本、又连得上另一条线路时,提示改从那条线路重新安装;连不上的不推荐,只请用户重新检查。
 * - TT 酒馆每连不上一次安装来源,都会自己弹一条红色的「后端错误」(原版酒馆不出声)。所以在 TT 酒馆里记下「没连上」,
 *   之后一天内的自动检查不再让它去连,直接由浏览器查;手动检查(设置页的「检查更新」、更新窗口的「重新检查」)照常让它去连。
 * - 提示:设置导航亮角标、设置页显示「更新」;打开宝书时弹出更新窗口,每次打开酒馆最多自动弹一次。
 * - 安装:确认后调用酒馆的扩展更新接口(/api/extensions/update,即 git pull),成功后自动刷新酒馆;
 *   刷新后从本机新装好的 README 读出这次的更新内容弹出来,不依赖外网。
 * - 线路:本扩展在 GitHub 和 GitLab 各有一份,内容相同。换线路时,先请酒馆删除安装目录,
 *   再从那条线路的地址重新安装(/api/extensions/install,即 git clone),之后检查和更新都走那条线路。
 * - 旧地址:仓库改过名时,从旧地址安装的仍算那条线路,打开宝书时提醒从新地址重新安装一次;有没有新版本只看新地址,
 *   也不再让酒馆从旧地址拉取(见 FORMER_REPOS)。
 * - 停用的线路:码云从 1.5.3 起停用,1.5.3 是最后一次发到那里的版本。从码云安装的,酒馆只会去码云查,永远是「已是最新」,
 *   所以不听它的:由浏览器从现在的两条线路读版本号,打开宝书时提醒换过去(和旧地址走同一个窗口)。
 * - 换线路是先删旧的再装新的。两条都装不上时,可以先装上码云留着的那份,免得宝书没了。
 * 安装来源是原版柏宝书仓库时不提示、不更新,以免把本扩展换成原版;不是用仓库地址安装的(手动复制)无法在插件内更新。
 */
import { reactive } from 'vue';
import { onTauriTavern } from '@/api/tauriTavern';
import { getContext } from '@/st/context';
import { toast } from '@/st/toast';
import { PLUGIN_VERSION, versionedAssetUrl } from '@/version';

export const INTERNAL_UPDATE_NOTICE = '有新版本时，打开宝书会弹出更新窗口，更新完成后自动刷新酒馆；也可以在酒馆的「管理扩展」里更新。GitHub 和 GitLab 内容相同，连不上时换一条线路。只从这两处更新，不会装上原版柏宝书的更新。';

/** 更新线路:本扩展在两个网站上的仓库,内容相同,每次发布同时推送。 */
export type UpdateLine = 'github' | 'gitlab';
/** 安装来源可能是的线路:多一条停用了的码云。只用来认出从那里安装的,和换线路没装上时先装上;不从那里读版本号,也不推荐换过去。 */
export type SourceLine = UpdateLine | 'gitee';
/** 码云上最后的版本。 */
export const GITEE_LAST_VERSION = '1.5.3';
const OFFICIAL_REPOS: Record<SourceLine, string> = { github: 'prismfox/ST-Prism-Book', gitlab: 'prismfox/ST-Prism-Book', gitee: 'ljbs1106/ST-Prism-Book' };
/**
 * 仓库改名前的旧地址。网站会把旧地址转到新地址,但旧用户名空出来以后别人可以注册,再建一个同名仓库,
 * 旧地址就指到那里去了。所以旧地址只用来认出从那里安装的用户,不从那里读版本号,也不让酒馆从那里更新。
 */
const FORMER_REPOS: Partial<Record<SourceLine, string>> = { github: 'Zby930806/ST-Prism-Book' };
const LINE_HOST: Record<SourceLine, string> = { github: 'github.com', gitlab: 'gitlab.com', gitee: 'gitee.com' };
export const LINE_LABEL: Record<SourceLine, string> = { github: 'GitHub', gitlab: 'GitLab', gitee: '码云' };
export const LINES: readonly UpdateLine[] = ['github', 'gitlab'];
const SOURCE_LINES: readonly SourceLine[] = [...LINES, 'gitee'];
/** 各线路的安装地址,即酒馆「安装扩展」里填的地址。 */
export const LINE_URL: Record<SourceLine, string> = {
  github: `https://${LINE_HOST.github}/${OFFICIAL_REPOS.github}`,
  gitlab: `https://${LINE_HOST.gitlab}/${OFFICIAL_REPOS.gitlab}`,
  gitee: `https://${LINE_HOST.gitee}/${OFFICIAL_REPOS.gitee}`,
};

/** 换线路时默认换到哪条:从码云安装的多半连不上 GitHub,换 GitLab。 */
const OTHER_LINE: Record<SourceLine, UpdateLine> = { github: 'gitlab', gitlab: 'github', gitee: 'gitlab' };

const isLine = (value: unknown): value is UpdateLine => LINES.includes(value as UpdateLine);
const isSourceLine = (value: unknown): value is SourceLine => SOURCE_LINES.includes(value as SourceLine);

/** 网址在哪个网站上;认不出时按 GitHub 算。 */
export function siteLabel(url: string): string {
  return LINE_LABEL[SOURCE_LINES.find(line => url.startsWith(`https://${LINE_HOST[line]}/`)) ?? 'github'];
}

/** 中文与英文、数字相邻处加空格(插件里的文字都这样写):线路名有中文也有英文,拼进句子后统一处理。 */
export function spaced(text: string): string {
  return text.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');
}

/** 更新说明里的一个版本:README 中「## X.Y.Z 的改动」一节,按段落和列表项分行。 */
export interface UpdateNote {
  version: string;
  lines: Array<{ bullet: boolean; text: string }>;
}

export const updateState = reactive({
  current: PLUGIN_VERSION,
  /** 新版本号;读不到时为空 */
  latest: '',
  /** 安装来源有新的提交,可以更新 */
  available: false,
  checking: false,
  /** 正在更新或换线路,或已完成、等待刷新 */
  updating: false,
  /** 比当前版本新的更新说明,新的在前 */
  notes: [] as UpdateNote[],
  /** 正在读取更新说明 */
  notesLoading: false,
  /** 在网页上查看完整更新记录的地址;认不出安装来源时为空 */
  changelogUrl: '',
  /** 更新窗口是否打开 */
  dialogOpen: false,
  /** 上次更新或换线路失败的原因,显示在窗口里 */
  error: '',
  /** 刚在宝书里更新完:更新前的版本号和这次的更新内容(读本机 README),显示「更新完成」窗口 */
  updatedFrom: '',
  updatedNotes: [] as UpdateNote[],
  updatedDialogOpen: false,
  /** 不能在插件内更新的原因:manual 手动复制安装(不是 git 仓库)、upstream 安装来源是原版柏宝书、missing 酒馆的扩展列表里找不到 */
  unsupportedReason: '' as '' | 'manual' | 'upstream' | 'missing',
  /** 安装来源是本扩展的哪条线路(含停用了的码云);其他仓库或认不出时为空 */
  line: '' as SourceLine | '',
  /** 安装来源不再更新:是这条线路改名前的旧地址,或停用了的码云。要从现在的线路重新安装一次 */
  oldAddress: false,
  /** 上次检查时酒馆连不上安装来源,结论是浏览器读到的;这时有新版本只能重新检查,或改从 mirror 安装 */
  sourceUnreachable: false,
  /** 酒馆连不上安装来源、或安装来源是停用了的码云时,推荐换到的线路:浏览器刚连上过的那条。都连不上、或安装来源自己又连得上了时为空 */
  mirror: '' as UpdateLine | '',
  /** 酒馆拉取新版本失败(服务器连不上安装来源,或目录里的文件被改动过),可以从原来的线路或另一条重新安装 */
  offerReinstall: false,
  /** 「更换线路」窗口是否打开,和要改用的线路(只有装回去时是码云) */
  switchDialogOpen: false,
  switchTarget: 'gitlab' as SourceLine,
  /** 换线路时旧的安装目录已删除、新线路还没装上:装好之前不能关闭窗口 */
  reinstallPending: false,
});

/** available 有新版本;up-to-date 已是最新;unsupported 不能在插件内更新(原因见 unsupportedReason);failed 这次没查成(网络等),保留上次结论。 */
export type UpdateCheckResult = 'available' | 'up-to-date' | 'unsupported' | 'failed';

/** 原版柏宝书的仓库:安装来源是它时不提示、不更新。 */
const UPSTREAM_REPO = /baibai-git\/ST-BaiBai-Book/i;
/** 更新成功后等这么久再刷新,让用户看到提示。 */
export const RELOAD_DELAY_MS = 1500;
/** 插件内更新前记下的版本号,刷新后据此提示一次更新结果。 */
const UPDATED_FROM_KEY = 'bbs.update.from';
/** 换线路时记下新线路,刷新后提示一次。 */
const SWITCHED_TO_KEY = 'bbs.update.switchedTo';
/** 上次认出的安装线路:酒馆没查成、报错里又看不出安装来源时(超时、对方要求登录等)照它算。不记码云:停用了要亲眼看到才算,免得换过以后还照旧的说。 */
const LINE_KEY = 'bbs.update.line';
/** 自动弹出的更新说明最多列几个版本。 */
const NOTES_LIMIT = 5;
/** 上次自动检查的时间和结果:已是最新或不能更新时,这段时间内刷新页面不再让酒馆去查(手动「检查更新」不受限)。 */
const LAST_CHECK_KEY = 'bbs.update.lastCheck';
export const UPDATE_CHECK_INTERVAL_MS = 3 * 60 * 60_000;
/** TT 酒馆上次没连上安装来源的时间和来源:这段时间内自动检查不再让它去连(见 rememberedUnreachable)。 */
const HOST_UNREACHABLE_KEY = 'bbs.update.hostUnreachable';
export const HOST_RETRY_INTERVAL_MS = 24 * 60 * 60_000;
/** 自动提醒过「安装地址换了」「码云停用了」的版本号:每个版本只自动提醒一次,设置页一直写着。 */
const OLD_ADDRESS_ASKED_KEY = 'bbs.update.oldAddressAsked';

/** 原有数字版本按段比较。候选版的序号不算第四段，正式版高于同版本候选版。 */
export function isNewerVersion(a: string, b: string): boolean {
  const parts = (v: string) => {
    const rc = /-rc\.(\d+)$/i.exec(v);
    const base = rc ? v.slice(0, rc.index) : v;
    return { numbers: base.split('.').map(n => Number.parseInt(n, 10) || 0), rc: rc ? Number(rc[1]) : null };
  };
  const { numbers: pa, rc: ra } = parts(a);
  const { numbers: pb, rc: rb } = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return rb !== null && (ra === null || ra > rb);
}

/** 去掉 Markdown 的加粗、代码、链接和图片标记,只留文字。 */
function plainText(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/** 从 README 取出比 current 新的各版本「## X.Y.Z 的改动」,新的在前,最多 limit 个。 */
export function parseUpdateNotes(readme: string, current: string, limit = NOTES_LIMIT): UpdateNote[] {
  const notes: UpdateNote[] = [];
  let note: UpdateNote | null = null;
  for (const raw of readme.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^##\s/.test(raw)) {
      const version = /^##\s+(\d+(?:\.\d+)+(?:-[\w.]+)?)\s*的改动/.exec(raw)?.[1];
      note = version && isNewerVersion(version, current) ? { version, lines: [] } : null;
      if (note) notes.push(note);
      continue;
    }
    const line = raw.trim();
    if (!note || !line) continue;
    const bullet = /^[-*]\s+/.test(line);
    const text = plainText(bullet ? line.replace(/^[-*]\s+/, '') : line);
    if (text) note.lines.push({ bullet, text });
  }
  return notes.slice(0, limit);
}

/** 仓库所在的网站和「owner/repo」。 */
export interface RepoRef {
  host: SourceLine;
  repo: string;
}

/** 安装来源是 GitHub、码云或 GitLab 上的仓库时返回所在网站和「owner/repo」;其他来源(本地路径等)返回 null。 */
export function repoOf(remoteUrl: string): RepoRef | null {
  const m = /\b(github\.com|gitee\.com|gitlab\.com)[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  const host = SOURCE_LINES.find(line => LINE_HOST[line] === m?.[1]?.toLowerCase());
  return m && host ? { host, repo: `${m[2]}/${m[3]}` } : null;
}

/** 仓库是不是本扩展改名前的旧地址。 */
export function isFormerRepo(source: RepoRef | null): boolean {
  return !!source && source.repo.toLowerCase() === FORMER_REPOS[source.host]?.toLowerCase();
}

/** 仓库是本扩展的哪条线路(旧地址、停用了的码云也算);其他仓库返回空串。 */
export function lineOf(source: RepoRef | null): SourceLine | '' {
  return source && (source.repo.toLowerCase() === OFFICIAL_REPOS[source.host].toLowerCase() || isFormerRepo(source)) ? source.host : '';
}

/**
 * 酒馆检查失败时的报错里提到的仓库;认不出时返回 null。
 * 原版酒馆给的是 git 的输出,里面是仓库地址;TT 酒馆给的是它没连上的那个请求地址,
 * 即仓库地址后面跟着 /info/refs 或 /git-upload-pack(可能还带查询参数),去掉这一段再认。
 */
export function repoInError(text: string): RepoRef | null {
  for (const [url] of text.matchAll(/(?:https?:\/\/|git@)[^\s'"]+/gi)) {
    const repo = url.replace(/[),.:;]+$/, '').replace(/[?#].*$/, '').replace(/\/(?:info\/refs|git-upload-pack)$/i, '');
    const source = repoOf(repo);
    if (source) return source;
  }
  return null;
}

/** 本扩展在 third-party 下的目录名:从脚本地址解析,取不到时用仓库名。 */
export function extensionFolderName(url: string = import.meta.url): string {
  try {
    const path = new URL(url).pathname;
    const marker = '/third-party/';
    const at = path.indexOf(marker);
    if (at >= 0) {
      const folder = decodeURIComponent(path.slice(at + marker.length).split('/')[0] ?? '');
      if (folder) return folder;
    }
  } catch {
    /* 解析失败时回退 */
  }
  return 'ST-Prism-Book';
}

function requestHeaders(): Record<string, string> {
  return getContext()?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function postJson(url: string, body: unknown, timeoutMs: number): Promise<Response> {
  return fetchWithTimeout(url, { method: 'POST', headers: requestHeaders(), body: JSON.stringify(body) }, timeoutMs);
}

interface Install {
  name: string;
  /** 装在所有用户共用的目录(而不是当前用户目录),酒馆的扩展接口要传 global */
  global: boolean;
}

/** 本扩展的安装位置;酒馆的扩展列表里找不到时返回 null。请求失败时抛错。 */
async function findInstall(): Promise<Install | null> {
  const name = extensionFolderName();
  const resp = await fetchWithTimeout('/api/extensions/discover', { method: 'GET', headers: requestHeaders(), cache: 'no-store' }, 15_000);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const list = (await resp.json()) as Array<{ name?: string; type?: string }>;
  const hit = Array.isArray(list) ? list.find(x => x?.name === `third-party/${name}`) : undefined;
  if (hit?.type !== 'local' && hit?.type !== 'global') return null;
  return { name, global: hit.type === 'global' };
}

/** 读一个文本文件;失败、超时时 text 为空串,连不上时 status 为 0。bust 为 true 时加时间戳,不用浏览器缓存。 */
async function fetchFile(url: string, bust = true): Promise<{ status: number; text: string }> {
  try {
    const target = bust ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
    const resp = await fetchWithTimeout(target, { method: 'GET', cache: 'no-store' }, 6_000);
    return { status: resp.status, text: resp.ok ? await resp.text() : '' };
  } catch {
    return { status: 0, text: '' };
  }
}

/** 读新版本号和更新说明的一处来源:文件名换成地址。 */
type ReleaseSource = (file: string) => string;

/** 分支名放进网址路径:各段分别转义,保留斜杠。 */
function pathRef(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

function githubSources(repo: string, branch: string): ReleaseSource[] {
  const ref = pathRef(branch);
  return [
    `https://raw.githubusercontent.com/${repo}/${ref}/`,
    `https://cdn.jsdelivr.net/gh/${repo}@${ref}/`,
    `https://fastly.jsdelivr.net/gh/${repo}@${ref}/`,
  ].map(base => (file: string) => base + file);
}

function gitlabSource(repo: string, branch: string): ReleaseSource {
  // GitLab 的原始文件地址不允许网页跨域读取,接口可以
  return file => `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}/repository/files/${encodeURIComponent(file)}/raw?ref=${encodeURIComponent(branch)}`;
}

/** 一个仓库的来源,第一个是仓库自己的文件;GitHub 的另有 jsDelivr 两处;码云上的不读。 */
function repoSources({ host, repo }: RepoRef, branch: string): ReleaseSource[] {
  if (host === 'gitee') return [];
  if (host === 'gitlab') return [gitlabSource(repo, branch)];
  return githubSources(repo, branch);
}

/**
 * 本扩展的仓库读新版本号和更新说明的来源,依次尝试:先读 first 这条线路,再读另一条,最后是 jsDelivr。各线路自己的文件总是最新的,
 * jsDelivr 对分支最多缓存 12 小时,发布后要清缓存(见 docs/INTERNAL-RELEASE.md);读到的旧内容只会少列几条说明。
 */
function lineSources(first: UpdateLine, branch: string): ReleaseSource[] {
  const lines = [first, OTHER_LINE[first]].map(host => repoSources({ host, repo: OFFICIAL_REPOS[host] }, branch));
  return [...lines.map(own => own[0]), ...lines.flatMap(own => own.slice(1))].filter(x => x !== undefined);
}

function manifestVersion(text: string): string {
  try {
    return String((JSON.parse(text) as { version?: unknown }).version ?? '').trim();
  } catch {
    return '';
  }
}

interface Release {
  version: string;
  readme: string;
}

/**
 * 从一处来源读版本号和 README,读不到的为空串。
 * limited:网站连得上,只是这个 IP 不登录的访问次数用完了(GitLab 每小时 60 次,共用代理出口时容易碰上)。
 * 酒馆用 git 检查和下载不受这个限制,所以不能当成连不上。
 */
async function readSource(source: ReleaseSource): Promise<Release & { limited: boolean }> {
  const [readme, manifest] = await Promise.all([fetchFile(source('README.md')), fetchFile(source('manifest.json'))]);
  return { version: manifestVersion(manifest.text), readme: readme.text, limited: manifest.status === 429 };
}

/** 依次从各来源读版本号和 README,第一处读到任一个的为准;都读不到时返回 null。 */
async function readRelease(sources: ReleaseSource[]): Promise<Release | null> {
  for (const source of sources) {
    const release = await readSource(source);
    if (release.readme || release.version) return release;
  }
  return null;
}

/** 读到的新版本号和更新说明写进 updateState;缓存里的旧 manifest 版本号不比当前新时不显示。 */
function applyRelease(release: Release | null): void {
  updateState.notes = release ? parseUpdateNotes(release.readme, PLUGIN_VERSION) : [];
  updateState.latest = release && isNewerVersion(release.version, PLUGIN_VERSION) ? release.version : '';
}

function changelogUrlOf(source: RepoRef, branch: string): string {
  return `https://${LINE_HOST[source.host]}/${source.repo}/${source.host === 'gitlab' ? '-/' : ''}blob/${pathRef(branch)}/CHANGELOG.md`;
}

function noUpdate(result: UpdateCheckResult, reason: typeof updateState.unsupportedReason = ''): UpdateCheckResult {
  updateState.available = false;
  updateState.latest = '';
  updateState.notes = [];
  updateState.unsupportedReason = reason;
  return result;
}

/** 酒馆没连上的安装来源:本扩展的某条线路;认不出(unknown,按 GitHub 算,多数是从 GitHub 安装的);别人的仓库(other,没有别的线路可查)。 */
type UnreachableSource = SourceLine | 'unknown' | 'other';

function unreachableSource(errorText: string): UnreachableSource {
  const source = repoInError(errorText);
  return source ? lineOf(source) || 'other' : rememberedLine() ?? 'unknown';
}

function rememberedLine(): UpdateLine | null {
  try {
    const saved = localStorage.getItem(LINE_KEY);
    return isLine(saved) ? saved : null;
  } catch {
    return null;
  }
}

/** 记下这次认出的安装线路;不是本扩展的线路(或是停用了的码云)时清掉旧的。正在换线路时不记,免得把新记的盖回去。 */
function rememberLine(line: SourceLine | ''): void {
  if (updateState.updating) return;
  try {
    if (isLine(line)) localStorage.setItem(LINE_KEY, line);
    else localStorage.removeItem(LINE_KEY);
  } catch {
    /* 只影响酒馆没查成时先读哪条线路 */
  }
}

/**
 * TT 酒馆上次没连上的安装来源;没有记录、过了 HOST_RETRY_INTERVAL_MS、换了版本(在别处更新过)或不在 TT 酒馆里时返回 null。
 * 只用于自动检查:TT 酒馆每连不上一次都会弹一条红色的「后端错误」,而它连不上时本来也是由浏览器去查,
 * 所以这段时间内不再让它去连。原版酒馆连不上时不出声,每次照常去查,不走这里。
 */
function rememberedUnreachable(): UnreachableSource | null {
  if (!onTauriTavern()) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(HOST_UNREACHABLE_KEY) ?? 'null') as { at?: unknown; source?: unknown; version?: unknown } | null;
    if (!saved || saved.version !== PLUGIN_VERSION || typeof saved.at !== 'number') return null;
    if (Date.now() - saved.at < 0 || Date.now() - saved.at >= HOST_RETRY_INTERVAL_MS) return null;
    const { source } = saved;
    return isLine(source) || source === 'unknown' || source === 'other' ? source : null;
  } catch {
    return null;
  }
}

function rememberUnreachable(source: UnreachableSource): void {
  if (!onTauriTavern() || updateState.updating) return;
  try {
    // 码云记成认不出:在别处换过线路以后,才不会照旧的记录说停用
    localStorage.setItem(HOST_UNREACHABLE_KEY, JSON.stringify({ at: Date.now(), source: source === 'gitee' ? 'unknown' : source, version: PLUGIN_VERSION }));
  } catch {
    /* 只影响下次是否再让酒馆去连 */
  }
}

/** 酒馆连上了安装来源(检查成功、更新或换线路装好了):之后的自动检查照常让它去查。 */
function forgetUnreachable(): void {
  if (!onTauriTavern()) return;
  try {
    localStorage.removeItem(HOST_UNREACHABLE_KEY);
  } catch {
    /* 同上 */
  }
}

/**
 * 不靠酒馆、由浏览器去读版本号。用在两种时候:酒馆没查成(git fetch 失败或超时);安装来源是停用了的码云,酒馆去那里查不到新版本。
 * 安装来源是本扩展的仓库、或认不出时(按 GitHub 算)才查;其他仓库没有别的线路,算没查成。
 */
async function checkViaBrowser(source: UnreachableSource): Promise<UpdateCheckResult> {
  if (source === 'other') return 'failed';
  const line = source === 'unknown' ? 'github' : source;
  const retired = line === 'gitee';
  // 先读 GitLab:国内也连得上。reached 是第一条连得上的线路,就是安装来源自己时不劝人换
  const [gitlab, github, ...jsdelivr] = lineSources('gitlab', 'main');
  let reached: UpdateLine | '' = '';
  let release: Release | null = null;
  for (const [host, own] of [['gitlab', gitlab], ['github', github]] as const) {
    const read = await readSource(own);
    if (!reached && (read.version || read.limited)) reached = host;
    if (read.version) { release = read; break; }
  }
  release ??= await readRelease(jsdelivr);
  if (!release?.version && !retired) return 'failed';
  // 读完再记(停用的线路读不到也记,照样要提醒):先记的话,结论还没出来就会弹出换线路的窗口
  updateState.line = source === 'unknown' ? '' : line;
  updateState.oldAddress = retired; // GitHub 的旧地址这时不提醒:反正要换到别的线路
  updateState.sourceUnreachable = !retired;
  updateState.mirror = reached === line ? '' : reached;
  if (!release?.version) return 'failed';
  if (!isNewerVersion(release.version, PLUGIN_VERSION)) return noUpdate('up-to-date');
  updateState.available = true;
  updateState.unsupportedReason = '';
  const site = reached || (retired ? OTHER_LINE.gitee : line);
  updateState.changelogUrl = changelogUrlOf({ host: site, repo: OFFICIAL_REPOS[site] }, 'main');
  applyRelease(release);
  return 'available';
}

async function runCheck(force: boolean): Promise<UpdateCheckResult> {
  updateState.checking = true;
  updateState.offerReinstall = false;
  try {
    const install = await findInstall();
    if (!install) return noUpdate('unsupported', 'missing');
    const remembered = force ? null : rememberedUnreachable();
    if (remembered) return await checkViaBrowser(remembered);
    let resp: Response | null;
    try {
      resp = await postJson('/api/extensions/version', { extensionName: install.name, global: install.global }, 60_000);
    } catch {
      resp = null;
    }
    // 酒馆执行 git fetch 失败(返回 500 和报错)、超时或前置代理等不及:多半是服务器连不上安装来源
    if (!resp || resp.status >= 500) {
      const source = unreachableSource(resp ? await resp.text().catch(() => '') : '');
      rememberUnreachable(source);
      return await checkViaBrowser(source);
    }
    if (!resp.ok) return 'failed';
    forgetUnreachable();
    const info = (await resp.json()) as { currentBranchName?: string; currentCommitHash?: string; isUpToDate?: boolean; remoteUrl?: string };
    const remote = String(info.remoteUrl ?? '');
    // 不是 git 仓库(手动复制安装)时酒馆返回空的提交号和地址;来源是原版柏宝书时不更新
    if (!info.currentCommitHash || !remote) return noUpdate('unsupported', 'manual');
    if (UPSTREAM_REPO.test(remote)) return noUpdate('unsupported', 'upstream');
    const source = repoOf(remote);
    const line = lineOf(source);
    const oldAddress = isFormerRepo(source);
    rememberLine(line);
    // 码云停用了,酒馆去那里查到什么都不算数
    if (line === 'gitee') return await checkViaBrowser(line);
    updateState.line = line;
    updateState.oldAddress = oldAddress;
    updateState.sourceUnreachable = false;
    if (info.isUpToDate !== false) return noUpdate('up-to-date');
    // 从旧地址安装的,旧地址上多了提交不算数:读到新地址的版本号,确实更新才算有新版本(都读不到时照样提示,反正从新地址装)
    if (!oldAddress) updateState.available = true;
    updateState.unsupportedReason = '';
    const branch = String(info.currentBranchName || 'main');
    updateState.changelogUrl = source ? changelogUrlOf(line ? { host: line, repo: OFFICIAL_REPOS[line] } : source, branch) : '';
    if (source) {
      updateState.notesLoading = true;
      try {
        const release = await readRelease(line ? lineSources(line, branch) : repoSources(source, branch));
        if (oldAddress && release?.version && !isNewerVersion(release.version, PLUGIN_VERSION)) return noUpdate('up-to-date');
        applyRelease(release);
      } finally {
        updateState.notesLoading = false;
      }
    }
    updateState.available = true;
    return 'available';
  } catch {
    return 'failed';
  } finally {
    updateState.checking = false;
  }
}

let pendingCheck: Promise<UpdateCheckResult> | null = null;
let lastCheck: UpdateCheckResult | null = null;

/** 上次自动检查的记录;同一版本、在间隔内、结论是「已是最新」或「不能更新」时可以沿用(连同线路)。 */
function recentCheck(): UpdateCheckResult | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_CHECK_KEY) ?? 'null') as {
      at?: unknown; result?: unknown; version?: unknown; reason?: unknown; line?: unknown; unreachable?: unknown; mirror?: unknown;
    } | null;
    if (!saved || saved.version !== PLUGIN_VERSION || typeof saved.at !== 'number') return null;
    if (Date.now() - saved.at < 0 || Date.now() - saved.at >= UPDATE_CHECK_INTERVAL_MS) return null;
    const reason = saved.reason === 'manual' || saved.reason === 'upstream' || saved.reason === 'missing' ? saved.reason : null;
    if (saved.result !== 'up-to-date' && !(saved.result === 'unsupported' && reason)) return null;
    updateState.line = isLine(saved.line) ? saved.line : '';
    updateState.sourceUnreachable = saved.unreachable === true;
    updateState.mirror = isLine(saved.mirror) ? saved.mirror : '';
    return saved.result === 'up-to-date' ? noUpdate('up-to-date') : noUpdate('unsupported', reason ?? '');
  } catch {
    return null;
  }
}

function rememberCheck(result: UpdateCheckResult): void {
  try {
    // 有新版本或没查成时不记:下次刷新还要查,才能弹出更新窗口、或在网络恢复后查到。
    // 旧地址、停用的线路也不记:可能在「管理扩展」或别的设备上换过了,每次都问酒馆,免得照旧的记录再劝人换一次。
    // 正在更新或换线路时也不记:这次查到的是换之前的
    const { unsupportedReason: reason, line, oldAddress, sourceUnreachable: unreachable, mirror, updating } = updateState;
    if ((result === 'up-to-date' || result === 'unsupported') && !oldAddress && !updating) {
      localStorage.setItem(LAST_CHECK_KEY, JSON.stringify({ at: Date.now(), result, reason, line, unreachable, mirror, version: PLUGIN_VERSION }));
    } else {
      localStorage.removeItem(LAST_CHECK_KEY);
    }
  } catch {
    /* 只影响下次是否重查 */
  }
}

/**
 * 检查更新,结果写进 updateState。一次会话只查一次(刷新页面后重查),force=true 时重新查(手动检查,见 checkUpdateNow)。
 * 自动检查时,上次查过「已是最新」或「不能更新」且不到 3 小时就沿用(旧地址、停用的线路除外),不再让酒馆去查:
 * 每查一次都要酒馆对安装目录 git fetch,网络不好时频繁刷新页面会让好几次查询挂在后台,还会让之后的更新失败。
 * TT 酒馆里,上次没连上安装来源且不到一天时,自动检查也不让它去连,直接由浏览器查(见 rememberedUnreachable)。
 * 查询失败不清除上次的结论,也不打扰用户。
 */
export function checkForUpdate(force = false): Promise<UpdateCheckResult> {
  if (pendingCheck) return pendingCheck;
  if (lastCheck && !force) return Promise.resolve(lastCheck);
  const cached = force ? null : recentCheck();
  if (cached) {
    lastCheck = cached;
    return Promise.resolve(cached);
  }
  pendingCheck = runCheck(force)
    .then(result => {
      rememberCheck(result);
      return (lastCheck = result);
    })
    .finally(() => { pendingCheck = null; });
  return pendingCheck;
}

/** 不能在插件内更新时的说明,按原因。 */
const UNSUPPORTED_NOTICE = {
  manual: '这份棱镜宝书是手动复制的文件，不是用仓库地址安装的，不能在宝书里更新。请在酒馆的「管理扩展」里删除后，用仓库地址重新安装。',
  upstream: '这份棱镜宝书的安装来源是原版柏宝书的仓库，为免装上原版，不在宝书里更新。请在酒馆的「管理扩展」里删除后，用本仓库地址重新安装。',
  missing: '酒馆的扩展列表里没有找到棱镜宝书的安装目录，不能在宝书里更新。请到酒馆的「管理扩展」里查看安装情况。',
} as const;

function upToDateNotice(): string {
  const notice = `已经是最新版本 v${updateState.current}。`;
  if (updateState.line === 'gitee') return notice + spaced(`码云线路停用了，以后的新版本从${LINE_LABEL[defaultSwitchTarget()]}安装，请点设置页最下面的「更换线路…」换过去。`);
  if (!updateState.sourceUnreachable) return notice;
  const { line, mirror } = updateState;
  return notice + spaced(`酒馆服务器连不上${line ? LINE_LABEL[line] : '安装来源'}，这次是浏览器查的${mirror ? `；有新版本时，可以改从${LINE_LABEL[mirror]}安装` : ''}。`);
}

/**
 * 手动检查一次(设置页的「检查更新」、更新窗口里的「重新检查」):让酒馆重新去查,有新版本就打开更新窗口,其余情况提示一句。
 * 查出没有新版本或不能更新时,开着的更新窗口随之关掉;没查成时保留上次的结论,窗口不动。
 */
export async function checkUpdateNow(): Promise<UpdateCheckResult> {
  const result = await checkForUpdate(true);
  if (result === 'available') {
    openUpdateDialog();
    return result;
  }
  if (result === 'failed') {
    toast('检查更新失败：酒馆服务器可能连不上安装来源，浏览器也没读到别的线路上的版本信息，可以稍后再试。', 'error');
    return result;
  }
  closeUpdateDialog();
  if (result === 'up-to-date') toast(upToDateNotice(), 'success');
  else toast(UNSUPPORTED_NOTICE[updateState.unsupportedReason || 'manual'], 'warning');
  return result;
}

/** 更新失败时给用户看的原因。 */
function updateFailure(status: number): string {
  if (status === 403) return '本扩展装在所有用户共用的目录里，只有管理员账号能更新。';
  if (status === 404) return '没有找到本扩展的安装目录，可以在酒馆的「管理扩展」里更新或重新安装。';
  const { line } = updateState;
  if (line) return spaced(`酒馆没能拉取新版本：可能是服务器连不上${LINE_LABEL[line]}，或扩展目录里的文件被改动过。可以稍后再试，或点「重新安装…」重新下载一份。`);
  return '酒馆没能拉取新版本：可能是服务器连不上安装来源，或扩展目录里的文件被改动过。可以稍后再试，或在酒馆的「管理扩展」里更新；仍然失败时，删除后重新安装。';
}

/** 本扩展的安装位置;取不到酒馆的扩展列表或列表里没有时抛错,说明原因。 */
async function requireInstall(): Promise<Install> {
  let install: Install | null;
  try {
    install = await findInstall();
  } catch {
    // 酒馆的扩展列表都没取到:多半是服务器连不上或登录已过期,不是安装目录不在
    throw new Error('没能向酒馆确认安装位置：可能是酒馆服务器连不上，或登录已过期。请刷新页面后再试。');
  }
  if (!install) throw new Error(updateFailure(404));
  return install;
}

/** 刷新后要提示的内容记下来,过 RELOAD_DELAY_MS 刷新酒馆。走到这里时酒馆刚从安装来源(或新线路)拉取成功。 */
function reloadAfter(switchedTo?: SourceLine): void {
  forgetUnreachable();
  try {
    localStorage.setItem(UPDATED_FROM_KEY, PLUGIN_VERSION);
    if (switchedTo) {
      localStorage.setItem(SWITCHED_TO_KEY, switchedTo);
      if (isLine(switchedTo)) localStorage.setItem(LINE_KEY, switchedTo);
      else {
        // 两条线路都装不上才会先装码云的,刷新后别马上又催着换
        localStorage.removeItem(LINE_KEY);
        localStorage.setItem(OLD_ADDRESS_ASKED_KEY, GITEE_LAST_VERSION);
      }
      // 上次检查记下的线路已经不对了
      localStorage.removeItem(LAST_CHECK_KEY);
    }
  } catch {
    /* 只影响刷新后的提示 */
  }
  setTimeout(() => location.reload(), RELOAD_DELAY_MS);
}

/**
 * 更新到安装来源的最新版本:调用酒馆的扩展更新接口,成功后过 RELOAD_DELAY_MS 自动刷新酒馆。
 * 返回 updated(已更新,即将刷新)或 up-to-date(已是最新,不刷新);失败时抛错,原因同时写进 updateState.error。
 */
export async function performUpdate(): Promise<'updated' | 'up-to-date'> {
  if (updateState.updating) throw new Error('正在更新，请稍候。');
  updateState.updating = true;
  updateState.error = '';
  updateState.offerReinstall = false;
  let reloading = false;
  try {
    const install = await requireInstall();
    let resp: Response;
    try {
      resp = await postJson('/api/extensions/update', { extensionName: install.name, global: install.global }, 120_000);
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw new Error('更新请求超时：酒馆可能还在后台下载新版本，稍等一会儿刷新页面，看看版本号有没有变。');
      throw new Error('连不上酒馆服务器，请确认酒馆还在运行后再试。');
    }
    if (!resp.ok) {
      // 拉取失败(连不上安装来源或文件被改动过)时,重新安装多半能装上
      updateState.offerReinstall = resp.status >= 500 && updateState.line !== '';
      throw new Error(updateFailure(resp.status));
    }
    const data = (await resp.json().catch(() => ({}))) as { isUpToDate?: boolean };
    updateState.available = false;
    if (data.isUpToDate === true) return 'up-to-date';
    reloading = true;
    reloadAfter();
    return 'updated';
  } catch (e) {
    updateState.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    if (!reloading) updateState.updating = false;
  }
}

/** 换线路时已删除、还没装上的那份安装;再次安装时不再删除。 */
let removedInstall: Install | null = null;

/** 浏览器从这条线路自己的文件(不含 jsDelivr)读到的版本号;读不到时为空串,limited 见 readSource。停用了的码云不读。 */
async function probeLine(line: SourceLine): Promise<{ version: string; limited: boolean }> {
  const [own] = repoSources({ host: line, repo: OFFICIAL_REPOS[line] }, 'main');
  if (!own) return { version: '', limited: false };
  const { status, text } = await fetchFile(own('manifest.json'));
  return { version: manifestVersion(text), limited: status === 429 };
}

/** 刷新页面前没装好时怎么办。 */
function manualInstallHint(target: SourceLine): string {
  return `刷新页面前没装好的话，需要在酒馆的「扩展」→「安装扩展」里填 ${LINE_URL[target]} 重新安装；设置、聊天和记忆都保存在酒馆里，不受影响。`;
}

async function removeInstall(install: Install, target: SourceLine): Promise<void> {
  let resp: Response;
  try {
    resp = await postJson('/api/extensions/delete', { extensionName: install.name, global: install.global }, 60_000);
  } catch {
    throw new Error('连不上酒馆服务器，没有改动现有的安装。请确认酒馆还在运行后再试。');
  }
  if (resp.status === 403) throw new Error('本扩展装在所有用户共用的目录里，只有管理员账号能换线路。');
  if (!resp.ok) throw new Error(`酒馆没能删除现有的安装目录（HTTP ${resp.status}）。可以稍后再试，或在酒馆的「管理扩展」里删除棱镜宝书后，用「安装扩展」填 ${LINE_URL[target]} 重新安装。`);
}

async function installFrom(target: SourceLine, install: Install): Promise<void> {
  const label = LINE_LABEL[target];
  let resp: Response;
  try {
    // 酒馆的安装接口(git clone)本身不限时
    resp = await postJson('/api/extensions/install', { url: LINE_URL[target], global: install.global }, 300_000);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw new Error(spaced(`安装请求超时：酒馆可能还在从${label}下载。稍等一会儿刷新页面；刷新后没有棱镜宝书时，在酒馆的「扩展」→「安装扩展」里填 ${LINE_URL[target]} 重新安装。`));
    throw new Error(`连不上酒馆服务器：旧版本已删除，新版本还没装上。请确认酒馆还在运行后点「重新安装」。${manualInstallHint(target)}`);
  }
  if (resp.ok) return;
  if (resp.status === 409) throw new Error(`酒馆的扩展目录里已经有同名文件夹，可能刚才已经装好了。请刷新页面，看看版本号；没有棱镜宝书时，在「管理扩展」里查看后，用 ${LINE_URL[target]} 重新安装。`);
  throw new Error(spaced(`旧版本已删除，但酒馆没能从${label}下载新版本（多半是服务器连不上${label}）。可以点「重新安装」再试，或在上面换一条线路。`) + manualInstallHint(target));
}

/**
 * 换线路:浏览器先确认读得到那条线路上的版本号、且不比当前旧,再请酒馆删除安装目录,从那条线路的地址重新安装,
 * 成功后过 RELOAD_DELAY_MS 自动刷新酒馆。删除后没装上时记下(updateState.reinstallPending),再调用时直接安装(可以换线路)。
 * 失败时抛错,原因同时写进 updateState.error。
 */
export async function switchLine(target: SourceLine): Promise<void> {
  if (updateState.updating) throw new Error('正在更新，请稍候。');
  updateState.updating = true;
  updateState.error = '';
  updateState.switchTarget = target;
  let reloading = false;
  try {
    let install = removedInstall;
    if (!install) {
      install = await requireInstall();
      const label = LINE_LABEL[target];
      // 浏览器都读不到时,酒馆多半也连不上;先不动现有的安装。两种情况除外:网站连得上、只是读的次数用完了(见 probeLine);
      // 从旧地址换到同一个网站的新地址,酒馆刚连上过那个网站
      const { version, limited } = await probeLine(target);
      const hostReached = limited || (updateState.oldAddress && target === updateState.line);
      if (!version && !hostReached) throw new Error(spaced(`连不上${label}（浏览器没读到${label}上的版本信息），没有改动现有的安装。请检查网络后再试；酒馆自己连得上${label}的话，也可以在酒馆的「管理扩展」里删除棱镜宝书，再用「安装扩展」填 ${LINE_URL[target]} 重新安装。`));
      if (version && isNewerVersion(PLUGIN_VERSION, version)) throw new Error(spaced(`${label}上还是旧版本 v${version}（当前 v${PLUGIN_VERSION}），没有改动现有的安装，以免装回旧版本。请过一阵再试。`));
      await removeInstall(install, target);
      removedInstall = install;
      updateState.reinstallPending = true;
    }
    await installFrom(target, install);
    removedInstall = null;
    updateState.reinstallPending = false;
    reloading = true;
    reloadAfter(target);
  } catch (e) {
    updateState.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    if (!reloading) updateState.updating = false;
  }
}

/** 本机 README 的地址:扩展目录下的文件由酒馆直接提供,加上版本号免得浏览器拿到旧缓存。 */
function localReadmeUrl(): string {
  return versionedAssetUrl('../README.md', import.meta.url);
}

/**
 * 插件内更新或换线路并自动刷新后调用(启动时):从本机新装好的 README 读出比旧版本新的「X.Y.Z 的改动」,
 * 弹出「更新完成」窗口;没有新内容或读不到时只提示一句。换了线路时另提示一句。读的是本机文件,不依赖外网。
 */
export async function announceUpdated(): Promise<void> {
  let from: string | null;
  let switchedTo: string | null;
  try {
    from = localStorage.getItem(UPDATED_FROM_KEY);
    switchedTo = localStorage.getItem(SWITCHED_TO_KEY);
    if (from !== null) localStorage.removeItem(UPDATED_FROM_KEY);
    if (switchedTo !== null) localStorage.removeItem(SWITCHED_TO_KEY);
  } catch {
    return;
  }
  const line = isSourceLine(switchedTo) ? switchedTo : null;
  if (line === 'gitee') toast('已从码云装上棱镜宝书。码云线路停用了，请记得换线路。', 'warning');
  else if (line) toast(spaced(`已改用${LINE_LABEL[line]}线路，之后从${LINE_LABEL[line]}检查和安装更新。`), 'success');
  if (from === null) return;
  const notes = from !== PLUGIN_VERSION ? parseUpdateNotes((await fetchFile(localReadmeUrl(), false)).text, from) : [];
  if (notes.length) {
    updateState.updatedFrom = from;
    updateState.updatedNotes = notes;
    updateState.updatedDialogOpen = true;
    return;
  }
  // 先装上码云留着的版本时,可能比原来的旧
  if (isNewerVersion(PLUGIN_VERSION, from)) toast(`棱镜宝书已更新到 v${PLUGIN_VERSION}。`, 'success');
  else if (!line) toast('棱镜宝书已更新。', 'success');
}

export function closeUpdatedDialog(): void {
  updateState.updatedDialogOpen = false;
}

let autoShown = false;

/** 现在要自动弹出哪个窗口:有新版本时是更新窗口;安装来源不再更新时是「更换线路」窗口(「更新完成」窗口开着时先不弹);没有时为空。 */
export function updatePrompt(): 'update' | 'switch' | '' {
  if (updateState.available) return 'update';
  return updateState.oldAddress && !updateState.updatedDialogOpen ? 'switch' : '';
}

/**
 * 打开宝书时调用:有新版本就弹出更新窗口;没有新版本、但安装来源是旧地址或停用了的码云时,弹出「更换线路」窗口提醒换过去(每个版本只提醒一次)。
 * 每次打开酒馆最多自动弹一次,点「以后再说」后这次不再弹。
 */
export function showUpdateDialogOnce(): void {
  const prompt = updatePrompt();
  if (autoShown || !prompt) return;
  if (prompt === 'update') {
    autoShown = true;
    openUpdateDialog();
    return;
  }
  try {
    if (localStorage.getItem(OLD_ADDRESS_ASKED_KEY) === PLUGIN_VERSION) return;
    localStorage.setItem(OLD_ADDRESS_ASKED_KEY, PLUGIN_VERSION);
  } catch {
    /* 记不下来时每次打开酒馆提醒一次 */
  }
  autoShown = true;
  openSwitchDialog();
}

export function openUpdateDialog(): void {
  updateState.error = '';
  updateState.offerReinstall = false;
  updateState.dialogOpen = true;
}

/** 关闭更新窗口;更新进行中时不关。 */
export function closeUpdateDialog(): void {
  if (!updateState.updating) updateState.dialogOpen = false;
}

/** 默认改用的线路:酒馆连不上安装来源、或从停用的码云安装的,是浏览器刚连上过的那条;从旧地址安装的是同一条线路(换到新地址);平时是另一条。认不出安装来源时按从 GitHub 安装算。 */
export function defaultSwitchTarget(): UpdateLine {
  const { line, mirror, sourceUnreachable, oldAddress } = updateState;
  if (line === 'gitee') return mirror || OTHER_LINE.gitee;
  return (sourceUnreachable && mirror) || (oldAddress && line) || OTHER_LINE[line || 'github'];
}

/** 可以换用的线路:除了正在用的那条;从旧地址或码云安装的、拉取新版本失败的,两条都行。旧安装已删除、还没装上时再加上码云:两条都装不上的,先装上那里留着的版本。 */
export function switchChoices(): SourceLine[] {
  const { reinstallPending, oldAddress, offerReinstall, line } = updateState;
  return reinstallPending ? [...SOURCE_LINES] : LINES.filter(choice => oldAddress || offerReinstall || choice !== line);
}

/** 打开「更换线路」窗口(关掉更新窗口);旧安装已删除、还没装上时沿用上次的线路。 */
export function openSwitchDialog(target: SourceLine = defaultSwitchTarget()): void {
  if (updateState.updating) return;
  if (!updateState.reinstallPending) {
    updateState.switchTarget = target;
    updateState.error = '';
  }
  updateState.dialogOpen = false;
  updateState.switchDialogOpen = true;
}

/** 关闭「更换线路」窗口;正在安装,或旧安装已删除、还没装上时不关。 */
export function closeSwitchDialog(): void {
  if (updateState.updating || updateState.reinstallPending) return;
  updateState.switchDialogOpen = false;
  updateState.offerReinstall = false;
}
