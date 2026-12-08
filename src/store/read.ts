import type { FileIo } from '../ports.js';
import { narrowThrown } from '../domain/errors.js';
import type { AppError } from '../domain/errors.js';
import { parseWatchlist, SUPPORTED_WATCHLIST_VERSIONS } from './schema.js';
import type { StoredWatchlist, WatchlistParseOutcome } from './schema.js';

/**
 * 读取结果的三态联合（data-model.md §7）。
 *
 * 'absent' 必须单独成一个分支，不得在这一层就直接折叠成"空清单"返回：
 * list 命令遇到它要输出"尚无追踪仓库"且绝不创建文件（FR-013 / US2 场景 1），
 * add 命令遇到它则要建目录建文件（FR-008）。两条命令对同一种磁盘状态的处理完全相反，
 * 所以这个区别必须留在类型里，由每个调用方各自穷尽分支后自行决定，而不是在这一层
 * 替所有调用方预先做掉这个决定（已裁决保留）。
 */
export type ReadOutcome =
  | { readonly tag: 'loaded'; readonly watchlist: StoredWatchlist }
  | { readonly tag: 'absent' }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 判定顺序严格照 research.md R-08 / contracts/watchlist-file.md §5，不可调换：
 *   1) fileIo.readText 的 'absent'（适配器已把 ENOENT 归到这里）→ ReadOutcome.absent
 *   2) fileIo.readText 的 'io-failure'（其他 errno）→ failed(io-failure)
 *   3) 读到内容但 0 字节 → failed(watchlist-corrupt / empty-file)
 *   4) JSON.parse 抛错 → failed(watchlist-corrupt / invalid-json)
 *   5) parseWatchlist 的三分支 → ok/corrupt/version-unsupported 各自映射
 *
 * path 字段统一填完整的 filePath——FR-015 与 FR-030 都要求诊断里出现存储文件的完整路径，
 * 不能让用户自己去猜是哪一个文件。
 */
export async function loadWatchlist(fileIo: FileIo, filePath: string): Promise<ReadOutcome> {
  const outcome = await fileIo.readText(filePath);

  switch (outcome.tag) {
    case 'absent':
      return { tag: 'absent' };

    case 'io-failure':
      /*
       * 这一步与上一步（absent）的区分是 FR-013 与 FR-020 的分界：错一步就会把
       * "首次运行、文件尚不存在"误报成 IO 错误；或者反过来，把"权限不足读不到文件"
       * 悄悄当成空清单——这种情况一旦流到 add 命令，会用 saveWatchlist 把一个
       * 实际读不到、但磁盘上可能仍有内容的文件直接覆盖掉，是数据丢失级别的事故。
       */
      return {
        tag: 'failed',
        error: {
          tag: 'io-failure',
          path: filePath,
          operation: 'read',
          code: outcome.code,
          message: outcome.message,
        },
      };

    case 'content':
      return parseLoadedText(filePath, outcome.text);
  }
}

/**
 * 已经读到字节内容之后的分支：0 字节 → JSON 语法 → parseWatchlist 的三分支。
 * 从 loadWatchlist 里拆出来，是因为这一段要引入 try/catch（JSON.parse 会抛异常），
 * 和上面纯粹的 switch 分派放在同一个函数体里会让控制流变得难读。
 */
function parseLoadedText(filePath: string, text: string): ReadOutcome {
  if (text.length === 0) {
    /*
     * 必须在 JSON.parse 之前单独判定，不能让空字符串直接落进下面的 try/catch：
     * JSON.parse('') 本来也会抛错，一样会落到 invalid-json、一样是退出码 3，
     * 但诊断信息会变成一句含糊的 JSON 语法错误。spec 的 Assumptions 明确说
     * "0 字节更可能是写入中断残留"而不是手工改坏的语法错误，给它独立的原因分支
     * 才能让用户看懂究竟发生了什么（SC-003），不与"手改坏了 JSON 语法"混成一类。
     */
    return {
      tag: 'failed',
      error: { tag: 'watchlist-corrupt', path: filePath, reason: { tag: 'empty-file' } },
    };
  }

  try {
    // JSON.parse 的 lib 签名返回 any；显式标注成 unknown 是 no-unsafe-assignment
    // 唯一认可的安全方向（research.md R-02）。整个代码库里 JSON.parse 只允许出现在这一处。
    const raw: unknown = JSON.parse(text);
    return mapParseOutcome(filePath, parseWatchlist(raw));
  } catch (e) {
    // catch (e) 的 e 是 unknown，禁止直取 e.message，一律经 narrowThrown 收窄
    // （全仓库 catch 的唯一出口），取其中的可读文本填进 invalid-json 的 message。
    const narrowed = narrowThrown(e);
    const message = narrowed.tag === 'errno' ? narrowed.message : narrowed.text;
    return {
      tag: 'failed',
      error: {
        tag: 'watchlist-corrupt',
        path: filePath,
        reason: { tag: 'invalid-json', message },
      },
    };
  }
}

/** parseWatchlist 的三分支到 ReadOutcome 的映射：switch 穷尽三个 tag，不加 default。 */
function mapParseOutcome(filePath: string, parsed: WatchlistParseOutcome): ReadOutcome {
  switch (parsed.tag) {
    case 'ok':
      return { tag: 'loaded', watchlist: parsed.watchlist };

    case 'corrupt':
      return {
        tag: 'failed',
        error: { tag: 'watchlist-corrupt', path: filePath, reason: parsed.reason },
      };

    case 'version-unsupported':
      return {
        tag: 'failed',
        error: {
          tag: 'watchlist-version-unsupported',
          path: filePath,
          found: parsed.found,
          supported: SUPPORTED_WATCHLIST_VERSIONS,
        },
      };
  }
}
