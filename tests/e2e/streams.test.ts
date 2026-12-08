import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { STORAGE_ROOT_ENV } from '../../src/store/paths.js';

/**
 * 本文件是本轮（001）唯一有环境依赖的测试。
 *
 * 集成层（tests/integration/*）已经用注入的 OutputSink 在进程内覆盖了输出纪律的九成——
 * 「成功只写 stdout」「失败只写 stderr」「失败时 stdout 零输出」这些都能在不起子进程的
 * 情况下断言。但「真实进程的 fd 1 与 fd 2 确实是分开的两条管道」「真实退出码确实通过
 * process.exit 传出了进程边界」这两件事，在进程内部无论怎么断言都证不了——那层是
 * Node 运行时与操作系统之间的契约，不是本仓库代码能单方面保证的。所以这里留一个、
 * 且只留一个子进程测试，补上这最后一寸（FR-021 / SC-006，research.md R-11、
 * plan.md 已知风险 3）。不在这里重测 slug 校验、排序、未知字段等业务逻辑——
 * 那些已经在集成层穷尽过，子进程只会把同样的断言跑得更慢。
 *
 * GHWATCH_ROOT 在每个用例里都指向 fs.mkdtemp 现场创建的临时目录，而不是任何固定路径：
 * 这是全仓库「隔离环境不得污染真实主目录」这条纪律在子进程边界上的落点——子进程
 * 不经过 Ports 注入，唯一能控制它落盘位置的手段就是这个环境变量。
 *
 * 不用 `npm run dev --` 起子进程：`npm run` 会先把 `> ghwatch@0.0.0 dev` 这样的横幅
 * 写进子进程自己的 stdout（quickstart.md 开头已指出这一点），而用例 2 的核心断言恰恰是
 * 「失败路径 stdout 必须是 0 字节」——npm 自己的横幅会在失败路径被断言之前就已经把
 * stdout 弄脏，让这条断言变成假阴性。改用 `process.execPath` 直接起真实的 node 可执行
 * 文件、以 `--import tsx` 方式加载源码，跳过了 npm/npx 这两层外壳，子进程的 stdout/stderr
 * 里只会有 ghwatch 自己写的内容。
 */

// 仓库根：本文件在 tests/e2e/ 下，向上两级即是仓库根；src/cli.ts 是相对 cwd 的路径，
// 必须显式传 cwd，不依赖 vitest 进程当时的工作目录（即便 vitest 默认就在仓库根跑）。
const REPO_ROOT = path.join(import.meta.dirname, '..', '..');
const CLI_ENTRY = 'src/cli.ts';

// 每次 spawn 都要在 Windows 上冷启动一个 tsx 进程，首次可能要几秒；
// vitest 默认的 5 秒用例超时在这里会假失败，故每个用例显式调高。
const SPAWN_TIMEOUT_MS = 60_000;

type CliProcessResult = {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
};

/**
 * 用当前 Node 可执行文件以 `--import tsx` 的方式直接加载并运行 CLI 源码。
 *
 * 已实测（手工在本机跑过，不是凭记忆选的）：`spawn('npx', ...)` 在 Windows 上会因为
 * `npx` 实际是 `npx.cmd` 外壳脚本而找不到可执行文件，需要 `shell: true`，随之带来参数
 * 转义问题。改用 `process.execPath` 直接指向真实的 node.exe、args 里带 `--import tsx`，
 * 跳过了 shell 这一层，没有引号转义问题。实测命令：
 * `GHWATCH_ROOT=<临时目录> node --import tsx src/cli.ts list`（以及 `add vercel`、
 * `list --json`）——三者的真实退出码、真实 stdout/stderr 字节内容都与下面的用例预期一致，
 * Node 20.19.5 支持 `--import`，tsx 提供了可被它加载的入口。
 */
function runCliProcess(args: readonly string[], tmpDir: string): Promise<CliProcessResult> {
  return new Promise<CliProcessResult>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      // 展开 process.env 而不是只传 { GHWATCH_ROOT: tmpDir }：子进程需要 PATH 等既有
      // 变量才能找到自己需要的东西，只覆盖这一个键，其余原样继承。
      env: { ...process.env, [STORAGE_ROOT_ENV]: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    // spawn 本身失败（如可执行文件找不到）会触发 error 而不是 close；
    // 不接这个分支的话，spawn 失败会一直挂到 vitest 超时，报错信息会很难看懂。
    child.on('error', (err: Error) => {
      reject(err);
    });

    child.on('close', (code, signal) => {
      // 退出码的真实类型是 number | null：只有被信号杀死时才会是 null。
      // 这里不编一个数字出来冒充退出码——那样会把"进程被杀"悄悄误判成某个具体的
      // 业务退出码，而是让 Promise 显式失败，报错里带上信号名方便定位。
      if (code === null) {
        reject(new Error(`子进程未正常退出，被信号终止：${String(signal)}`));
        return;
      }

      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
      });
    });
  });
}

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghwatch-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0);
  await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('e2e：真实子进程下的 fd 分离与退出码（FR-021 / SC-006）', () => {
  it(
    '成功路径：list 空清单 → 真实退出码 0，stdout 有内容，stderr 恰为 0 字节',
    async () => {
      const tmpDir = await createTempDir();
      const result = await runCliProcess(['list'], tmpDir);

      expect(result.code).toBe(0);
      expect(result.stdout.length).toBeGreaterThan(0);
      // "恰为 0 字节"按字节断言，不是 trim() 后判空——那会放过"只输出了一个换行"
      // 这类同样违反 FR-021 的情况。
      expect(result.stderr.length).toBe(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    '失败路径：add vercel（标识非法） → 真实退出码 2，stdout 恰为 0 字节，stderr 有诊断',
    async () => {
      const tmpDir = await createTempDir();
      const result = await runCliProcess(['add', 'vercel'], tmpDir);

      expect(result.code).toBe(2);
      // FR-021 / SC-006 的要点：失败路径下 stdout 一个字节都不产生，成功输出与错误
      // 输出可被 shell 重定向分别捕获、互不混杂——这条断言验的正是这件事。
      expect(result.stdout.length).toBe(0);
      expect(result.stderr.length).toBeGreaterThan(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    '--json 成功路径：list --json → 真实退出码 0，stdout 可一次 JSON.parse，stderr 恰为 0 字节',
    async () => {
      const tmpDir = await createTempDir();
      const result = await runCliProcess(['list', '--json'], tmpDir);

      expect(result.code).toBe(0);
      expect(result.stderr.length).toBe(0);

      const text = result.stdout.toString('utf8');
      // 只需要断言"能解析成功"，不需要再接成 unknown 收窄顶层键——顶层键集合已经
      // 由 tests/integration/json-output.test.ts 覆盖，这里不重复断言。用语句体
      // （而非表达式体）包一层：JSON.parse 的返回类型是 any，表达式体会把这个 any
      // 原样当作箭头函数的返回值交出去，触发 no-unsafe-return；语句体不 return
      // 任何值，箭头函数的返回类型落在 void，any 不会外流。
      expect(() => {
        JSON.parse(text);
      }).not.toThrow();
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    '失败路径不输出调用栈：诊断是少数几行，且不含源码位置',
    async () => {
      const tmpDir = await createTempDir();
      const result = await runCliProcess(['add', 'vercel'], tmpDir);

      const text = result.stderr.toString('utf8').replace(/\n+$/, '');
      const lines = text.split('\n');

      // 不用 `.not.toContain('Error:')`——V8 真实的 SyntaxError: 文本本身就含
      // "Error:"，那种断言方式会在无关场景下假失败。改用结构性断言：诊断是单行或
      // 少数几行（真实调用栈动辄几十行），且不含 TS 源码位置这种调用栈才有的标记。
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(text).not.toContain('.ts:');
    },
    SPAWN_TIMEOUT_MS,
  );
});
