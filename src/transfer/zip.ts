/**
 * 备份用的 ZIP 读写,只做用得到的部分:文件名一律 UTF-8;能压就用 deflate(浏览器自带的 CompressionStream),
 * 浏览器太旧就原样存;不加密、不分卷、不用 ZIP64(单个文件和整个包都要小于 4GB)。
 * 写的时候每个文件压好就存成 Blob,读的时候用到哪个才取哪一段,不把整个包放进内存。
 */

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LIMIT = 0xffffffff;
/** 读包时单个文件解开后的上限:聊天再长也到不了,超过的多半不是备份。 */
const MAX_ENTRY = 1024 * 1024 * 1024;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const part = (data: Uint8Array): Blob => new Blob([data as Uint8Array<ArrayBuffer>]);
const throughStream = (data: Blob, stream: GenericTransformStream): Promise<ArrayBuffer> =>
  new Response(data.stream().pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>)).arrayBuffer();

/** 压缩;浏览器没有 deflate-raw 时返回 null(原样存)。 */
async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await throughStream(part(data), new CompressionStream('deflate-raw')));
  } catch {
    return null;
  }
}

async function inflate(data: Blob): Promise<Uint8Array> {
  let stream: DecompressionStream;
  try {
    stream = new DecompressionStream('deflate-raw');
  } catch {
    throw new Error('这个浏览器太旧，解不开压缩包。请更新浏览器（或系统 WebView）后再试');
  }
  try {
    return new Uint8Array(await throughStream(data, stream));
  } catch {
    throw new Error('文件损坏了，请重新导出');
  }
}

/** 本地时间换成 ZIP 用的 DOS 时间。 */
function dosTime(at: Date): { time: number; date: number } {
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
    date: ((Math.max(1980, at.getFullYear()) - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

export class ZipWriter {
  private parts: Blob[] = [];
  private directory: Uint8Array[] = [];
  private offset = 0;

  constructor(private readonly at = new Date()) {}

  /** store 为 true 时不压(图片这类已经压过的)。 */
  async add(name: string, data: Uint8Array, store = false): Promise<void> {
    const path = new TextEncoder().encode(name);
    const packed = store ? null : await deflate(data);
    const method = packed && packed.length < data.length ? 8 : 0;
    const body = method ? packed! : data;
    if (this.offset + body.length + path.length + 30 > LIMIT) throw new Error('备份超过 4 GB，请分几次导出。');
    const { time, date } = dosTime(this.at);
    const crc = crc32(data);
    // 本地文件头和目录项里相同的一段:从「需要的版本」到「附加信息长度」
    const shared = (view: DataView, at: number) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true); // 文件名是 UTF-8
      view.setUint16(at + 4, method, true);
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, date, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, body.length, true);
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, path.length, true);
    };
    const head = new Uint8Array(30 + path.length);
    const headView = new DataView(head.buffer);
    headView.setUint32(0, LOCAL, true);
    shared(headView, 4);
    head.set(path, 30);
    const entry = new Uint8Array(46 + path.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, CENTRAL, true);
    entryView.setUint16(4, 20, true);
    shared(entryView, 6);
    entryView.setUint32(42, this.offset, true);
    entry.set(path, 46);
    this.parts.push(part(head), part(body));
    this.directory.push(entry);
    this.offset += head.length + body.length;
  }

  finish(): Blob {
    if (this.directory.length > 0xfffe) throw new Error('备份里的文件太多，请分几次导出。');
    const size = this.directory.reduce((sum, entry) => sum + entry.length, 0);
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, END, true);
    view.setUint16(8, this.directory.length, true);
    view.setUint16(10, this.directory.length, true);
    view.setUint32(12, size, true);
    view.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.directory.map(part), part(end)], { type: 'application/zip' });
  }
}

export interface ZipEntry {
  name: string;
  /** 解开后的大小 */
  size: number;
  bytes(): Promise<Uint8Array>;
}

/**
 * 没有标明编码的文件名是 UTF-8 还是 GB18030(Windows 自带的压缩)。整个包一起看:单独一个字两种都可能说得通,
 * 只要有一个名字不是 UTF-8,就全部按 GB18030 认。
 */
function unmarkedEncoding(names: Uint8Array[]): 'utf-8' | 'gb18030' {
  try {
    for (const name of names) new TextDecoder('utf-8', { fatal: true }).decode(name);
    return 'utf-8';
  } catch {
    return 'gb18030';
  }
}

const slice = async (file: Blob, from: number, to: number): Promise<DataView> => new DataView(await file.slice(from, to).arrayBuffer());

/** 文件开头是不是 ZIP。 */
export async function looksLikeZip(file: Blob): Promise<boolean> {
  if (file.size < 22) return false;
  const mark = (await slice(file, 0, 4)).getUint32(0, true);
  return mark === LOCAL || mark === END;
}

/** 读出包里的文件清单(不含文件夹);内容用到时再取。 */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  const tailAt = Math.max(0, file.size - 22 - 0xffff);
  const tail = await slice(file, tailAt, file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error('压缩包不完整，可能没有下载或传输完。');
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (count === 0xffff || start === LIMIT) throw new Error('压缩包的格式不支持（ZIP64）。请直接用导出时得到的文件，不要重新打包。');
  if (start + size > file.size) throw new Error('压缩包不完整，可能没有下载或传输完。');
  const dir = await slice(file, start, start + size);
  const found: Array<{ raw: Uint8Array; utf8: boolean; size: number; bytes: ZipEntry['bytes'] }> = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== CENTRAL) throw new Error('压缩包的目录损坏了，请重新导出。');
    const flags = dir.getUint16(at + 8, true);
    const method = dir.getUint16(at + 10, true);
    const crc = dir.getUint32(at + 16, true);
    const packed = dir.getUint32(at + 20, true);
    const plain = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const offset = dir.getUint32(at + 42, true);
    const raw = new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength);
    at += 46 + nameLength + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
    found.push({
      raw,
      utf8: !!(flags & 0x0800),
      size: plain,
      bytes: async () => {
        if (flags & 1) throw new Error('压缩包加了密码，请先解开再导入');
        if (plain > MAX_ENTRY) throw new Error('文件太大，不像是备份里的');
        const head = await slice(file, offset, offset + 30);
        if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new Error('文件损坏了，请重新导出');
        const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const body = file.slice(from, from + packed);
        let data: Uint8Array;
        if (method === 0) data = new Uint8Array(await body.arrayBuffer());
        else if (method === 8) data = await inflate(body);
        else throw new Error('用了不支持的压缩方式，请直接用导出时得到的文件');
        if (data.length !== plain || crc32(data) !== crc) throw new Error('文件损坏了，请重新导出');
        return data;
      },
    });
  }
  const unmarked = unmarkedEncoding(found.filter(f => !f.utf8).map(f => f.raw));
  return found
    // 有的软件用反斜杠分文件夹,统一成斜杠;文件夹自己的条目不要
    .map(({ raw, utf8, size: plain, bytes }) => ({ name: new TextDecoder(utf8 ? 'utf-8' : unmarked).decode(raw).replace(/\\/g, '/'), size: plain, bytes }))
    .filter(entry => !entry.name.endsWith('/'));
}
