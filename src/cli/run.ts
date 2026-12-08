import { parseArgv } from './parse-args.js';
import { handleAdd } from './commands/add.js';
import { handleList } from './commands/list.js';
import { renderHuman, renderJson, renderDiagnostic } from './render.js';
import type { TrackedRepo } from '../domain/tracked-repo.js';
import type { AppError } from '../domain/errors.js';
import type { Ports } from '../ports.js';

/**
 * 命令成功时的载荷。add 的两种结果——新增 vs 已在追踪中——在类型层面拆成两个独立分支，
 * 而不是一个分支配一个 boolean 标记：FR-011 要求调用方必须能区分这两种情况，不能都
 * 笼统报"成功"。拆成两个 tag 之后，渲染层的 switch 必须穷尽处理 added 与 already-tracked，
 * 漏写其中一个会被 switch-exhaustiveness-check 直接拦住；若退化成一个 boolean 字段，
 * 漏判完全不会在编译期暴露。
 */
export type CommandPayload =
  | { readonly tag: 'added'; readonly repo: TrackedRepo }
  | { readonly tag: 'already-tracked'; readonly repo: TrackedRepo }
  | { readonly tag: 'listed'; readonly repos: readonly TrackedRepo[] };

export type CliResult =
  | { readonly tag: 'ok'; readonly payload: CommandPayload }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 全部可测逻辑的顶点：parseArgv → 按 ParsedCommand.tag 穷尽分派到 handleAdd / handleList →
 * 按 CliResult.tag 把渲染结果写进对应的流。副作用只经 ports 发生，所以集成测试能在真实
 * 临时目录上跑完整流程，也能注入固定时钟让 addedAt 可断言，不必真的起子进程。
 *
 * 为什么返回 CliResult 而不是自己算出退出码：退出码的字面量只允许出现在 exitCodeOf
 * 一处（FR-027）。若 runCli 在这里也悄悄决定一次"这种情况该是几"，将来新增一种
 * AppError 分支时，退出码的对应关系就会出现两处需要同步维护的真相。保持返回 CliResult
 * 也让本函数本身可测——集成测试直接断言返回值与两条流各自收到的内容。
 *
 * 为什么对 command.tag 用 switch 而不是 if-else 链：switch-exhaustiveness-check 只认
 * switch 语句——ParsedCommand 将来新增第三种命令时，这里会因为"少一个 case"直接编译
 * 报红；if-else 链没有这份保证，漏判只会在运行时悄悄落到最后一个 else 里。
 */
export async function runCli(argv: readonly string[], ports: Ports): Promise<CliResult> {
  const outcome = parseArgv(argv);

  if (outcome.tag === 'rejected') {
    // 解析阶段就已经失败：此时还没有 handleAdd / handleList 产出的 CliResult，
    // 这里就地套出一个 failed 分支交给 emitResult 统一处理——"失败只写 stderr、
    // stdout 一个字节都不输出"这条纪律只应该实现一次，不在这里重新抄一遍。
    //
    // 这里也还没有 ParsedCommand，所以压根没有 --json 标志可读——parseArgv 连子命令
    // 都没认出来，谈不上"这次调用是不是 json 模式"。下面传的 false 不是"按人类可读
    // 模式处理这次失败"的选择：emitResult 的 failed 分支根本不读 json 参数，失败路径
    // 在两种模式下行为完全相同（只写 stderr，stdout 零输出），所以这里传什么都不影响
    // 结果，false 只是一个无意义但类型合法的占位值。
    return emitResult({ tag: 'failed', error: outcome.error }, ports, false);
  }

  const { command } = outcome;

  switch (command.tag) {
    case 'add':
      return emitResult(await handleAdd(command, ports), ports, command.json);
    case 'list':
      return emitResult(await handleList(command, ports), ports, command.json);
  }
}

/**
 * 输出纪律的唯一落点（FR-026 / cli-contract.md §3）：renderHuman / renderJson /
 * renderDiagnostic 已经把结果拼成了完整字符串，这里按 tag 分流各写一次——ok 只碰
 * writeOut，failed 只碰 writeErr，两者在任何一次调用里都不会同时发生。走到这里时
 * CliResult 已经是最终结果，不会再变，所以不存在"先写了一部分 stdout 又发现其实
 * 失败"的中间状态。add 与 list 两条命令都要遵守同一条纪律，收在这一处共用，而不是
 * 在 runCli 的两个分支里各自重复一遍同样的 switch。
 *
 * json 参数只在 ok 分支起作用：true 选 renderJson，false 选 renderHuman，渲染结果
 * 仍然是先拼成完整字符串、一次写进 writeOut，不拆成多次调用。
 *
 * ⚠ failed 分支完全不读 json 参数，无论调用方传的是 true 还是 false，这里永远只把
 * renderDiagnostic(result.error) 写到 writeErr，stdout 一个字节都不碰。这不是遗漏，
 * 是 contracts/cli-contract.md §5 末「错误时的机器可读输出」明确要求的唯一解：
 * FR-021 要求一切诊断走错误流，US3 场景 3 要求机器可读模式下 stdout 不产生半截不可
 * 解析的内容——两条合起来，失败时 stdout 唯一合法的输出就是什么都不输出。
 * "--json 模式下报错也该回一个 JSON 错误对象"是一个常见但在本契约下错误的直觉：
 * 一旦这样做，消费方就不能再简单地"先看退出码、非 0 就读 stderr"，还要去猜 stdout
 * 里那个 JSON 到底是正常结果还是错误对象。本函数把失败路径的渲染器钉死成
 * renderDiagnostic + writeErr，就是为了不给这种分支留生长空间。
 */
function emitResult(result: CliResult, ports: Ports, json: boolean): CliResult {
  switch (result.tag) {
    case 'ok':
      ports.sink.writeOut(json ? renderJson(result.payload) : renderHuman(result.payload));
      return result;
    case 'failed':
      ports.sink.writeErr(renderDiagnostic(result.error));
      return result;
  }
}
