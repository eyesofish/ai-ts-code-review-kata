import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { handleList } from '../../src/cli/commands/list.js';
import { exitCodeOf } from '../../src/cli/exit-code.js';
import { renderDiagnostic, renderHuman } from '../../src/cli/render.js';
import { nodeClock, nodeFileIo } from '../../src/adapters/node-ports.js';
import { DATA_DIR_NAME, WATCHLIST_FILE_NAME } from '../../src/store/paths.js';
import type { EnvReader, FileIo, OutputSink, Ports, ReadTextOutcome } from '../../src/ports.js';

/**
 * T027：US2（查看已追踪的仓库）验收场景 1–4，外加一条 IO 失败用例（FR-020）。
 *
 * 直接调 handleList，不经过 runCli —— runCli 是 T028 的产物，US2 要能独立于 CLI 装配
 * 先行验证（tasks.md「本 feature 的故事独立性边界」第 2 条）。
 *
 * 除最后一条 IO 失败用例外，全部跑在 fs.mkdtemp 出来的真实临时目录上、用真实 nodeFileIo：
 * list 对"零创建"的承诺（FR-013 / US2 场景 1）只有在真实文件系统上才断得住——内存假
 * FileIo 测不出"真的没调用过 fs.mkdir / fs.writeFile"这件事，只能测出"没调用某个假函数"，
 * 两者不是同一件事。
 */

const tempDirs: string[] = [];

/** 每次调用都新建一个真实临时目录，并登记进清理清单，供 afterEach 统一删除。 */
async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghwatch-list-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

/** GHWATCH_ROOT 视为"从未设置"：存储路径解析完全由 homeDir 参数驱动，绝不触碰真实 process.env。 */
function makeUnsetEnv(): EnvReader {
  return { get: (): string | undefined => undefined };
}

/** 内存 OutputSink：把两条流分别收进数组。handleList 本身不写任何流，这里顺手断言这一点。 */
function makeMemorySink(): { sink: OutputSink; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    sink: {
      writeOut: (text: string): void => {
        out.push(text);
      },
      writeErr: (text: string): void => {
        err.push(text);
      },
    },
  };
}

function makePorts(homeDir: string, fileIo: FileIo, sink: OutputSink): Ports {
  return {
    clock: nodeClock,
    env: makeUnsetEnv(),
    sink,
    fileIo,
    homeDir,
    cwd: homeDir,
  };
}

/** fs.access 的真/假封装：list 的"零创建"断言靠它确认目录/文件确实不存在。 */
async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** list 不接受 --json，这里固定用人类可读模式；json 渲染选择发生在 runCli（T028），不在 handleList。 */
const LIST_COMMAND = { tag: 'list', json: false } as const;

describe('handleList（US2：查看已追踪的仓库）', () => {
  it('场景 1 / FR-013 / FR-022：清单存储不存在时输出"尚无追踪仓库"，且零创建任何文件', async () => {
    const homeDir = await makeTempDir();
    const dataDir = path.join(homeDir, DATA_DIR_NAME);
    const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);
    const { sink, out, err } = makeMemorySink();
    const ports = makePorts(homeDir, nodeFileIo, sink);

    const result = await handleList(LIST_COMMAND, ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望 result.tag === 'ok'，实际是 '${result.tag}'`);
      return;
    }
    if (result.payload.tag !== 'listed') {
      expect.fail(`期望 payload.tag === 'listed'，实际是 '${result.payload.tag}'`);
      return;
    }
    expect(result.payload.repos.length).toBe(0);
    expect(exitCodeOf(result)).toBe(0);

    const human = renderHuman(result.payload);
    expect(human).toContain('尚无追踪仓库');
    expect(human).toContain('ghwatch add');

    // 零创建是本用例的要点（对应 quickstart 场景四的 Test-Path 返回 False）——
    // 既不建 .ghwatch 目录，也不建 watchlist.json 文件。
    expect(await pathExists(dataDir)).toBe(false);
    expect(await pathExists(filePath)).toBe(false);

    // 顺带确认临时目录本身没有多出任何条目：这样"建了别的东西"（哪怕不是 .ghwatch）也会被抓到。
    const entries = await fs.readdir(homeDir);
    expect(entries).toEqual([]);

    // handleList 读取路径不写任何流——写流的纪律属于 runCli（T028），不在本文件职责内，
    // 这里只是确认 handleList 自己确实没有调用过 sink。
    expect(out).toEqual([]);
    expect(err).toEqual([]);
  });

  it('场景 2：repos: [] 与存储不存在的行为完全一致', async () => {
    const homeDir = await makeTempDir();
    const dataDir = path.join(homeDir, DATA_DIR_NAME);
    const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(filePath, '{"version":1,"repos":[]}', 'utf8');

    const { sink } = makeMemorySink();
    const ports = makePorts(homeDir, nodeFileIo, sink);

    const result = await handleList(LIST_COMMAND, ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望 result.tag === 'ok'，实际是 '${result.tag}'`);
      return;
    }
    if (result.payload.tag !== 'listed') {
      expect.fail(`期望 payload.tag === 'listed'，实际是 '${result.payload.tag}'`);
      return;
    }

    // 这条钉的是"absent 与 repos: [] 等价"这个有意为之的设计（见 handleList 注释里
    // 对 absent 分支的说明）：磁盘上已经有一份合法的空清单文件，行为仍必须与
    // "文件压根不存在"完全一样。
    expect(result.payload.repos.length).toBe(0);
    expect(exitCodeOf(result)).toBe(0);

    const human = renderHuman(result.payload);
    expect(human).toContain('尚无追踪仓库');
    expect(human).toContain('ghwatch add');
  });

  it('场景 3 / FR-023：三条记录按规范标识升序排列，与添加先后无关', async () => {
    const homeDir = await makeTempDir();
    const dataDir = path.join(homeDir, DATA_DIR_NAME);
    const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);
    await fs.mkdir(dataDir, { recursive: true });

    // 插入顺序刻意打乱：vercel → microsoft → facebook。
    // 规范标识的字典序升序应为 facebook < microsoft < vercel，与写入顺序正好相反——
    // 用来钉住"排序结果不依赖插入顺序"这件事。
    const fixture = {
      version: 1,
      repos: [
        { canonical: 'vercel/next.js', display: 'Vercel/Next.js', addedAt: '2026-12-05T10:00:00.000Z' },
        {
          canonical: 'microsoft/typescript',
          display: 'microsoft/TypeScript',
          addedAt: '2026-12-04T08:30:00.000Z',
        },
        { canonical: 'facebook/react', display: 'facebook/react', addedAt: '2026-12-03T00:00:00.000Z' },
      ],
    };
    await fs.writeFile(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const { sink } = makeMemorySink();
    const ports = makePorts(homeDir, nodeFileIo, sink);

    const result = await handleList(LIST_COMMAND, ports);

    if (result.tag !== 'ok') {
      expect.fail(`期望 result.tag === 'ok'，实际是 '${result.tag}'`);
      return;
    }
    if (result.payload.tag !== 'listed') {
      expect.fail(`期望 payload.tag === 'listed'，实际是 '${result.payload.tag}'`);
      return;
    }

    // 回调显式标注返回类型为 string：canonical 是 branded CanonicalSlug，brand 是附加在
    // string 上的一个不可见属性，字面量字符串天生不带它，直接拿 branded 值去跟字面量字符串
    // 做 indexOf 比较会被类型系统拒绝。这里只关心排序顺序，不关心名义类型，所以在映射这一步
    // 就把它放宽回普通 string，而不是在别处用断言硬转。
    const canonicals = result.payload.repos.map((repo): string => repo.canonical);
    expect(canonicals).toEqual(['facebook/react', 'microsoft/typescript', 'vercel/next.js']);

    const microsoftIndex = canonicals.indexOf('microsoft/typescript');
    const vercelIndex = canonicals.indexOf('vercel/next.js');
    expect(microsoftIndex).toBeGreaterThanOrEqual(0);
    expect(vercelIndex).toBeGreaterThanOrEqual(0);
    // 显式断言：microsoft/typescript 排在 vercel/next.js 之前——写入顺序里 vercel 反而更早，
    // 所以这条断言钉的正是"顺序与添加先后无关"（tasks.md T027 点名要这条）。
    expect(microsoftIndex).toBeLessThan(vercelIndex);

    const microsoftRepo = result.payload.repos[microsoftIndex];
    if (microsoftRepo === undefined) {
      expect.fail('microsoftRepo 不应为 undefined（microsoftIndex 已确认落在数组范围内）');
      return;
    }
    // display 保留文件里的原始大小写，不被 canonical 的小写规范化污染。
    expect(microsoftRepo.display).toBe('microsoft/TypeScript');

    const human = renderHuman(result.payload);
    expect(human).toContain('Vercel/Next.js');
    expect(human).toContain('2026-12-05T10:00:00.000Z');
    expect(human).toContain('microsoft/TypeScript');
    expect(human).toContain('2026-12-04T08:30:00.000Z');
    expect(human).toContain('facebook/react');
    expect(human).toContain('2026-12-03T00:00:00.000Z');
  });

  it('场景 4 / FR-014：0 字节文件判定为清单损坏，退出码 3，且文件内容不被修改', async () => {
    const homeDir = await makeTempDir();
    const dataDir = path.join(homeDir, DATA_DIR_NAME);
    const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(filePath, '');

    const { sink } = makeMemorySink();
    const ports = makePorts(homeDir, nodeFileIo, sink);

    const result = await handleList(LIST_COMMAND, ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 result.tag === 'failed'，实际是 '${result.tag}'`);
      return;
    }
    if (result.error.tag !== 'watchlist-corrupt') {
      expect.fail(`期望 error.tag === 'watchlist-corrupt'，实际是 '${result.error.tag}'`);
      return;
    }
    if (result.error.reason.tag !== 'empty-file') {
      expect.fail(`期望 error.reason.tag === 'empty-file'，实际是 '${result.error.reason.tag}'`);
      return;
    }

    expect(exitCodeOf(result)).toBe(3);

    // 诊断信息要能看出"是 0 字节"而非含糊的 JSON 语法错误（research.md R-08），
    // 且必须带上存储文件完整路径（SC-003）。
    const diagnostic = renderDiagnostic(result.error);
    expect(diagnostic).toContain(filePath);
    expect(diagnostic).toContain('0 字节');

    // 文件内容未被修改：损坏判定路径绝不覆盖、清空或"修复"原文件（FR-015）。
    const stat = await fs.stat(filePath);
    expect(stat.size).toBe(0);
  });

  it('FR-020：读取失败映射为退出码 4（与退出码 3 明确区分），且读取路径仍未创建任何文件', async () => {
    const homeDir = await makeTempDir();
    const dataDir = path.join(homeDir, DATA_DIR_NAME);
    const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);

    // 不用 fs.chmod 造权限失败——Windows 上它只能切只读位，造不出读失败的 EACCES，
    // 那样写出来的是一条在开发机上无声失效的测试。改用端口注入：只替换 readText 的行为，
    // 其余四个方法故意抛异常——用来证明 list 的读取路径绝不会调用它们。list 对磁盘应当
    // 是只读的，一旦有人不小心加了一次 ensureDir / prepare / commit / discard 调用，
    // 这里会立刻炸掉，而不是被真实实现悄悄接住、测试却什么都没发现。
    const failingFileIo: FileIo = {
      readText: (): Promise<ReadTextOutcome> =>
        Promise.resolve({ tag: 'io-failure', code: 'EACCES', message: '权限不足（测试注入）' }),
      ensureDir: (): never => {
        throw new Error('list 的读取路径不应调用 ensureDir');
      },
      prepare: (): never => {
        throw new Error('list 的读取路径不应调用 prepare');
      },
      commit: (): never => {
        throw new Error('list 的读取路径不应调用 commit');
      },
      discard: (): never => {
        throw new Error('list 的读取路径不应调用 discard');
      },
    };

    const { sink } = makeMemorySink();
    const ports = makePorts(homeDir, failingFileIo, sink);

    const result = await handleList(LIST_COMMAND, ports);

    if (result.tag !== 'failed') {
      expect.fail(`期望 result.tag === 'failed'，实际是 '${result.tag}'`);
      return;
    }
    if (result.error.tag !== 'io-failure') {
      expect.fail(`期望 error.tag === 'io-failure'，实际是 '${result.error.tag}'`);
      return;
    }

    const exitCode = exitCodeOf(result);
    expect(exitCode).toBe(4);
    // 显式区分：IO 失败与"清单损坏"必须是两个不同的退出码（FR-020）。
    expect(exitCode).not.toBe(3);

    expect(result.error.path).toBe(filePath);
    expect(result.error.operation).toBe('read');

    // 读取路径仍未创建任何文件：哪怕读取本身失败，list 也绝不该顺手建出 .ghwatch 目录，
    // 顺带确认临时目录下一个条目都没多出来。
    expect(await pathExists(dataDir)).toBe(false);
    const entries = await fs.readdir(homeDir);
    expect(entries).toEqual([]);
  });
});
