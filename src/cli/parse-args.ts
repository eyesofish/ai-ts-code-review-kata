import { parseArgs } from 'node:util';
import { narrowThrown } from '../domain/errors.js';
import type { AppError } from '../domain/errors.js';

/**
 * 两种子命令的载荷在类型层面就互斥：`add` 带 `input`，`list` 不带。
 * 这里只承载「parseArgs 已经认得出的形状」——`input` 是不是一个合法的
 * owner/repo 标识，不是这一层的职责，见下方 parseArgv 的说明。
 */
export type ParsedCommand =
  | { readonly tag: 'add'; readonly input: string; readonly json: boolean }
  | { readonly tag: 'list'; readonly json: boolean };

export type ParseArgvOutcome =
  | { readonly tag: 'ok'; readonly command: ParsedCommand }
  | { readonly tag: 'rejected'; readonly error: AppError };

const USAGE = '用法：ghwatch add <owner/repo> [--json]，或 ghwatch list [--json]';

function rejected(expected: string, received: string, hint: string): ParseArgvOutcome {
  return { tag: 'rejected', error: { tag: 'invalid-input', expected, received, hint } };
}

/**
 * 包装 node:util 的 parseArgs。
 *
 * 为什么整段（包括后续对子命令/位置参数的判断）都放在 try 里：唯一会抛异常的调用
 * 是 parseArgs 本身——`strict: true` 下「未知选项」与「给布尔选项传值」不是返回一个
 * 错误对象，而是直接 throw。这里是 CLI 的外部输入边界，宪法原则 IV 要求外部输入必须
 * 经校验才能进入业务逻辑，异常不允许穿透到调用方，所以必须捕获并经 narrowThrown
 * （全仓库 catch 的唯一出口）映射成 ParseArgvOutcome 的 rejected 分支。
 * 把后续分支判断留在同一个 try 块里纯粹是为了能直接 return——它们本身不会抛错，
 * 这样不需要在 try 外先声明一个未初始化、类型还得手写一遍的局部变量。
 *
 * 这里不校验 `input`（位置参数）是否符合 owner/repo 的标识规则：那是 parseRepoInput
 * （domain/slug.ts）的职责。两处都做同一件事只会造成规则漂移——字符集、长度上限等
 * 规则一旦需要调整，就要记得同步改两个文件，迟早会漏掉一处。这一层只把原始字符串
 * 原样放进 ParsedCommand.add.input。
 */
export function parseArgv(argv: readonly string[]): ParseArgvOutcome {
  try {
    const { values, positionals } = parseArgs({
      // ParseArgsConfig.args 的类型是可变的 string[]，argv 入参是 readonly string[]，
      // 这里用展开复制一份而不是断言——本仓库禁止一切类型断言。
      args: [...argv],
      strict: true,
      allowPositionals: true,
      options: { json: { type: 'boolean' } },
    });

    // strict: true 下 values.json 的类型是 boolean | undefined（未传 --json 时不出现该键）；
    // ParsedCommand.json 是必填 boolean，所以这里给一个显式默认值。
    const json = values.json ?? false;
    const subcommand = positionals[0];

    if (subcommand === undefined) {
      return rejected('子命令 add 或 list', '（未提供子命令）', USAGE);
    }

    if (subcommand === 'add') {
      const rest = positionals.slice(1);
      const input = rest[0];
      if (rest.length !== 1 || input === undefined) {
        return rejected(
          'add 后恰好一个位置参数（仓库标识）',
          `${String(rest.length)} 个位置参数${rest.length > 0 ? `：${rest.join(' ')}` : ''}`,
          USAGE,
        );
      }
      return { tag: 'ok', command: { tag: 'add', input, json } };
    }

    if (subcommand === 'list') {
      const rest = positionals.slice(1);
      if (rest.length !== 0) {
        return rejected('list 不接受任何位置参数', rest.join(' '), USAGE);
      }
      return { tag: 'ok', command: { tag: 'list', json } };
    }

    return rejected('子命令 add 或 list', subcommand, `不认识的子命令 "${subcommand}"。${USAGE}`);
  } catch (e) {
    const narrowed = narrowThrown(e);
    const receivedText = narrowed.tag === 'errno' ? narrowed.message : narrowed.text;
    return rejected(
      '已识别的选项（仅支持 --json）与正确的子命令格式',
      receivedText,
      `可能使用了未知选项，或给 --json 传了值（如 --json=yes）。${USAGE}`,
    );
  }
}
