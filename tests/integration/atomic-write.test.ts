import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { handleAdd } from '../../src/cli/commands/add.js';
import { exitCodeOf } from '../../src/cli/exit-code.js';
import { nodeFileIo } from '../../src/adapters/node-ports.js';
import { DATA_DIR_NAME, WATCHLIST_FILE_NAME } from '../../src/store/paths.js';
import { IsoTimestampSchema } from '../../src/domain/time.js';
import type { FileIo, OutputSink, Ports, StepOutcome } from '../../src/ports.js';
import type { ParsedCommand } from '../../src/cli/parse-args.js';

/**
 * T025（tasks.md）：US1 验收场景 10 与 SC-004 —— 写入原子性的自动化验证。
 *
 * clarify 第 4 问定的可测方案：在「新内容已备好、尚未对目标文件生效」的中间点注入失败，
 * 落到代码上就是**只替换 `FileIo.commit` 一步**。`prepare`（写临时文件）与 `discard`
 * （失败后清理临时文件）必须是真实实现、跑在真实文件系统上——否则「目标文件逐字节未变」
 * 与「无临时残留」这两条断言验的就是假东西（research.md R-03）。
 *
 * 断言退出码而不只断 `AppError.tag === 'io-failure'`：spec US1 场景 10 与 quickstart
 * 场景十一要的都是「以 IO 失败**退出码**结束」，退出码经 `exitCodeOf` 在进程内断言，
 * 不起子进程（tasks.md T025 原文、research.md R-11）。
 */

const SEED_REPO_INPUT = 'octocat/hello-world';
const NEW_REPO_INPUT = 'vercel/next.js';

/** 固定时钟：addedAt 在整份文件里只会出现这一个值，断言时不受真实时钟影响。 */
const FIXED_NOW = IsoTimestampSchema.parse('2026-12-05T10:00:00.000Z');

type AddCommand = Extract<ParsedCommand, { readonly tag: 'add' }>;

function makeAddCommand(input: string): AddCommand {
  return { tag: 'add', input, json: false };
}

/**
 * 内存版 OutputSink：两条流分别收进数组。本文件的断言重点是磁盘状态与退出码，
 * 不是文案内容，所以这里不对数组内容做任何断言——但实现本身必须是「真的记录了什么」，
 * 不能写成空函数体（那会撞上 `@typescript-eslint/no-empty-function`，且空函数体
 * 本身也是一种「看起来接了但什么都没干」的可疑信号）。
 */
function makeMemorySink(): OutputSink {
  const outLines: string[] = [];
  const errLines: string[] = [];
  return {
    writeOut: (text: string): void => {
      outLines.push(text);
    },
    writeErr: (text: string): void => {
      errLines.push(text);
    },
  };
}

function makePorts(homeDir: string, fileIo: FileIo): Ports {
  return {
    clock: { now: () => FIXED_NOW },
    env: { get: () => undefined },
    sink: makeMemorySink(),
    fileIo,
    // homeDir 与 cwd 都指向同一个临时目录：env.get 恒返回 undefined，
    // resolveStorageLayout 因此永远走 homeDir 分支，cwd 在本文件的用例里不会被用到
    // （它只在 GHWATCH_ROOT 设成相对路径时才参与解析），但 Ports.cwd 是必填字段，
    // 给它一个确定值而不是留空。
    cwd: homeDir,
    homeDir,
  };
}

/**
 * 只替换 commit 一步使其返回 io-failure；readText / ensureDir / prepare / discard
 * 全部是真实的 nodeFileIo，跑在真实文件系统上（research.md R-03、clarify 第 4 问）。
 *
 * commit 不声明任何参数：真实签名是 `(prepared, targetPath) => Promise<StepOutcome>`，
 * 声明了却不用会触发 `noUnusedParameters`；少声明参数在 TS 里是合法的（函数类型兼容）。
 * 不写成 `async () =>`：函数体里没有 `await`，写 `async` 会触发 `require-await`——
 * 直接返回 `Promise.resolve(...)` 不需要 `async` 关键字。
 */
function buildFailingFileIo(): FileIo {
  return {
    ...nodeFileIo,
    commit: (): Promise<StepOutcome> =>
      Promise.resolve({
        tag: 'io-failure',
        code: 'EPERM',
        message: '注入失败：模拟 commit 阶段 rename 被拒绝',
      }),
  };
}

function dataDirOf(homeDir: string): string {
  return path.join(homeDir, DATA_DIR_NAME);
}

function filePathOf(homeDir: string): string {
  return path.join(dataDirOf(homeDir), WATCHLIST_FILE_NAME);
}

const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghwatch-atomic-'));
  tmpDirs.push(dir);
  return dir;
}

/**
 * 用真实 fileIo 跑一次成功的 add，在临时目录上落出一份含至少一条记录的真实清单——
 * 后续用例都在这份基线上注入失败，而不是手写一段 JSON 字符串绕开真实写入路径。
 * 返回写入后的字节内容（Buffer），供调用方later与注入失败后的内容做逐字节比较。
 */
async function seedWatchlist(homeDir: string): Promise<Buffer> {
  const ports = makePorts(homeDir, nodeFileIo);
  const result = await handleAdd(makeAddCommand(SEED_REPO_INPUT), ports);
  expect(result.tag).toBe('ok');

  const baseline = await fs.readFile(filePathOf(homeDir));
  // 基线必须是真实、非空、且确实含有刚写入的那条记录——排除「两个空 Buffer 碰巧相等」
  // 这种会让后面「逐字节相同」断言恒真的退化情形。
  expect(baseline.length).toBeGreaterThan(0);
  expect(baseline.toString('utf8')).toContain(SEED_REPO_INPUT);
  return baseline;
}

describe('原子写入 —— US1 验收场景 10 / SC-004 / FR-019（tasks.md T025）', () => {
  afterEach(async () => {
    for (const dir of tmpDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  it('主用例：commit 阶段注入 io-failure 后，目标文件逐字节不变、无 .tmp 残留、result 为 io-failure、exitCodeOf 为 4', async () => {
    const homeDir = await makeTmpDir();
    const baseline = await seedWatchlist(homeDir);
    const filePath = filePathOf(homeDir);
    const dataDir = dataDirOf(homeDir);

    const failingPorts = makePorts(homeDir, buildFailingFileIo());
    // NEW_REPO_INPUT 必须是清单里还没有的仓库：只有走 insert 分支才会调用
    // saveWatchlist → commit。若添加的是已追踪仓库会直接命中 already-tracked，
    // 根本不会调用 commit，这条测试就等于什么都没验证。
    const result = await handleAdd(makeAddCommand(NEW_REPO_INPUT), failingPorts);

    if (result.tag !== 'failed') {
      expect.fail(`期望 tag === 'failed'，实际是 '${result.tag}'`);
      return;
    }
    if (result.error.tag !== 'io-failure') {
      expect.fail(`期望 error.tag === 'io-failure'，实际是 '${result.error.tag}'`);
      return;
    }
    expect(result.error.operation).toBe('commit-rename');
    expect(exitCodeOf(result)).toBe(4);

    const afterFailure = await fs.readFile(filePath);
    expect(afterFailure.equals(baseline)).toBe(true);

    // 列出存储目录，断言里面只有 watchlist.json 一个条目——没有任何 .tmp 残留，
    // 这是在验 discard 真的跑了且真的删掉了 prepare 阶段建出的临时文件。
    const entries = await fs.readdir(dataDir);
    expect(entries).toEqual([WATCHLIST_FILE_NAME]);
  });

  it('重复执行一致性：连续三次触发同一失败，结果与退出码保持一致，文件始终逐字节未变，临时文件不堆积（SC-004，不依赖 sleep 或时序）', async () => {
    const homeDir = await makeTmpDir();
    const baseline = await seedWatchlist(homeDir);
    const filePath = filePathOf(homeDir);
    const dataDir = dataDirOf(homeDir);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const failingPorts = makePorts(homeDir, buildFailingFileIo());
      const result = await handleAdd(makeAddCommand(NEW_REPO_INPUT), failingPorts);

      if (result.tag !== 'failed') {
        expect.fail(`第 ${String(attempt)} 次调用期望 tag === 'failed'，实际是 '${result.tag}'`);
        return;
      }
      if (result.error.tag !== 'io-failure') {
        expect.fail(`第 ${String(attempt)} 次调用期望 error.tag === 'io-failure'，实际是 '${result.error.tag}'`);
        return;
      }
      expect(exitCodeOf(result)).toBe(4);

      // 每一轮结束后立刻核对一次，而不是只在循环结束后查一次：
      // 这样能抓到「discard 只在某几轮生效、临时文件逐轮累积」这类问题，
      // 而不是只确认「三轮跑完后恰好干净」这个更弱的结论。
      const entriesAfterThisAttempt = await fs.readdir(dataDir);
      expect(entriesAfterThisAttempt).toEqual([WATCHLIST_FILE_NAME]);
    }

    const afterThreeAttempts = await fs.readFile(filePath);
    expect(afterThreeAttempts.equals(baseline)).toBe(true);

    const entries = await fs.readdir(dataDir);
    expect(entries).toEqual([WATCHLIST_FILE_NAME]);
  });

  it('对照：fileIo 完全真实（未替换 commit）时 add 确实会写入磁盘——证明主用例里的失败注入点确实在写入路径上，否则主用例可能是一条恒真的空测试', async () => {
    const homeDir = await makeTmpDir();
    const baseline = await seedWatchlist(homeDir);
    const filePath = filePathOf(homeDir);
    const dataDir = dataDirOf(homeDir);

    const realPorts = makePorts(homeDir, nodeFileIo);
    const result = await handleAdd(makeAddCommand(NEW_REPO_INPUT), realPorts);

    if (result.tag !== 'ok') {
      expect.fail(`期望 tag === 'ok'，实际是 '${result.tag}'`);
      return;
    }
    if (result.payload.tag !== 'added') {
      expect.fail(`期望 payload.tag === 'added'，实际是 '${result.payload.tag}'`);
      return;
    }
    expect(exitCodeOf(result)).toBe(0);
    expect(result.payload.repo.display).toBe(NEW_REPO_INPUT);

    const afterSuccess = await fs.readFile(filePath);
    // 与主用例「逐字节相同」正相反：成功路径必须真的改变了文件内容，
    // 否则没法排除主用例的失败注入点根本没接在写入路径上的可能。
    expect(afterSuccess.equals(baseline)).toBe(false);
    expect(afterSuccess.toString('utf8')).toContain(NEW_REPO_INPUT);

    // 成功路径同样不得残留临时文件——prepare 建出的临时文件应已被 commit 阶段的
    // rename 直接消耗掉（改名为目标文件本身，不是「复制后再删除临时文件」）。
    const entries = await fs.readdir(dataDir);
    expect(entries).toEqual([WATCHLIST_FILE_NAME]);
  });
});
