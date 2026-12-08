import { decideAdd } from '../../domain/add.js';
import { parseRepoInput } from '../../domain/slug.js';
import { appendRepo, emptyWatchlist, toTrackedRepos } from '../../store/mapping.js';
import { resolveStorageLayout } from '../../store/paths.js';
import { loadWatchlist } from '../../store/read.js';
import { saveWatchlist } from '../../store/write.js';
import type { RepoIdentity } from '../../domain/slug.js';
import type { StorageLayout } from '../../store/paths.js';
import type { StoredWatchlist } from '../../store/schema.js';
import type { Ports } from '../../ports.js';
import type { ParsedCommand } from '../parse-args.js';
import type { CliResult } from '../run.js';

/**
 * add 命令的编排：parseRepoInput → resolveStorageLayout → loadWatchlist → decideAdd
 * →（insert 时）appendRepo + saveWatchlist。
 *
 * 输入校验排在最前，排在 resolveStorageLayout 与 loadWatchlist 之前：US1 验收场景 4
 * 要求标识非法时"清单内容不发生任何变化"。校验放在最前意味着一旦输入不合法，函数
 * 在走到任何可能解析存储路径、读写磁盘的步骤之前就已经返回——不存在"已经解析出了
 * 存储路径、甚至已经读了文件，才发现输入不合法"这种会让清单经历过"中间状态"的执行路径。
 */
export async function handleAdd(
  command: Extract<ParsedCommand, { readonly tag: 'add' }>,
  ports: Ports,
): Promise<CliResult> {
  const inputOutcome = parseRepoInput(command.input);
  if (inputOutcome.tag === 'rejected') {
    return { tag: 'failed', error: inputOutcome.error };
  }

  const layoutOutcome = resolveStorageLayout(ports.env, ports.homeDir, ports.cwd);
  if (layoutOutcome.tag === 'rejected') {
    return { tag: 'failed', error: layoutOutcome.error };
  }
  const layout = layoutOutcome.layout;

  const readOutcome = await loadWatchlist(ports.fileIo, layout.filePath);

  switch (readOutcome.tag) {
    case 'absent':
      /*
       * 清单存储不存在：本命令用 emptyWatchlist() 当基底继续往下走，让后面的 insert
       * 分支把目录与文件一起建出来（FR-008：用户无需任何前置步骤即可首次 add）。
       * 这与 list 命令对同一个 'absent' 分支的处理正好相反——list 遇到它要输出
       * "尚无追踪仓库"且绝不创建任何文件。两条命令对同一种磁盘状态要做完全相反的事，
       * 正是 ReadOutcome.absent 必须在类型里单独成一个分支、交由每个调用方自己穷尽
       * 决定的理由：如果 loadWatchlist 自己把 absent 悄悄折叠成空清单直接返回，
       * add 命令就再也无法得知"本来就没有文件"，从而漏掉建文件这一步。
       */
      return decideAndPersist(emptyWatchlist(), inputOutcome.identity, layout, ports);

    case 'failed':
      // 0 字节 / 格式不符 → watchlist-corrupt（退出码 3）；版本不受支持 → 退出码 5；
      // 权限不足 → io-failure（退出码 4）。三者都已经是结构化的 AppError，原样透出——
      // 这条分支里不出现 saveWatchlist 这个名字，原样透出本身就保证了 FR-012。
      return { tag: 'failed', error: readOutcome.error };

    case 'loaded':
      return decideAndPersist(readOutcome.watchlist, inputOutcome.identity, layout, ports);
  }
}

/**
 * 在已经确定好的基底清单上完成 decideAdd → insert/already-tracked 的分支决策与落盘。
 * 从 handleAdd 的读取结果 switch 里拆成独立函数，是因为 'absent' 与 'loaded' 两个分支
 * 之后要走的是完全相同的一段逻辑（区别只在喂给它的 watchlist 是全新的空清单还是磁盘上
 * 读到的真实内容）——拆出来让两个分支共用同一次调用，而不是把这段逻辑复制两遍，
 * 也不是放弃 switch 改成 if-else 链去换取"省事地共享一段代码"（那样会丢掉
 * switch-exhaustiveness-check 对 ReadOutcome 三个 tag 的穷尽性保证）。
 */
async function decideAndPersist(
  watchlist: StoredWatchlist,
  identity: RepoIdentity,
  layout: StorageLayout,
  ports: Ports,
): Promise<CliResult> {
  const decision = decideAdd(toTrackedRepos(watchlist), identity, ports.clock.now());

  switch (decision.tag) {
    case 'already-tracked':
      /*
       * 已在追踪中：一个字节都不写盘。FR-009 / FR-012 / SC-007 要求重复添加既不得
       * 修改已有记录、也不得刷新其添加时间——最直接的保证手段就是这条分支里完全不
       * 出现 saveWatchlist 这个名字，而不是"调用了但传入内容恰好没变"这种更脆弱的
       * 等价写法。
       *
       * decision.existing → payload.repo 是一处有意的改名：AddDecision 里叫
       * existing，强调它是"这次查找命中的既有记录"这个决策过程中的角色；
       * CommandPayload 对外统一只关心"这是哪个仓库"，所以叫 repo。这里回放的是
       * 清单里原本就存在的那一条记录（它原始的 display 与原始的 addedAt），
       * 不是本次调用传入的候选值——调用方据此看到的是"清单里实际存的是什么"，
       * 不是"用户这次敲了什么"。
       */
      return { tag: 'ok', payload: { tag: 'already-tracked', repo: decision.existing } };

    case 'insert': {
      const nextWatchlist = appendRepo(watchlist, decision.repo);
      const writeOutcome = await saveWatchlist(ports.fileIo, layout, nextWatchlist);

      switch (writeOutcome.tag) {
        case 'ok':
          return { tag: 'ok', payload: { tag: 'added', repo: decision.repo } };
        case 'failed':
          return { tag: 'failed', error: writeOutcome.error };
      }
    }
  }
}
