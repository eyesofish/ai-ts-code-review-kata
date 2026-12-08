import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { nodeFileIo } from '../../src/adapters/node-ports.js';
import { handleAdd } from '../../src/cli/commands/add.js';
import { exitCodeOf } from '../../src/cli/exit-code.js';
import { renderDiagnostic, renderHuman } from '../../src/cli/render.js';
import { IsoTimestampSchema } from '../../src/domain/time.js';
import type { IsoTimestamp } from '../../src/domain/time.js';
import { DATA_DIR_NAME, STORAGE_ROOT_ENV, WATCHLIST_FILE_NAME } from '../../src/store/paths.js';
import type { ParsedCommand } from '../../src/cli/parse-args.js';
import type { Clock, EnvReader, FileIo, OutputSink, Ports } from '../../src/ports.js';

/**
 * T024：在真实 `fs.mkdtemp` 临时目录上直接调 `handleAdd`（不经过 `runCli`——`runCli` 是
 * T028 的产物，US1 按「故事独立性边界」不依赖它），覆盖 spec.md US1 验收场景 1–9，
 * 外加两条端口注入的 IO 失败用例（Edge Cases「存储文件无读权限」「存储目录无写权限」）。
 *
 * 断言粒度（FR-031 / clarify 第 5 问）：`tag`、退出码、`addedAt`、文件内容、键序等结构化
 * 数据一律断确切值；人类可读文案只用 `toContain` 断关键要素，不逐字比对、不用快照。
 *
 * 每个用例各用一个 `fs.mkdtemp` 出来的真实临时目录，`afterEach` 统一清理。除两条 IO
 * 失败用例外，`fileIo` 一律用真实 `nodeFileIo`——没必要在这类用例里伪造文件系统，
 * 真实落盘才能让"文件内容逐字节不变""目录被自动创建"这类断言验到真东西。
 */

const DEFAULT_NOW_ISO = '2026-12-05T10:00:00.000Z';

function makeClock(iso: string): Clock {
  const now = IsoTimestampSchema.parse(iso);
  return { now: (): IsoTimestamp => now };
}

/** GHWATCH_ROOT 未设置：任何变量名一律返回 undefined（与 tests/unit/paths.test.ts 同一约定） */
function makeUnsetEnv(): EnvReader {
  return { get: (): string | undefined => undefined };
}

/** 只认 STORAGE_ROOT_ENV 这一个变量名，返回给定值；查询其他名字时返回 undefined */
function makeEnvWithRoot(value: string): EnvReader {
  return {
    get: (name: string): string | undefined => (name === STORAGE_ROOT_ENV ? value : undefined),
  };
}

type RecordingSink = OutputSink & {
  readonly outLines: string[];
  readonly errLines: string[];
};

/** handleAdd 不应该写任何流——记录下来，方便在用例里顺手断言它确实没被写过 */
function makeRecordingSink(): RecordingSink {
  const outLines: string[] = [];
  const errLines: string[] = [];
  return {
    outLines,
    errLines,
    writeOut: (text: string): void => {
      outLines.push(text);
    },
    writeErr: (text: string): void => {
      errLines.push(text);
    },
  };
}

type MakePortsOptions = {
  readonly homeDir: string;
  readonly cwd?: string;
  readonly env?: EnvReader;
  readonly nowIso?: string;
  readonly fileIo?: FileIo;
};

type PortsWithSink = {
  readonly ports: Ports;
  readonly sink: RecordingSink;
};

function makePorts(options: MakePortsOptions): PortsWithSink {
  const sink = makeRecordingSink();
  const ports: Ports = {
    clock: makeClock(options.nowIso ?? DEFAULT_NOW_ISO),
    env: options.env ?? makeUnsetEnv(),
    sink,
    fileIo: options.fileIo ?? nodeFileIo,
    homeDir: options.homeDir,
    cwd: options.cwd ?? options.homeDir,
  };
  return { ports, sink };
}

function addCommand(input: string): Extract<ParsedCommand, { readonly tag: 'add' }> {
  return { tag: 'add', input, json: false };
}

function dataDirFor(homeDir: string): string {
  return path.join(homeDir, DATA_DIR_NAME);
}

function watchlistPathFor(homeDir: string): string {
  return path.join(dataDirFor(homeDir), WATCHLIST_FILE_NAME);
}

const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function readRawText(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8');
}

async function seedWatchlistFile(homeDir: string, content: string): Promise<void> {
  await fs.mkdir(dataDirFor(homeDir), { recursive: true });
  await fs.writeFile(watchlistPathFor(homeDir), content, 'utf8');
}

/**
 * 只用于测试断言，不是生产异常建模：这里把"stat 失败"一律当成"不存在"，前提是
 * 调用方只会拿它去查自己刚创建的临时目录下的路径——唯一现实的失败原因就是 ENOENT。
 * 换成要向用户展示诊断的生产代码时，必须像 src/adapters/node-ports.ts 那样经
 * narrowThrown 收窄、按 errno 分流，不能这样一刀切。
 */
async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** 一份格式合法、内容与本文件任何用例的候选仓库都不冲突的既有清单，用于"内容不变"类断言 */
function sampleWatchlistJson(): string {
  return `${JSON.stringify(
    {
      version: 1,
      repos: [
        {
          canonical: 'octocat/hello-world',
          display: 'octocat/Hello-World',
          addedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
    null,
    2,
  )}\n`;
}

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** JSON.parse 的结果显式接成 unknown 再窄化（research.md R-02 同一纪律），不是裸 any 流动 */
function parseJsonRecord(text: string): PlainRecord {
  const raw: unknown = JSON.parse(text);
  if (!isPlainRecord(raw)) {
    expect.fail('写入内容应能被解析为一个 JSON 对象');
    return {};
  }
  return raw;
}

function reposArrayOf(record: PlainRecord): readonly unknown[] {
  const repos = record['repos'];
  if (!isUnknownArray(repos)) {
    expect.fail('repos 字段应为数组');
    return [];
  }
  return repos;
}

function recordAt(values: readonly unknown[], index: number): PlainRecord {
  const item: unknown = values[index];
  if (!isPlainRecord(item)) {
    expect.fail(`下标 ${String(index)} 处的元素应是一个对象，实际是 ${JSON.stringify(item)}`);
    return {};
  }
  return item;
}

// ──────────────────────────────────────────────────────────────────────────
// 场景 1 —— 零配置首次添加（SC-001 / FR-008）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 1 —— 零配置首次添加（SC-001 / FR-008）', () => {
  it('空临时目录下 add vercel/next.js：自动创建存储、写入记录、以成功退出码结束', async () => {
    const homeDir = await createTempDir('ghwatch-add-s1-');
    const nowIso = '2026-12-05T10:00:00.000Z';
    const { ports, sink } = makePorts({ homeDir, nowIso });

    const result = await handleAdd(addCommand('vercel/next.js'), ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望 tag === 'ok'，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(0);

    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际 '${result.payload.tag}'`);
      return;
    }

    // 目录与文件都是本次调用自动创建的——调用前这个临时目录是全新、空的
    expect(await pathExists(dataDirFor(homeDir))).toBe(true);

    const filePath = watchlistPathFor(homeDir);
    const text = await readRawText(filePath);

    // 格式契约（contracts/watchlist-file.md §2）：两空格缩进、末尾带换行
    expect(text.endsWith('\n')).toBe(true);
    expect(text).toContain('  "version"');

    const record = parseJsonRecord(text);
    expect(record['version']).toBe(1);

    const repos = reposArrayOf(record);
    expect(repos.length).toBe(1);
    const firstRepo = recordAt(repos, 0);
    expect(firstRepo['canonical']).toBe('vercel/next.js');
    expect(firstRepo['addedAt']).toBe(nowIso);

    // 文案含展示名（要素断言，FR-031）
    expect(renderHuman(result.payload)).toContain('vercel/next.js');

    // handleAdd 本身不写流，顺手断言它没被写过
    expect(sink.outLines.length).toBe(0);
    expect(sink.errLines.length).toBe(0);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 2 —— 幂等重复（FR-009 / SC-007）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 2 —— 幂等重复（FR-009 / SC-007）', () => {
  it('重复添加同一仓库：报告已在追踪中、仍只有一条记录、addedAt 不被刷新', async () => {
    const homeDir = await createTempDir('ghwatch-add-s2-');
    const firstIso = '2026-12-05T10:00:00.000Z';
    const secondIso = '2026-12-31T23:59:59.000Z'; // 故意与首次不同，才测得出"没有被刷新"

    const { ports: firstPorts } = makePorts({ homeDir, nowIso: firstIso });
    const firstResult = await handleAdd(addCommand('vercel/next.js'), firstPorts);
    if (firstResult.tag !== 'ok') {
      expect.fail(`首次添加应成功，实际 'failed'：${JSON.stringify(firstResult.error)}`);
      return;
    }
    if (firstResult.payload.tag !== 'added') {
      expect.fail(`首次添加应是 'added'，实际 '${firstResult.payload.tag}'`);
      return;
    }
    expect(exitCodeOf(firstResult)).toBe(0);

    // 第二次用一个不同的时钟值——这是本用例测得出"addedAt 未被刷新"的前提
    const { ports: secondPorts } = makePorts({ homeDir, nowIso: secondIso });
    const secondResult = await handleAdd(addCommand('vercel/next.js'), secondPorts);

    if (secondResult.tag !== 'ok') {
      expect.fail(`第二次添加应成功，实际 'failed'：${JSON.stringify(secondResult.error)}`);
      return;
    }
    expect(exitCodeOf(secondResult)).toBe(0);

    if (secondResult.payload.tag !== 'already-tracked') {
      expect.fail(`期望 payload.tag === 'already-tracked'，实际 '${secondResult.payload.tag}'`);
      return;
    }
    // 回放的是首次添加时间，绝不是第二个时钟的值
    expect(secondResult.payload.repo.addedAt).toBe(firstIso);
    expect(secondResult.payload.repo.addedAt).not.toBe(secondIso);

    const text = await readRawText(watchlistPathFor(homeDir));
    const record = parseJsonRecord(text);
    const repos = reposArrayOf(record);
    expect(repos.length).toBe(1);
    expect(recordAt(repos, 0)['addedAt']).toBe(firstIso);

    // 文案含"已在追踪"语义与原有添加时间（要素断言）
    const humanText = renderHuman(secondResult.payload);
    expect(humanText).toContain('已在追踪');
    expect(humanText).toContain(firstIso);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 3 —— 仅大小写不同（FR-004）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 3 —— 仅大小写不同（FR-004）', () => {
  it('先添加 vercel/next.js 再添加 Vercel/Next.js：判定为同一仓库，display 保留首次大小写', async () => {
    const homeDir = await createTempDir('ghwatch-add-s3-');

    const { ports: firstPorts } = makePorts({ homeDir, nowIso: '2026-12-05T10:00:00.000Z' });
    const firstResult = await handleAdd(addCommand('vercel/next.js'), firstPorts);
    if (firstResult.tag !== 'ok') {
      expect.fail(`首次添加应成功，实际 'failed'：${JSON.stringify(firstResult.error)}`);
      return;
    }
    if (firstResult.payload.tag !== 'added') {
      expect.fail(`首次添加应是 'added'，实际 '${firstResult.payload.tag}'`);
      return;
    }

    const { ports: secondPorts } = makePorts({ homeDir, nowIso: '2026-12-31T23:59:59.000Z' });
    const secondResult = await handleAdd(addCommand('Vercel/Next.js'), secondPorts);

    if (secondResult.tag !== 'ok') {
      expect.fail(`第二次添加应成功，实际 'failed'：${JSON.stringify(secondResult.error)}`);
      return;
    }
    expect(exitCodeOf(secondResult)).toBe(0);

    if (secondResult.payload.tag !== 'already-tracked') {
      expect.fail(`期望 payload.tag === 'already-tracked'，实际 '${secondResult.payload.tag}'`);
      return;
    }
    // display 仍是首次输入的大小写，没有被第二次输入的大小写覆盖
    expect(secondResult.payload.repo.display).toBe('vercel/next.js');

    const text = await readRawText(watchlistPathFor(homeDir));
    const record = parseJsonRecord(text);
    const repos = reposArrayOf(record);
    expect(repos.length).toBe(1);
    expect(recordAt(repos, 0)['display']).toBe('vercel/next.js');
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 4 —— 缺斜杠拒绝（FR-001 / FR-007）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 4 —— 缺斜杠拒绝（FR-001 / FR-007）', () => {
  it('add vercel（无斜杠）：输入非法，退出码 2，清单文件内容逐字节不变', async () => {
    const homeDir = await createTempDir('ghwatch-add-s4-');
    await seedWatchlistFile(homeDir, sampleWatchlistJson());
    const beforeText = await readRawText(watchlistPathFor(homeDir));

    const { ports } = makePorts({ homeDir });
    const result = await handleAdd(addCommand('vercel'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(2);

    if (result.error.tag !== 'invalid-input') {
      expect.fail(`期望 error.tag === 'invalid-input'，实际 '${result.error.tag}'`);
      return;
    }

    const diagnostic = renderDiagnostic(result.error);
    expect(diagnostic).toContain('期望');
    expect(diagnostic).toContain('owner/repo');
    expect(diagnostic).toContain('实际收到');
    expect(diagnostic).toContain('vercel');

    const afterText = await readRawText(watchlistPathFor(homeDir));
    expect(afterText).toBe(beforeText);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 5 —— URL 形式（FR-003）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 5 —— URL 形式（FR-003）', () => {
  it('https://github.com/vercel/next.js：提取 canonical 后正常添加', async () => {
    const homeDir = await createTempDir('ghwatch-add-s5a-');
    const { ports } = makePorts({ homeDir });

    const result = await handleAdd(addCommand('https://github.com/vercel/next.js'), ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望添加成功，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际 '${result.payload.tag}'`);
      return;
    }
    expect(result.payload.repo.canonical).toBe('vercel/next.js');
  });

  it('带尾部斜杠：https://github.com/vercel/next.js/ 同样提取成功', async () => {
    const homeDir = await createTempDir('ghwatch-add-s5b-');
    const { ports } = makePorts({ homeDir });

    const result = await handleAdd(addCommand('https://github.com/vercel/next.js/'), ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望添加成功，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际 '${result.payload.tag}'`);
      return;
    }
    expect(result.payload.repo.canonical).toBe('vercel/next.js');
  });

  it('带 .git 后缀：https://github.com/vercel/next.js.git 同样提取成功', async () => {
    const homeDir = await createTempDir('ghwatch-add-s5c-');
    const { ports } = makePorts({ homeDir });

    const result = await handleAdd(addCommand('https://github.com/vercel/next.js.git'), ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望添加成功，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际 '${result.payload.tag}'`);
      return;
    }
    expect(result.payload.repo.canonical).toBe('vercel/next.js');
  });

  it('非 github.com 主机：https://gitlab.com/a/b 被拒绝（退出码 2）', async () => {
    const homeDir = await createTempDir('ghwatch-add-s5d-');
    const { ports } = makePorts({ homeDir });

    const result = await handleAdd(addCommand('https://gitlab.com/a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(2);
    expect(result.error.tag).toBe('invalid-input');
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 6 —— 文件损坏不覆盖（FR-015 / SC-003）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 6 —— 文件损坏不覆盖（FR-015 / SC-003）', () => {
  it('非法 JSON：watchlist-corrupt，退出码 3，文件内容逐字节不变，诊断不带调用栈', async () => {
    const homeDir = await createTempDir('ghwatch-add-s6-');
    await seedWatchlistFile(homeDir, '{ not json');
    const filePath = watchlistPathFor(homeDir);
    const beforeText = await readRawText(filePath);

    const { ports } = makePorts({ homeDir });
    const result = await handleAdd(addCommand('a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(3);

    if (result.error.tag !== 'watchlist-corrupt') {
      expect.fail(`期望 error.tag === 'watchlist-corrupt'，实际 '${result.error.tag}'`);
      return;
    }
    expect(result.error.path).toBe(filePath);

    const diagnostic = renderDiagnostic(result.error);
    expect(diagnostic).toContain(filePath);
    expect(diagnostic).toContain('损坏');
    // 不输出调用栈（FR-018）：实测发现 V8 的 SyntaxError 文本本身就含有"Error:"
    // 子串（"SyntaxError:"），所以不能拿"不含 Error:"当信号——那是假阳性。
    // 调用栈的真实特征是"多行、且有以 4 个空格 + at 开头的帧"；这里诊断信息必须
    // 整段只有一行（加上 joinLines 统一补的结尾换行），结构上就排除了多行栈的可能，
    // 比猜测措辞更不脆。再加一条 .ts: 位置信息的兜底检查。
    expect(diagnostic.trimEnd().split('\n').length).toBe(1);
    expect(diagnostic).not.toContain('.ts:');

    const afterText = await readRawText(filePath);
    expect(afterText).toBe(beforeText);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 7 —— 未知字段保留（FR-016）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 7 —— 未知字段保留（FR-016）', () => {
  // review 重点：这条的失败方式是静默的——如果 store/mapping.ts 某处改成对已有记录
  // 做展开式重建（如 { ...r, 某字段: x }）而不是引用级复用，unknownFields 会在编译期
  // 毫无提示地消失，只有像这样真的读回磁盘内容才能抓住这类回归。
  it('版本受支持但含未知字段：添加成功后未知字段原样保留、新记录正常追加、键序符合契约', async () => {
    const homeDir = await createTempDir('ghwatch-add-s7-');

    // 顶层与记录内的字段顺序都故意打乱（lastSyncedAt 排在 repos 前面、stars 排在
    // 已知字段前面），这样"已知键在前、未知键在后"这条断言才是在验真实的重排逻辑，
    // 不是凑巧原始顺序已经符合预期。
    const seedText = `${JSON.stringify(
      {
        lastSyncedAt: '2027-01-01T00:00:00.000Z',
        repos: [
          {
            stars: 128000,
            display: 'Vercel/Next.js',
            canonical: 'vercel/next.js',
            addedAt: '2026-12-05T10:00:00.000Z',
          },
        ],
        version: 1,
      },
      null,
      2,
    )}\n`;
    await seedWatchlistFile(homeDir, seedText);

    const { ports } = makePorts({ homeDir, nowIso: '2026-12-06T00:00:00.000Z' });
    const result = await handleAdd(addCommand('microsoft/TypeScript'), ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望添加成功，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际 '${result.payload.tag}'`);
      return;
    }

    const afterText = await readRawText(watchlistPathFor(homeDir));
    const afterRecord = parseJsonRecord(afterText);

    // 顶层未知字段仍在、值不变
    expect(afterRecord['lastSyncedAt']).toBe('2027-01-01T00:00:00.000Z');
    // 键序：已知键固定顺序（version → repos）在前，未知键在后
    expect(Object.keys(afterRecord)).toEqual(['version', 'repos', 'lastSyncedAt']);

    const repos = reposArrayOf(afterRecord);
    expect(repos.length).toBe(2);

    const existingRepo = recordAt(repos, 0);
    expect(existingRepo['canonical']).toBe('vercel/next.js');
    // 记录内未知字段仍在、值不变
    expect(existingRepo['stars']).toBe(128000);
    expect(Object.keys(existingRepo)).toEqual(['canonical', 'display', 'addedAt', 'stars']);

    const newRepo = recordAt(repos, 1);
    expect(newRepo['canonical']).toBe('microsoft/typescript');
    // 新记录没有任何未知字段，只有三个已知键
    expect(Object.keys(newRepo)).toEqual(['canonical', 'display', 'addedAt']);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 8 —— 环境变量空值拒绝且不污染 homeDir（FR-029）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 8 —— 环境变量空值拒绝且不污染 homeDir（FR-029）', () => {
  it('GHWATCH_ROOT 为空字符串：输入非法，homeDir 下什么都没被创建', async () => {
    const homeDir = await createTempDir('ghwatch-add-s8a-');
    const { ports } = makePorts({ homeDir, env: makeEnvWithRoot('') });

    const result = await handleAdd(addCommand('a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(2);
    expect(result.error.tag).toBe('invalid-input');

    // 绝不静默回退：传入的 homeDir 下不应出现任何新文件或目录
    expect(await pathExists(dataDirFor(homeDir))).toBe(false);
    expect((await fs.readdir(homeDir)).length).toBe(0);
  });

  it('GHWATCH_ROOT 为纯空白：输入非法，homeDir 下什么都没被创建', async () => {
    const homeDir = await createTempDir('ghwatch-add-s8b-');
    const { ports } = makePorts({ homeDir, env: makeEnvWithRoot('   ') });

    const result = await handleAdd(addCommand('a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(2);
    expect(result.error.tag).toBe('invalid-input');

    expect(await pathExists(dataDirFor(homeDir))).toBe(false);
    expect((await fs.readdir(homeDir)).length).toBe(0);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 9 —— 版本不受支持（FR-030）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 9 —— 版本不受支持（FR-030）', () => {
  it('version: 2（本版本不认识）：退出码 5，与损坏（3）、IO 失败（4）互相区分，文件不变', async () => {
    const homeDir = await createTempDir('ghwatch-add-s9-');
    await seedWatchlistFile(homeDir, '{"version":2,"repos":[]}\n');
    const filePath = watchlistPathFor(homeDir);
    const beforeText = await readRawText(filePath);

    const { ports } = makePorts({ homeDir });
    const result = await handleAdd(addCommand('a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    if (result.error.tag !== 'watchlist-version-unsupported') {
      expect.fail(`期望 error.tag === 'watchlist-version-unsupported'，实际 '${result.error.tag}'`);
      return;
    }

    const exitCode = exitCodeOf(result);
    expect(exitCode).toBe(5);
    expect(exitCode).not.toBe(3);
    expect(exitCode).not.toBe(4);

    expect(result.error.found).toBe(2);
    expect(result.error.path).toBe(filePath);

    const diagnostic = renderDiagnostic(result.error);
    expect(diagnostic).toContain(filePath);
    expect(diagnostic).toContain('版本 2');
    expect(diagnostic).toContain('支持 1');
    expect(diagnostic).toContain('请升级');
    expect(diagnostic).not.toContain('损坏');

    const afterText = await readRawText(filePath);
    expect(afterText).toBe(beforeText);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 外加两条 IO 失败用例（tasks.md T024 点名，端口注入，不用 fs.chmod）
// ──────────────────────────────────────────────────────────────────────────

describe('IO 失败用例（端口注入；Windows 上 fs.chmod 造不出读失败的 EACCES）', () => {
  it('IO-A：readText → io-failure（存储文件无读权限），已有清单文件内容逐字节不变', async () => {
    const homeDir = await createTempDir('ghwatch-add-ioa-');
    await seedWatchlistFile(homeDir, sampleWatchlistJson());
    const beforeText = await readRawText(watchlistPathFor(homeDir));

    const failingFileIo: FileIo = {
      ...nodeFileIo,
      readText: () =>
        Promise.resolve({ tag: 'io-failure', code: 'EACCES', message: '模拟：存储文件无读权限' }),
    };
    const { ports } = makePorts({ homeDir, fileIo: failingFileIo });

    const result = await handleAdd(addCommand('a/b'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    const exitCode = exitCodeOf(result);
    expect(exitCode).toBe(4);
    expect(exitCode).not.toBe(3);

    if (result.error.tag !== 'io-failure') {
      expect.fail(`期望 error.tag === 'io-failure'，实际 '${result.error.tag}'`);
      return;
    }
    expect(result.error.operation).toBe('read');

    const afterText = await readRawText(watchlistPathFor(homeDir));
    expect(afterText).toBe(beforeText);
  });

  it('IO-B：ensureDir → io-failure（存储目录无写权限），已有清单文件内容逐字节不变', async () => {
    const homeDir = await createTempDir('ghwatch-add-iob-');
    await seedWatchlistFile(homeDir, sampleWatchlistJson());
    const beforeText = await readRawText(watchlistPathFor(homeDir));

    const failingFileIo: FileIo = {
      ...nodeFileIo,
      ensureDir: () =>
        Promise.resolve({ tag: 'io-failure', code: 'EACCES', message: '模拟：存储目录无写权限' }),
    };
    const { ports } = makePorts({ homeDir, fileIo: failingFileIo });

    // 必须添加一个清单里还没有的新仓库，才会走到 insert 分支去调用 ensureDir——
    // 添加一个已存在的仓库会在 already-tracked 分支直接返回，根本不会触发写入编排。
    const result = await handleAdd(addCommand('new/repo'), ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(4);

    if (result.error.tag !== 'io-failure') {
      expect.fail(`期望 error.tag === 'io-failure'，实际 '${result.error.tag}'`);
      return;
    }
    expect(result.error.operation).toBe('create-dir');

    const afterText = await readRawText(watchlistPathFor(homeDir));
    expect(afterText).toBe(beforeText);
  });
});
