import os from 'node:os';

import { z } from 'zod';

import { nodeClock, nodeEnvReader, nodeFileIo, nodeOutputSink } from './adapters/node-ports.js';
import { exitCodeOf } from './cli/exit-code.js';
import { runCli } from './cli/run.js';
import type { Ports } from './ports.js';

/**
 * 真实入口：装配真实 Ports → 跑 runCli → 把结果交给 exitCodeOf → process.exit。
 * 本文件不包含任何业务逻辑（不解析 argv、不解析路径、不读写清单、不渲染文案），
 * 它只做"装配 + 启动 + 退出"这一件事——业务逻辑越界到这里，就没有任何测试能覆盖到它，
 * 因为这是全仓库唯一一个没有办法注入 Ports 的地方。
 */

/**
 * 在任何 zod 解析发生之前挂一次中文 locale，且只挂这一次（research.md R-12）。
 * 这条服务的是"形状错误"类文案——典型是 CorruptReason.shape-mismatch.issues 里
 * 带出的 zod issue 文本，那些文本会原样进入诊断信息，必须是中文才符合 FR-031。
 * 输入拒绝路径（parseRepoInput / parseArgv）不依赖这条全局 locale：它们的
 * expected / received / hint 三个字段由本项目自己写死中文，zod 在那条路径上
 * 只负责"通过 / 不通过"，不负责解释——这是 R-12 的分治，已经在那两个文件里做了。
 */
z.config(z.locales.zhCN());

/**
 * os.homedir() 与 process.cwd() 只允许出现在本文件（research.md R-14）。
 * 两者都是 Ports 之外的隐式输入：一旦允许下游模块（尤其 store/paths.ts）直接读取它们，
 * "默认存储根目录是什么""相对路径该相对谁解析"就会取决于"进程当时在哪个目录运行、
 * 这台机器的用户目录是什么"，既没法注入也没法在测试里断言。把它们收在入口这一处，
 * 读一次就经由 Ports 显式传下去，下游与测试从此只认这两个显式字段，与真实运行环境解耦。
 */
const ports: Ports = {
  clock: nodeClock,
  env: nodeEnvReader,
  sink: nodeOutputSink,
  fileIo: nodeFileIo,
  homeDir: os.homedir(),
  cwd: process.cwd(),
};

/**
 * 不包 try/catch：runCli 的每一条失败路径都已经落在 CliResult 的 failed 分支里
 * （FR-018），没有异常会穿透到这一层；包一层 catch 等于承认联合类型建模不彻底，
 * 还会把真实问题掩盖掉。用顶层 await 而不是 void main() / main().catch(...)：
 * 前者会被 no-floating-promises 拦住或掩盖错误，后者本质上是又加了一层兜底 catch，
 * 与"没有异常会穿透到这里"这个前提自相矛盾。
 */
const result = await runCli(process.argv.slice(2), ports);

// 退出码的字面量只允许出现在 exitCodeOf 内部（FR-027）；这里只是把它的返回值原样转交给 process.exit。
process.exit(exitCodeOf(result));
