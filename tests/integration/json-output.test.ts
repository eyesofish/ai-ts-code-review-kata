import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { runCli } from '../../src/cli/run.js';
import { exitCodeOf } from '../../src/cli/exit-code.js';
import { nodeFileIo } from '../../src/adapters/node-ports.js';
import { IsoTimestampSchema } from '../../src/domain/time.js';
import type { IsoTimestamp } from '../../src/domain/time.js';
import { DATA_DIR_NAME, WATCHLIST_FILE_NAME } from '../../src/store/paths.js';
import type { Clock, EnvReader, OutputSink, Ports } from '../../src/ports.js';
import type { CliResult } from '../../src/cli/run.js';

/**
 * T032：US3（以机器可读格式输出结果）验收场景 1–5。
 *
 * 与 US1/US2 的集成测试不同，本文件必须经 `runCli(argv, ports)` 跑，不直接调
 * `handleAdd` / `handleList`——`--json` 与人类可读之间的渲染选择发生在 `runCli`
 * 内部（T031），绕过它就测不到本任务要验的东西。argv 是已去掉 `node` 与脚本路径
 * 的数组，例如 `['list', '--json']`。
 *
 * 断言粒度（FR-031 / clarify 第 5 问）：JSON 是机器契约，顶层键集合、`result` 取值、
 * 字段值、退出码一律断确切值；只有 stderr 的中文诊断用要素断言（`toContain`），
 * 不逐字比对、不用快照。
 */

const DEFAULT_NOW_ISO = '2026-12-05T10:00:00.000Z';

function makeClock(iso: string): Clock {
  const now = IsoTimestampSchema.parse(iso);
  return { now: (): IsoTimestamp => now };
}

/** GHWATCH_ROOT 视为"从未设置"：绝不读写真实 process.env，与既有集成测试同一约定 */
function makeUnsetEnv(): EnvReader {
  return { get: (): string | undefined => undefined };
}

/**
 * 内存 OutputSink：把 writeOut / writeErr 分别收进两个数组，stdoutText() / stderrText()
 * 把数组 join('') 成完整字符串——本文件几乎所有断言都要看这两条流，是整份测试的核心装配件。
 */
type MemorySink = OutputSink & {
  readonly stdoutText: () => string;
  readonly stderrText: () => string;
};

function makeMemorySink(): MemorySink {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  return {
    writeOut: (text: string): void => {
      outChunks.push(text);
    },
    writeErr: (text: string): void => {
      errChunks.push(text);
    },
    stdoutText: (): string => outChunks.join(''),
    stderrText: (): string => errChunks.join(''),
  };
}

type MakePortsOptions = {
  readonly homeDir: string;
  readonly nowIso?: string;
};

type PortsWithSink = {
  readonly ports: Ports;
  readonly sink: MemorySink;
};

function makePorts(options: MakePortsOptions): PortsWithSink {
  const sink = makeMemorySink();
  const ports: Ports = {
    clock: makeClock(options.nowIso ?? DEFAULT_NOW_ISO),
    env: makeUnsetEnv(),
    sink,
    fileIo: nodeFileIo,
    homeDir: options.homeDir,
    cwd: options.homeDir,
  };
  return { ports, sink };
}

type CapturedRun = {
  readonly result: CliResult;
  readonly stdout: string;
  readonly stderr: string;
};

/** 跑一次 runCli，把结果与两条流的最终文本一起带出——本文件几乎每个用例都要这三样东西。 */
async function runCliCapture(argv: readonly string[], options: MakePortsOptions): Promise<CapturedRun> {
  const { ports, sink } = makePorts(options);
  const result = await runCli(argv, ports);
  return { result, stdout: sink.stdoutText(), stderr: sink.stderrText() };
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

function dataDirFor(homeDir: string): string {
  return path.join(homeDir, DATA_DIR_NAME);
}

function watchlistPathFor(homeDir: string): string {
  return path.join(dataDirFor(homeDir), WATCHLIST_FILE_NAME);
}

async function seedWatchlistFile(homeDir: string, content: string): Promise<void> {
  await fs.mkdir(dataDirFor(homeDir), { recursive: true });
  await fs.writeFile(watchlistPathFor(homeDir), content, 'utf8');
}

// JSON.parse 的结果显式接成 unknown 再窄化（research.md R-02），不是裸 any 流动。
// 下面几个 helper 的写法沿用 tests/integration/add.test.ts 的同一套 PlainRecord idiom
// ——这里只验契约形状、不需要另起一套写法。
type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function parseJsonRecord(text: string): PlainRecord {
  const raw: unknown = JSON.parse(text);
  if (!isPlainRecord(raw)) {
    expect.fail('输出应能被解析为一个 JSON 对象');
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

function recordFieldOf(record: PlainRecord, key: string): PlainRecord {
  const value = record[key];
  if (!isPlainRecord(value)) {
    expect.fail(`字段 "${key}" 应为一个对象，实际是 ${JSON.stringify(value)}`);
    return {};
  }
  return value;
}

function stringFieldOf(record: PlainRecord, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') {
    expect.fail(`字段 "${key}" 应为 string，实际是 ${JSON.stringify(value)}`);
    return '';
  }
  return value;
}

function sortedKeysOf(record: PlainRecord): readonly string[] {
  return Object.keys(record).sort();
}

/**
 * 贯穿全部用例（FR-025）：机器可读输出不混入任何人类可读提示文字，用中文字符探测。
 * 按码位比较（CJK 统一表意文字区块 0x4E00–0x9FFF）而不是在源码里写一个含中文字符的
 * 正则——同样的判断逻辑，但不必在测试文件里混入一段容易被误读成"数据"而非"代码"的
 * 中文字符区间写法。
 */
function containsChinese(text: string): boolean {
  for (const ch of text) {
    const codePoint = ch.codePointAt(0);
    if (codePoint !== undefined && codePoint >= 0x4e00 && codePoint <= 0x9fff) {
      return true;
    }
  }
  return false;
}

// ──────────────────────────────────────────────────────────────────────────
// 场景 1 —— 空清单 list --json（FR-024 / SC-005）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 1 —— 空清单 list --json（FR-024 / SC-005）', () => {
  it('空临时目录：顶层键集合为 ["repos"]，repos 为空数组，退出码 0，stderr 恰为 0 字节', async () => {
    const homeDir = await createTempDir('ghwatch-json-s1-');
    const { result, stdout, stderr } = await runCliCapture(['list', '--json'], { homeDir });

    if (result.tag !== 'ok') {
      expect.fail(`期望 result.tag === 'ok'，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(0);

    const record = parseJsonRecord(stdout);
    expect(sortedKeysOf(record)).toEqual(['repos']);
    expect(reposArrayOf(record).length).toBe(0);

    expect(stderr.length).toBe(0);
    // FR-025：机器可读输出不混入任何人类可读提示文字
    expect(containsChinese(stdout)).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 2 —— 非空清单 list --json（FR-024 / FR-025 / SC-005）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 2 —— 非空清单 list --json（FR-024 / FR-025 / SC-005）', () => {
  it('每条记录三字段齐全（无多余键）、按规范标识升序、stderr 恰为 0 字节', async () => {
    const homeDir = await createTempDir('ghwatch-json-s2-');
    // 插入顺序刻意打乱（vercel 在前、microsoft 在后）：字典序升序应为
    // microsoft/typescript < vercel/next.js，与写入顺序相反——用来钉住
    // "输出顺序与添加先后无关"（FR-023）。
    const fixture = {
      version: 1,
      repos: [
        { canonical: 'vercel/next.js', display: 'Vercel/Next.js', addedAt: '2026-12-05T10:00:00.000Z' },
        {
          canonical: 'microsoft/typescript',
          display: 'microsoft/TypeScript',
          addedAt: '2026-12-04T08:30:00.000Z',
        },
      ],
    };
    await seedWatchlistFile(homeDir, `${JSON.stringify(fixture, null, 2)}\n`);

    const { result, stdout, stderr } = await runCliCapture(['list', '--json'], { homeDir });

    if (result.tag !== 'ok') {
      expect.fail(`期望 result.tag === 'ok'，实际 'failed'：${JSON.stringify(result.error)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(0);

    const record = parseJsonRecord(stdout);
    expect(sortedKeysOf(record)).toEqual(['repos']);

    const repos = reposArrayOf(record);
    expect(repos.length).toBe(2);

    const firstRepo = recordAt(repos, 0);
    const secondRepo = recordAt(repos, 1);

    // 每条记录的键恰好是 canonical / display / addedAt 三个，没有多余键
    expect(Object.keys(firstRepo).sort()).toEqual(['addedAt', 'canonical', 'display']);
    expect(Object.keys(secondRepo).sort()).toEqual(['addedAt', 'canonical', 'display']);

    expect(stringFieldOf(firstRepo, 'canonical')).toBe('microsoft/typescript');
    expect(stringFieldOf(firstRepo, 'display')).toBe('microsoft/TypeScript');
    expect(stringFieldOf(firstRepo, 'addedAt')).toBe('2026-12-04T08:30:00.000Z');

    expect(stringFieldOf(secondRepo, 'canonical')).toBe('vercel/next.js');
    expect(stringFieldOf(secondRepo, 'display')).toBe('Vercel/Next.js');
    expect(stringFieldOf(secondRepo, 'addedAt')).toBe('2026-12-05T10:00:00.000Z');

    expect(stderr.length).toBe(0);
    expect(containsChinese(stdout)).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// FR-024 / SC-005 核心断言：空清单与非空清单的顶层键集合必须完全相同，
// 消费方不需要为"空"写特例分支。
// ──────────────────────────────────────────────────────────────────────────

describe('空清单与非空清单的顶层键集合完全相同（FR-024 / SC-005）', () => {
  it('两次 list --json 的 Object.keys(...).sort() 结果逐项相等', async () => {
    const emptyHomeDir = await createTempDir('ghwatch-json-keys-empty-');
    const nonEmptyHomeDir = await createTempDir('ghwatch-json-keys-nonempty-');
    await seedWatchlistFile(
      nonEmptyHomeDir,
      `${JSON.stringify(
        { version: 1, repos: [{ canonical: 'a/b', display: 'a/b', addedAt: DEFAULT_NOW_ISO }] },
        null,
        2,
      )}\n`,
    );

    const { result: emptyResult, stdout: emptyStdout } = await runCliCapture(['list', '--json'], {
      homeDir: emptyHomeDir,
    });
    const { result: nonEmptyResult, stdout: nonEmptyStdout } = await runCliCapture(['list', '--json'], {
      homeDir: nonEmptyHomeDir,
    });

    if (emptyResult.tag !== 'ok') {
      expect.fail(`期望空清单 list --json 成功，实际 'failed'：${JSON.stringify(emptyResult.error)}`);
      return;
    }
    if (nonEmptyResult.tag !== 'ok') {
      expect.fail(`期望非空清单 list --json 成功，实际 'failed'：${JSON.stringify(nonEmptyResult.error)}`);
      return;
    }

    const emptyKeys = sortedKeysOf(parseJsonRecord(emptyStdout));
    const nonEmptyKeys = sortedKeysOf(parseJsonRecord(nonEmptyStdout));

    // 核心断言：两者顶层键集合完全相同，不只是各自都恰好等于字面量 ['repos']
    expect(emptyKeys).toEqual(nonEmptyKeys);
    expect(emptyKeys).toEqual(['repos']);

    expect(containsChinese(emptyStdout)).toBe(false);
    expect(containsChinese(nonEmptyStdout)).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 3 —— 错误时 stdout 为 0 字节（FR-026 / US3 场景 3）
//
// ⚠ --json 模式下报错也不输出 JSON 错误对象：这是 contracts/cli-contract.md §5 末的
// 裁决——FR-021 要求一切诊断走错误流，US3 场景 3 要求 stdout 不产生半截不可解析内容，
// 两条合起来的唯一解是 stdout 留空。免得将来有人"好心"给失败路径加上一个 JSON 错误对象。
// ──────────────────────────────────────────────────────────────────────────

describe('场景 3 —— 错误时 stdout 为 0 字节（FR-026 / US3 场景 3）', () => {
  it('标识非法（add vercel --json）：stdout 恰为 0 字节，stderr 有中文诊断，退出码 2', async () => {
    const homeDir = await createTempDir('ghwatch-json-s3a-');
    const { result, stdout, stderr } = await runCliCapture(['add', 'vercel', '--json'], { homeDir });

    if (result.tag !== 'failed') {
      expect.fail(`期望 result.tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(2);

    // 长度恰为 0——不是"不含某些字"，是一个字节都不应该被写进 stdout
    expect(stdout.length).toBe(0);
    // 空串不是合法 JSON：顺带断言它确实无法被解析，不是"恰好看起来像空结果"。
    // 显式标注箭头函数返回 unknown（而不是让它从 JSON.parse 隐式推成 any）——
    // 这里只关心"会不会抛"，不关心解析出来的值，unknown 恰好表达"我不使用这个值"。
    expect((): unknown => JSON.parse(stdout)).toThrow();

    expect(stderr.length).toBeGreaterThan(0);
    expect(stderr).toContain('owner/repo');
  });

  it('清单损坏（0 字节 watchlist.json + list --json）：stdout 恰为 0 字节，stderr 有中文诊断，退出码 3', async () => {
    const homeDir = await createTempDir('ghwatch-json-s3b-');
    await seedWatchlistFile(homeDir, '');

    const { result, stdout, stderr } = await runCliCapture(['list', '--json'], { homeDir });

    if (result.tag !== 'failed') {
      expect.fail(`期望 result.tag === 'failed'，实际 'ok'：${JSON.stringify(result.payload)}`);
      return;
    }
    expect(exitCodeOf(result)).toBe(3);

    expect(stdout.length).toBe(0);
    expect((): unknown => JSON.parse(stdout)).toThrow();

    expect(stderr.length).toBeGreaterThan(0);
    expect(stderr).toContain('0 字节');
  });
});

// ──────────────────────────────────────────────────────────────────────────
// 场景 4 + 5 —— add --json 两次：result 不同、退出码均为 0（FR-011 / SC-005）
// ──────────────────────────────────────────────────────────────────────────

describe('场景 4 + 5 —— add --json 两次：result 不同、退出码均为 0（FR-011 / SC-005）', () => {
  it('首次 added，二次 already-tracked，顶层键集合相同，第二次 repo.addedAt 回放首次的值', async () => {
    const homeDir = await createTempDir('ghwatch-json-s45-');
    const firstIso = '2026-12-05T10:00:00.000Z';
    const secondIso = '2026-12-31T23:59:59.000Z'; // 故意与首次不同，才测得出"回放的是首次值"

    const {
      result: firstResult,
      stdout: firstStdout,
      stderr: firstStderr,
    } = await runCliCapture(['add', 'vercel/next.js', '--json'], { homeDir, nowIso: firstIso });

    if (firstResult.tag !== 'ok') {
      expect.fail(`首次 add 应成功，实际 'failed'：${JSON.stringify(firstResult.error)}`);
      return;
    }
    expect(exitCodeOf(firstResult)).toBe(0);
    expect(firstStderr.length).toBe(0);

    const firstRecord = parseJsonRecord(firstStdout);
    expect(sortedKeysOf(firstRecord)).toEqual(['repo', 'result']);
    expect(stringFieldOf(firstRecord, 'result')).toBe('added');
    const firstRepo = recordFieldOf(firstRecord, 'repo');
    expect(stringFieldOf(firstRepo, 'canonical')).toBe('vercel/next.js');
    expect(stringFieldOf(firstRepo, 'addedAt')).toBe(firstIso);
    expect(containsChinese(firstStdout)).toBe(false);

    const {
      result: secondResult,
      stdout: secondStdout,
      stderr: secondStderr,
    } = await runCliCapture(['add', 'vercel/next.js', '--json'], { homeDir, nowIso: secondIso });

    if (secondResult.tag !== 'ok') {
      expect.fail(`第二次 add 应成功，实际 'failed'：${JSON.stringify(secondResult.error)}`);
      return;
    }
    expect(exitCodeOf(secondResult)).toBe(0);
    expect(secondStderr.length).toBe(0);

    const secondRecord = parseJsonRecord(secondStdout);
    // 两次的顶层键集合相同（FR-011 / SC-005）
    expect(sortedKeysOf(secondRecord)).toEqual(sortedKeysOf(firstRecord));
    expect(stringFieldOf(secondRecord, 'result')).toBe('already-tracked');
    const secondRepo = recordFieldOf(secondRecord, 'repo');
    // 回放的是首次添加时间，不是本次（第二个时钟）的值
    expect(stringFieldOf(secondRepo, 'addedAt')).toBe(firstIso);
    expect(stringFieldOf(secondRepo, 'addedAt')).not.toBe(secondIso);
    expect(containsChinese(secondStdout)).toBe(false);

    // 顺带测一条仅大小写不同的第三次：仍是 already-tracked，display 回放清单里原有的那个
    const { result: thirdResult, stdout: thirdStdout } = await runCliCapture(
      ['add', 'Vercel/Next.js', '--json'],
      { homeDir, nowIso: secondIso },
    );

    if (thirdResult.tag !== 'ok') {
      expect.fail(`第三次 add 应成功，实际 'failed'：${JSON.stringify(thirdResult.error)}`);
      return;
    }
    expect(exitCodeOf(thirdResult)).toBe(0);
    const thirdRecord = parseJsonRecord(thirdStdout);
    expect(stringFieldOf(thirdRecord, 'result')).toBe('already-tracked');
    const thirdRepo = recordFieldOf(thirdRecord, 'repo');
    // 不是本次输入的 'Vercel/Next.js'，是清单里原有、首次添加时存下的大小写形式
    expect(stringFieldOf(thirdRepo, 'display')).toBe('vercel/next.js');
  });
});
