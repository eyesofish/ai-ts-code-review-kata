import type { AppError, IoOperation } from '../domain/errors.js';
import type { FileIo, PrepareOutcome, StepOutcome } from '../ports.js';
import type { StorageLayout } from './paths.js';
import type { StoredWatchlist } from './schema.js';
import { serializeWatchlist } from './schema.js';

/**
 * 写入编排的最终结果：只有两个分支，失败时必须带结构化的 AppError
 * （宪法原则 III / FR-018）——调用方从不会拿到一个裸 Error 或字符串。
 */
export type WriteOutcome =
  | { readonly tag: 'ok' }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 把一次 IO 步骤的失败（code + message）包成本文件统一的 WriteOutcome.failed。
 * operation 必须由调用处显式传入，不能从 failure 本身推断——StepOutcome 与
 * PrepareOutcome 的 io-failure 分支并不携带"发生在哪一步"这个信息，这正是
 * AppError.io-failure.operation 字段存在的意义：让同一种底层 errno 在
 * ensureDir / prepare / commit 三个不同步骤下，对用户呈现出三种可定位的诊断。
 */
function toFailedOutcome(
  path: string,
  operation: IoOperation,
  failure: { readonly code: string; readonly message: string },
): WriteOutcome {
  return {
    tag: 'failed',
    error: {
      tag: 'io-failure',
      path,
      operation,
      code: failure.code,
      message: failure.message,
    },
  };
}

/**
 * 原子写入编排：ensureDir → prepare → commit，三步顺序固定、不可重排
 * （contracts/watchlist-file.md §6、research.md R-03）。
 *
 * 拆成三个独立端口方法而不是一个"writeAtomically"黑盒，是 FR-019 的可测性要求：
 * 测试只需要替换 commit 这一步让它失败，prepare 与 discard 仍跑在真实文件系统上，
 * 于是"目标文件逐字节未变"与"无临时残留"两条断言验的是真东西，而不是依赖
 * 对一个内部黑盒"相信它实现对了"。
 *
 * 任一步失败都立刻返回 io-failure，不做任何自动重试（research.md R-04）：
 * 重试会把一次确定性失败（权限不足、磁盘满、文件被占用）变成不确定的延迟，
 * spec 并未要求这种"悄悄多等几秒再试"的行为；明确报错交由用户自己判断，
 * 比自动重试三次更诚实，重试逻辑本身也是一类难以被 review 的隐藏状态。
 *
 * 本函数只负责落盘，不读盘、不判重、不排序——那些是上游（domain/add.ts、store/read.ts）
 * 已经做完的事，这里拿到的 watchlist 就是最终要写的内容。
 */
export async function saveWatchlist(
  fileIo: FileIo,
  layout: StorageLayout,
  watchlist: StoredWatchlist,
): Promise<WriteOutcome> {
  // 第 1 步：建存储目录（FR-008：用户无需任何前置步骤即可首次 add）。
  // 此时 prepare 还没被调用过，没有 PreparedWrite 可言，失败直接返回、无需 discard。
  const dirOutcome: StepOutcome = await fileIo.ensureDir(layout.dataDir);
  if (dirOutcome.tag === 'io-failure') {
    return toFailedOutcome(layout.dataDir, 'create-dir', dirOutcome);
  }

  // 第 2 步：把目标内容写进与目标同目录的临时文件（适配器内部保证同目录 + sync 后
  // 关闭，见 research.md R-03）。失败同样不需要 discard——prepare 没有成功，
  // 临时文件根本不存在。
  const text = serializeWatchlist(watchlist);
  const prepareOutcome: PrepareOutcome = await fileIo.prepare(layout.filePath, text);
  if (prepareOutcome.tag === 'io-failure') {
    // 临时文件是建在目标文件所在的那个目录下的，所以这一步失败时，用户真正需要
    // 去检查的是那个目录（空间、权限），诊断里给出目录路径比给出还不存在的
    // 临时文件路径更有指向性。
    return toFailedOutcome(layout.dataDir, 'write-temp', prepareOutcome);
  }

  // 第 3 步：rename 覆盖，这一步本身是原子的。从这里开始临时文件已经真实存在，
  // 一旦失败就必须清理，否则会在目标目录下留下一个用户看不懂来源的 .tmp 残留文件。
  const commitOutcome: StepOutcome = await fileIo.commit(prepareOutcome.prepared, layout.filePath);
  if (commitOutcome.tag === 'io-failure') {
    // discard 的签名是 (prepared) => Promise<void>——它不报告成败，适配器内部
    // 已经处理了自身失败（ENOENT 静默、其他失败写一行诊断到 stderr）。这里故意
    // 不读它的返回值，也绝不能让它的结果参与下面的错误构造：用户需要知道的是
    // "为什么写入失败"（commit 这一步的 errno），而不是"清理临时文件也失败了"——
    // 次要的清理失败一旦覆盖了主要错误，用户看到的诊断就会指向错误的原因。
    await fileIo.discard(prepareOutcome.prepared);
    return toFailedOutcome(layout.filePath, 'commit-rename', commitOutcome);
  }

  return { tag: 'ok' };
}
