import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { narrowThrown } from '../domain/errors.js';
import type { NarrowedThrown } from '../domain/errors.js';
import { IsoTimestampSchema } from '../domain/time.js';
import type { IsoTimestamp } from '../domain/time.js';
import type {
  Clock,
  EnvReader,
  FileIo,
  OutputSink,
  PrepareOutcome,
  PreparedWrite,
  ReadTextOutcome,
  StepOutcome,
} from '../ports.js';

/**
 * 四个端口的真实实现。本文件是全仓库唯一允许发生 errno 收窄的地方——
 * 所有 fs 调用的 catch 块都经 narrowThrown 收口，不写 instanceof 收窄链、不直取 e.message。
 *
 * FileIo.prepare / commit 实现的是"同目录临时文件 + sync + rename"三步原子写入
 * （research.md R-03 / R-04）：
 *   - 临时文件必须与目标文件同一目录，否则跨设备 rename 会退化成"复制 + 删除"，
 *     原子性当场失效；
 *   - filehandle.sync() 必须发生在 close() / rename() 之前，保证提交的是已经落盘的
 *     内容，不是还停留在页缓存里的半截数据；
 *   - commit 直接 rename 覆盖，不做"先删目标再改名"，也不做失败重试——Windows 上
 *     覆盖已存在文件由 MoveFileEx + MOVEFILE_REPLACE_EXISTING 支持，重试只会把一次
 *     确定性失败变成不确定延迟。
 * 这里特意不对目录调用 fsync：Windows 不支持对目录做 fsync，而 FR-019 要的是
 * "不出现半截状态"（原子性），不是"断电后 rename 本身必然可见"（持久性）——
 * 后者本轮没有要求，不实现。
 *
 * homeDir 与 cwd 不在本文件出现：它们是 Ports 上的显式字段，由 src/cli.ts 装配时
 * 通过 os.homedir() / process.cwd() 传入，不是适配器的职责（research.md R-14）。
 */

/**
 * new Date().toISOString() 的输出必然是 Z 结尾的 ISO 8601 字符串，必然满足
 * IsoTimestampSchema 的形状约束——这里用 parse 而非 safeParse 是正当的：
 * 这条路径上的"解析失败"属于不可能发生的内部错误（toISOString 的输出格式是
 * 语言规范保证的固定形状），不是需要向用户展示、需要降级处理的业务分支，
 * 没必要为它专门建一条联合类型分支。
 */
export const nodeClock: Clock = {
  now: (): IsoTimestamp => IsoTimestampSchema.parse(new Date().toISOString()),
};

/**
 * 原样透出 string | undefined，不在这里做 trim 或空值判断——那是
 * store/paths.ts 的 StorageRootSchema 的职责。两处都判会出现规则漂移：
 * "未设置"与"设了空字符串/纯空白"必须是两种不同状态，合并判断会丢掉这个区别
 * （research.md R-14）。
 */
export const nodeEnvReader: EnvReader = {
  get: (name: string): string | undefined => process.env[name],
};

/**
 * stream.write() 本身有返回值（boolean，表示内容是否已写入内核缓冲区），
 * 但端口签名要求 void——用花括号函数体丢弃返回值，而不是用表达式体，
 * 避免让 TS/ESLint 去纠结"声明 void 的函数实际上返回了一个值"这件事。
 */
export const nodeOutputSink: OutputSink = {
  writeOut: (text: string): void => {
    process.stdout.write(text);
  },
  writeErr: (text: string): void => {
    process.stderr.write(text);
  },
};

/**
 * narrowThrown 的两个分支在本文件的多数失败路径里都只是"取 code 与 message
 * 填进 io-failure"：errno 分支天然就有这两个字段；opaque 分支没有系统错误码，
 * 用一个占位字符串顶上而不是留空，确保 io-failure.code 永远有值可看、绝不丢信息。
 */
function toIoFailureFields(narrowed: NarrowedThrown): { code: string; message: string } {
  if (narrowed.tag === 'errno') {
    return { code: narrowed.code, message: narrowed.message };
  }
  return { code: 'ERR_OPAQUE_THROWN', message: narrowed.text };
}

/**
 * 「这个路径上取不到一份可读的清单」在首次运行时有好几种等价表现：文件还不存在
 * （ENOENT）、父路径里某一段还不是目录（ENOTDIR）、以及当前用户对它没有读权限
 * （EACCES）—— 三者对调用方的意义相同，都是"现在读不到内容"，所以统一收敛成
 * absent 一个分支，由上层按空清单处理（FR-013）。其余 errno 与收不出 errno 形状的
 * opaque 一律落到 io-failure。
 */
const ABSENT_READ_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EACCES']);

async function readText(filePath: string): Promise<ReadTextOutcome> {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return { tag: 'content', text };
  } catch (e) {
    const narrowed = narrowThrown(e);
    if (narrowed.tag === 'errno' && ABSENT_READ_CODES.has(narrowed.code)) {
      return { tag: 'absent' };
    }
    const fields = toIoFailureFields(narrowed);
    return { tag: 'io-failure', code: fields.code, message: fields.message };
  }
}

/**
 * { recursive: true } 下目录已存在不算失败——这是 Node 的原生语义，不需要像
 * readText 那样再对某个 errno 码做特殊分流，唯一区分只有"成功"与"IO 失败"两种。
 */
async function ensureDir(dir: string): Promise<StepOutcome> {
  try {
    await fs.mkdir(dir, { recursive: true });
    return { tag: 'ok' };
  } catch (e) {
    const fields = toIoFailureFields(narrowThrown(e));
    return { tag: 'io-failure', code: fields.code, message: fields.message };
  }
}

/** 同进程内自增，配合 pid 保证临时文件名绝不与同进程内另一次 prepare() 调用撞名。 */
let tempFileCounter = 0;

/**
 * 临时文件必须与目标文件同一目录（research.md R-03）：否则跨设备场景下 commit
 * 阶段的 rename 会退化成"复制 + 删除"，原子性当场失效。
 */
function tempPathFor(targetPath: string): string {
  tempFileCounter += 1;
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  return path.join(dir, `${base}.${String(process.pid)}.${String(tempFileCounter)}.tmp`);
}

/**
 * sync() 必须在 close() 之前完成，close() 必须在本函数返回"ok"之前完成——这样
 * commit 阶段拿到的 tempPath 指向的必然是已经落盘的完整内容，不是还停留在页缓存
 * 里的半截数据。内层 try/finally 保证句柄无论写入是否成功都会被关闭恰好一次；
 * 外层 catch 同时兜住"打开 / 写入 / sync 失败"与"close 本身失败"两种情况，
 * 使这个函数永远以 PrepareOutcome 的某个分支返回，不让任何异常穿出端口边界。
 */
async function prepare(targetPath: string, text: string): Promise<PrepareOutcome> {
  const tempPath = tempPathFor(targetPath);
  try {
    const handle: FileHandle = await fs.open(tempPath, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    return { tag: 'ok', prepared: { tempPath } };
  } catch (e) {
    const fields = toIoFailureFields(narrowThrown(e));
    return { tag: 'io-failure', code: fields.code, message: fields.message };
  }
}

/**
 * 直接 rename 覆盖，不做"先删目标再改名"（research.md R-04）：Node 在 Windows 上
 * 用 MoveFileEx + MOVEFILE_REPLACE_EXISTING 实现 rename，覆盖已存在文件是受支持的，
 * 与 POSIX 行为一致。失败（例如目标文件被编辑器或杀毒软件短暂占用导致
 * EPERM / EBUSY）是一次确定性的 IO 失败，这里不做自动重试——重试只会把确定性
 * 失败变成不确定延迟，且 spec 未要求，明确报错交给用户自己判断比悄悄重试更诚实。
 */
async function commit(prepared: PreparedWrite, targetPath: string): Promise<StepOutcome> {
  try {
    await fs.rename(prepared.tempPath, targetPath);
    return { tag: 'ok' };
  } catch (e) {
    const fields = toIoFailureFields(narrowThrown(e));
    return { tag: 'io-failure', code: fields.code, message: fields.message };
  }
}

/**
 * 清理失败故意不向上传播（端口签名是 Promise<void>，调用方本来也拿不到失败信息）：
 * 触发 discard 的通常是 prepare / commit 阶段已经失败一次，用户真正要看到的是那个
 * 原始错误；这里若再抛一次或覆盖式地报告，"为什么写入先失败了"就会被
 * "清理也失败了"盖掉。所以收窄、分流、落一行诊断到 stderr，然后老实返回——
 * 这不是空 catch，是显式决定不让清理失败掩盖主错误。
 */
async function discard(prepared: PreparedWrite): Promise<void> {
  try {
    await fs.unlink(prepared.tempPath);
  } catch (e) {
    const narrowed = narrowThrown(e);
    if (narrowed.tag === 'errno' && narrowed.code === 'ENOENT') {
      // 临时文件已经不在了：清理目标本来就已经达成，没有信息要报告。
      return;
    }
    const fields = toIoFailureFields(narrowed);
    process.stderr.write(`清理临时文件失败：${prepared.tempPath}（${fields.code}: ${fields.message}）\n`);
  }
}

export const nodeFileIo: FileIo = {
  readText,
  ensureDir,
  prepare,
  commit,
  discard,
};
