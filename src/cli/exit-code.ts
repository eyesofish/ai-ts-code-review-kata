import type { CliResult } from './run.js';

/**
 * 退出码的字面量只允许出现在本文件：其余代码一旦出现裸的 0/1/2/3/4/5，
 * 就意味着绕开了 FR-027 的这个单一事实来源，diff 里会出现两处需要同步维护的真相。
 */
export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * FR-027 的唯一实现点。
 *
 * 为什么用 switch over tag 而不是 Record<AppError['tag'], ExitCode> 查找表：
 * `@typescript-eslint/switch-exhaustiveness-check` 只认 switch 语句——它能保证
 * 将来 AppError 新增一个分支时，这里的 switch 必然因为"少 case"而编译报红；
 * 换成对象字面量查找表则没有这份保证，新分支漏填一个键只会在运行时查出
 * `undefined`，编译器完全不会提示"有一个新错误静默复用了/漏填了退出码"。
 */
export function exitCodeOf(result: CliResult): ExitCode {
  if (result.tag === 'ok') {
    return 0;
  }

  // result.tag === 'failed'：result.error 的类型由 CliResult 的联合定义收窄为
  // AppError，本文件不需要单独 import AppError 类型（避免 noUnusedLocals）。
  switch (result.error.tag) {
    case 'internal':
      return 1;
    case 'invalid-input':
      return 2;
    case 'watchlist-corrupt':
      return 3;
    case 'io-failure':
      return 4;
    // 退出码 5 必须与上面的 3（watchlist-corrupt）分开：这种情形下清单文件本身完好，
    // 只是版本比当前工具新；如果报成「损坏」，会诱导用户删掉本来没问题的数据（FR-030）。
    case 'watchlist-version-unsupported':
      return 5;
  }
}
