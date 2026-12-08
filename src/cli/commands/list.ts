import { resolveStorageLayout } from '../../store/paths.js';
import { loadWatchlist } from '../../store/read.js';
import { toTrackedRepos } from '../../store/mapping.js';
import { sortByCanonical } from '../../domain/tracked-repo.js';
import type { ParsedCommand } from '../parse-args.js';
import type { CliResult } from '../run.js';
import type { Ports } from '../../ports.js';

/**
 * list 命令的编排：resolveStorageLayout → loadWatchlist → （absent 与空 repos 统一视为
 * 空清单）→ toTrackedRepos → sortByCanonical（FR-013 / FR-022 / FR-023）。
 *
 * 读取路径零副作用：本文件绝不调用 FileIo.ensureDir / prepare / commit / discard，
 * 也不导入 store/write.ts 的 saveWatchlist —— list 在任何情况下都不能创建目录或文件
 * （FR-013 / US2 场景 1）。这与 add 命令对同一磁盘状态的处理方向正好相反：add 遇到
 * ReadOutcome.absent 时要调 saveWatchlist 建目录建文件（FR-008）。正因为两条命令要对
 * "清单存储不存在"这同一个磁盘状态做完全相反的事，absent 才必须在 loadWatchlist 里单独
 * 成一个分支、由每个调用方自己穷尽决定，而不能让 loadWatchlist 自己把它折叠成空清单
 * 直接返回——那样 add 命令会再也无法分辨"本来就没有文件"与"文件存在但 repos 恰好是空数组"，
 * 从而在前一种情形下漏掉建文件这一步。
 *
 * _command 参数当前用不上任何字段：--json 决定的是渲染方式，那发生在 runCli（T031），
 * 不在本文件。保留这个参数只是为了让 handleAdd / handleList 的签名保持对称，使 runCli
 * 能用同一种"取出 ParsedCommand 对应分支、调对应 handler"的方式统一分派两条命令；
 * 加下划线前缀是因为 tsconfig 开了 noUnusedParameters，一个签名上需要、但函数体内
 * 用不上的参数必须这样命名才不会被判定为"声明了但从未读取"。
 */
export async function handleList(
  _command: Extract<ParsedCommand, { readonly tag: 'list' }>,
  ports: Ports,
): Promise<CliResult> {
  const layoutOutcome = resolveStorageLayout(ports.env, ports.homeDir, ports.cwd);
  if (layoutOutcome.tag === 'rejected') {
    return { tag: 'failed', error: layoutOutcome.error };
  }

  const readOutcome = await loadWatchlist(ports.fileIo, layoutOutcome.layout.filePath);

  switch (readOutcome.tag) {
    case 'absent':
      // 清单存储不存在 == 空清单：以成功退出码结束，且这一步绝不创建任何文件（FR-013 / US2 场景 1）。
      return { tag: 'ok', payload: { tag: 'listed', repos: [] } };

    case 'failed':
      // 0 字节 → 损坏（退出码 3）；权限不足 → io-failure（退出码 4）；
      // 版本不受支持 → 退出码 5。三者在 ReadOutcome.failed 里已经是结构化的 AppError，原样透出即可。
      return { tag: 'failed', error: readOutcome.error };

    case 'loaded': {
      // repos: []（曾添加后被清空）与上面的 absent 分支在这里刻意走到同一种结果：
      // toTrackedRepos 对空数组自然 map 成空数组，sortByCanonical 对空数组排序后仍是空数组，
      // 不需要为它专门写一条特例分支——US2 场景 2 要求这两种磁盘状态对用户的可见行为完全一致，
      // 这里的"不特殊处理"正是达成一致的方式，不是漏掉了分支。
      const tracked = toTrackedRepos(readOutcome.watchlist);
      // 排序委托给 sortByCanonical（FR-023）：确定顺序的比较规则只允许存在于那一处，
      // 本文件不重复实现比较逻辑，避免将来两处规则（例如码元序 vs localeCompare）各自改动后走散。
      const sorted = sortByCanonical(tracked);
      return { tag: 'ok', payload: { tag: 'listed', repos: sorted } };
    }
  }
}
