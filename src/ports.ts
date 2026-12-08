import type { IsoTimestamp } from './domain/time.js';

export type Clock = { readonly now: () => IsoTimestamp };
export type EnvReader = { readonly get: (name: string) => string | undefined };
export type OutputSink = {
  readonly writeOut: (text: string) => void;
  readonly writeErr: (text: string) => void;
};

export type ReadTextOutcome =
  | { readonly tag: 'content'; readonly text: string }
  | { readonly tag: 'absent' }
  | { readonly tag: 'io-failure'; readonly code: string; readonly message: string };

export type StepOutcome =
  | { readonly tag: 'ok' }
  | { readonly tag: 'io-failure'; readonly code: string; readonly message: string };

export type PreparedWrite = { readonly tempPath: string };

export type PrepareOutcome =
  | { readonly tag: 'ok'; readonly prepared: PreparedWrite }
  | { readonly tag: 'io-failure'; readonly code: string; readonly message: string };

/**
 * 端口一律返回联合类型而不抛异常：于是 errno 收窄只发生在 Node 适配器内部一次，
 * 上层代码里没有一个 try/catch（宪法原则 VI）。
 *
 * prepare / commit / discard 三分，是 FR-019 可测性的落点（clarify 第 4 问）：
 * 测试只替换 commit 让它失败，prepare 与 discard 仍跑在真实文件系统上，
 * 于是"目标文件逐字节未变"和"无临时残留"这两条断言验的是真东西。
 */
export type FileIo = {
  readonly readText: (path: string) => Promise<ReadTextOutcome>;
  readonly ensureDir: (dir: string) => Promise<StepOutcome>;
  readonly prepare: (targetPath: string, text: string) => Promise<PrepareOutcome>;
  readonly commit: (prepared: PreparedWrite, targetPath: string) => Promise<StepOutcome>;
  /** 清理失败不报告——失败只记录，不得覆盖写入/提交阶段的原始错误 */
  readonly discard: (prepared: PreparedWrite) => Promise<void>;
};

export type Ports = {
  readonly clock: Clock;
  readonly env: EnvReader;
  readonly sink: OutputSink;
  readonly fileIo: FileIo;
  /** 由调用方传入而非在内部调 os.homedir()，这样存储路径解析也能在测试里完全掌控 */
  readonly homeDir: string;
  /**
   * 相对路径的解析基准同理由调用方传入，不在内部读 process.cwd()。
   * cli.ts 装配时传 process.cwd()，测试里传临时目录 —— 于是「GHWATCH_ROOT 是相对路径」
   * 这条分支可以在不改动进程工作目录的前提下被断言。
   * 读 process.cwd() 是个环境依赖的隐式输入，放任它就等于在端口之外开了一个副作用口子。
   */
  readonly cwd: string;
};
