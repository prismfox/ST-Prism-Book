/**
 * 去掉思考过程,返回它后面的内容;开头是没闭合的思考块时返回 null。
 *  - 成对的 <think>…</think> / <thinking>…</thinking> 整块去掉(大小写不敏感);
 *  - 未闭合的检查块可能只是被截断的草稿,不能把其中的 JSON 当成最终结果;
 *  - assistant prefill 场景下,返回可能只包含续写的思维链正文 + </thinking> + JSON,没有开头 <thinking>:
 *    此时丢弃最后一个闭合标签及其之前的全部文本。
 */
function afterThinking(text: string): string | null {
  let s = text.replace(/<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  if (/^<think(?:ing)?\b/i.test(s)) return null;
  const danglingThinkClose = s.match(/<\/think(?:ing)?>/gi);
  if (danglingThinkClose) {
    const lastClose = Math.max(
      s.toLowerCase().lastIndexOf('</think>'),
      s.toLowerCase().lastIndexOf('</thinking>'),
    );
    if (lastClose >= 0) {
      const close = s.slice(lastClose).match(/^<\/think(?:ing)?>/i)?.[0] ?? '';
      s = s.slice(lastClose + close.length).trim();
    }
  }
  return s;
}

/**
 * s 是否整段就是一个 JSON 对象:第一个 { 配对的 } 正好是最后一个字符。按字符串和转义跟踪括号,不要求内容能解析
 * (引号、逗号写错的由后面的容错解析处理)。对象后面还跟着别的内容(另一个对象、文字)的不算。
 */
function isWholeObject(s: string): boolean {
  if (!s.startsWith('{') || !s.endsWith('}')) return false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth < 0 || (depth === 0 && i < s.length - 1)) return false;
    }
  }
  return depth === 0 && !inString;
}

/**
 * 最终 JSON 后面多写的闭合标签:个别模型会在结果后面再写一个 </thinking>(…核对…</thinking>{JSON}</thinking>)。
 * 「最后一个闭合标签之后才是结果」这条规则会把它当成思考的结尾,连前面的 JSON 一起丢掉,整条回复被判成没有结果。
 *
 * 只认一种形状:回复以闭合标签结尾(可以连着几个),去掉它以后——
 *  1. 前面还有闭合标签,而且按出现的先后数下来,到那里思考块都已经收尾(开标签 +1,闭合标签 -1、不减到 0 以下:
 *     预填充时回复里没有开头的标签)。层数不为 0 说明后面的内容还在某个思考块里,末尾的标签是在给它收尾;
 *  2. 最后一个闭合标签后面的那段原文(「结果」),正好是照原来的步骤(afterThinking)处理后剩下的全部内容:
 *     结果里没有思考标签,结果前面也没有落在思考之外的文字。afterThinking 是按小写后的下标切原串的,
 *     前面有小写后会变长的字符(İ)时下标会偏,这种回复不认;
 *  3. 结果整段就是一个 JSON 对象;带 ``` 围栏时,必须是一对围栏正好包住整段(下面取围栏用的是同一条正则),
 *     别处出现围栏符的不认。
 * 都成立时返回去掉末尾标签后应保留的长度,其余情况返回 -1、照旧处理。
 *
 * 所以:这一步生效时,原来的步骤读不出结果(末尾的标签配不上任何开标签,它后面什么都没有);
 * 这一步不生效时,走的就是原来的步骤。读出的只会是「最后一个闭合标签和末尾标签之间的那个对象」。
 * 导出给 replyAnatomy.ts 的同一套步骤用。
 */
export function strayThinkCloseAt(s: string): number {
  let end = s.trimEnd().length;
  let found = false;
  for (;;) {
    // 只看最后 11 个字符(</thinking> 的长度);用和别处一样的正则,认的标签写法才一致
    const close = /<\/think(?:ing)?>$/i.exec(s.slice(Math.max(0, end - 11), end))?.[0].length ?? 0;
    if (!close) break;
    end = s.slice(0, end - close).trimEnd().length;
    found = true;
  }
  if (!found) return -1;
  const head = s.slice(0, end);

  let depth = 0;
  let resultFrom = -1;
  for (const tag of head.matchAll(/<\/think(?:ing)?>|<think(?:ing)?\b/gi)) {
    if (tag[0][1] === '/') {
      depth = Math.max(0, depth - 1);
      resultFrom = (tag.index ?? 0) + tag[0].length;
    } else {
      depth++;
    }
  }
  if (resultFrom < 0 || depth > 0) return -1;
  if (head.slice(0, resultFrom).toLowerCase().length !== resultFrom) return -1;

  const result = head.slice(resultFrom).trim();
  if (afterThinking(head) !== result) return -1;

  let body = result;
  if (result.includes('```')) {
    // 先看首尾,免得没有闭围栏时让下面的正则在一长串空白上来回退
    if (!result.startsWith('```') || !result.endsWith('```')) return -1;
    const fence = result.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (!fence || fence.index !== 0 || fence[0].length !== result.length) return -1;
    body = fence[1].trim();
  }
  return isWholeObject(body) ? end : -1;
}

/**
 * 从 LLM 文本输出里健壮地提取 JSON 对象。
 * 应对:```json 围栏、思维链前后缀、智能引号、尾随逗号。
 */
export function extractJsonObject<T = unknown>(raw: string): T | null {
  if (!raw || typeof raw !== 'string') return null;

  let s = raw.trim();

  // 最终 JSON 后面多写的闭合标签先去掉,否则下面会把 JSON 当成思考的一部分丢掉
  const stray = strayThinkCloseAt(s);
  if (stray >= 0) s = s.slice(0, stray).trim();

  // 去掉思考过程(成对的块、预填充留下的闭合标签);开头是没闭合的检查块时不读
  const rest = afterThinking(s);
  if (rest === null) return null;
  s = rest;

  // 去掉 ```json ... ``` / ``` ... ``` 围栏
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  // 截取第一个 { 到最后一个 } 之间(去掉前后说明文字)
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) return null;
  let body = s.slice(first, last + 1);

  // 直接尝试
  const direct = tryParse<T>(body);
  if (direct !== null) return direct;

  // 容错清洗:智能引号 -> 直引号,去尾随逗号
  const cleaned = body
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/,\s*([}\]])/g, '$1');
  const cleanedParsed = tryParse<T>(cleaned);
  if (cleanedParsed !== null) return cleanedParsed;

  // 仍失败:多半是正文里有未转义的英文双引号(如英文对白 He said "hi")。补转义后再试。
  // 原串与清洗串各补一次(清洗把智能引号变直引号后可能新增野引号,故也要补)。
  const repaired = tryParse<T>(escapeStrayQuotes(body));
  if (repaired !== null) return repaired;
  return tryParse<T>(escapeStrayQuotes(cleaned));
}

/**
 * 补转义:把「字符串值内部未转义的双引号」补成 \"。仅在直接/清洗解析都失败后作兜底。
 * 逐字符扫描并跟踪是否在字符串内:字符串内遇到 " 时,向后看第一个非空白字符——只有它是
 * 结构符(: , } ] 或结尾)时才当作结束引号,否则判为正文里的野引号并补成 \"。
 * 对本就合法的 JSON 是恒等变换(合法 JSON 的字符串内不存在未转义的 "),故绝不会把能解析的弄坏;
 * 遇到真正歧义(野引号紧贴 ASCII 逗号)时会解析失败落到重试,不会静默截断成错数据。
 * 导出只为让失败诊断(replyAnatomy.ts 里带位置的同一套步骤)和它对拍。
 */
export function escapeStrayQuotes(s: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inString) {
      out += c;
      if (c === '"') inString = true;
      continue;
    }
    if (c === '\\') {
      // 保留转义对(\" \\ \n 等)整体原样搬过去,不误判其中的引号
      out += c;
      if (i + 1 < s.length) { out += s[i + 1]; i++; }
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      const next = j < s.length ? s[j] : '';
      if (next === '' || next === ':' || next === ',' || next === '}' || next === ']') {
        out += c;        // 结束引号
        inString = false;
      } else {
        out += '\\"';    // 正文野引号 -> 补转义
      }
      continue;
    }
    out += c;
  }
  return out;
}

function tryParse<T>(s: string): T | null {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}
