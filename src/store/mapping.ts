import { CURRENT_WATCHLIST_VERSION } from './schema.js';
import type { StoredRepo, StoredWatchlist } from './schema.js';
import type { TrackedRepo } from '../domain/tracked-repo.js';

/**
 * ★ review 重点文件（data-model.md §4）：unknownFields 的保留与还原、以及
 * Stored ↔ Tracked 的字段对应，全部只允许发生在本文件。
 *
 * TrackedRepo（领域模型）与 StoredRepo（磁盘形状）是两个独立声明的类型，中间只靠
 * 本文件这几个显式函数转换，不允许在别处把一个结构兼容地当成另一个用（宪法原则 IV）。
 * 这不是多余的一层：把转换收拢到一处，意味着"磁盘格式变了"这件事只会在本文件
 * 爆红一次（比如 StoredRepo 将来加一个新的必填字段，toTrackedRepo / toStoredRepo
 * 立刻编译不过，逼着这里显式决定怎么处理），而不是在业务逻辑深处的某处
 * 悄悄把一个字段变成 undefined，等运行时才暴露。
 *
 * unknownFields 之所以是 StoredRepo / StoredWatchlist 上一个**有名字的字段**，
 * 而不是靠 z.looseObject()/.passthrough() 让多余键隐式原样透传：后者的"保留"
 * 依赖"中间没人重建过这个对象"这个脆弱前提，任何一次浅拷贝式改写都会把它
 * 悄悄丢掉，且编译器毫无反应。把它变成一个显式字段后，"丢弃未知字段"就必须是
 * 代码里一个看得见的决定——构造返回对象时**不写**这个字段的来源，而不是
 * "凑巧没有任何代码去保留它"。toTrackedRepo 就是这个决定被做出的地方。
 */

/**
 * StoredRepo → TrackedRepo：逐字段显式映射三个领域字段，**有意**丢掉 unknownFields。
 *
 * 丢弃是有意的，不是遗漏：unknownFields 记录的是"这份磁盘记录里还有哪些本工具
 * 不认识的键"，这是持久化层对向后兼容性的义务（FR-016），不是业务事实——
 * TrackedRepo 要回答的只是"这是哪个仓库、何时加入"。让 unknownFields 漏进领域
 * 模型，等于把一个存储层细节悄悄升级成业务概念，后续所有消费 TrackedRepo 的代码
 * （排序、判重、渲染）都要被迫考虑一个它们本不该关心的字段。
 *
 * 不用 `{ ...stored }` 展开再丢字段：展开会先把 unknownFields 带进结果对象，
 * 往后任何一次重构都可能忘了把它删掉。逐字段构造让"领域模型里没有
 * unknownFields"这件事从写法上就不可能出错，不依赖"记得删掉"这个脆弱前提。
 */
export function toTrackedRepo(stored: StoredRepo): TrackedRepo {
  return {
    canonical: stored.canonical,
    display: stored.display,
    addedAt: stored.addedAt,
  };
}

/**
 * TrackedRepo → StoredRepo：逐字段映射，unknownFields 置**空对象 `{}`** 而非 `undefined`。
 *
 * 一条刚从领域模型造出来的新记录，在定义上不可能带有"磁盘上本工具不认识的字段"——
 * 它根本没有经过磁盘。用空对象表达"没有"，而不是让字段缺席：StoredRepo.unknownFields
 * 的类型签名里这个字段不是可选的（没写成 `unknownFields?: ...`），它是一个
 * **始终存在**的字段，取值可能恰好是空对象。于是序列化那一侧（schema.ts 的
 * serializeWatchlist / repoToPlainObject）可以直接对它做 `...repo.unknownFields`
 * 展开，不需要先判断这个字段是否存在——"字段始终存在、取值可能为空"比
 * "字段可能不存在"少一种状态，这正是没有把它写成可选字段的理由。
 */
export function toStoredRepo(repo: TrackedRepo): StoredRepo {
  return {
    canonical: repo.canonical,
    display: repo.display,
    addedAt: repo.addedAt,
    unknownFields: {},
  };
}

/**
 * 逐条转换，**不排序**。顺序是呈现层的关切，交给调用方决定（list 命令经
 * domain/tracked-repo.ts 的 sortByCanonical 排序）。存储层只负责"磁盘上有什么"，
 * 把排序顺手做掉会让本函数的职责从"转换形状"悄悄扩大成"转换形状 + 决定呈现顺序"，
 * 调用方若自己也排了一次，这里的排序就成了一次没人会注意到的冗余工作。
 */
export function toTrackedRepos(watchlist: StoredWatchlist): readonly TrackedRepo[] {
  return watchlist.repos.map(toTrackedRepo);
}

/**
 * 追加一条记录，返回一个新的 StoredWatchlist；**原样保留**其余记录与顶层的
 * unknownFields —— 这是 FR-016 真正落地的地方。
 *
 * 为什么不能写"重建"式的实现，比如对 watchlist.repos 的每个元素做
 * `{ ...r, 某字段: 新值 }` 式的浅拷贝、或者先 toTrackedRepo 再 toStoredRepo
 * 绕一圈：任何一次重建既有 StoredRepo 对象都会产出一个新对象，而只要重建逻辑
 * 没有显式搬运 unknownFields，它就在这一步悄悄消失——**TypeScript 不会报错**，
 * 因为新对象的形状依然满足 StoredRepo（任何值，包括一个全新的空对象，都能
 * 塞进 `Record<string, unknown>` 类型的字段）。这正是 research.md R-10 点名的
 * 风险：未知字段的保留依赖"中间没人重建过这个对象"，一旦有人改写就静默丢失，
 * 编译器对此毫无反应，review 时也不会有任何红色信号提醒。
 *
 * 所以这里对已有记录和顶层 unknownFields 都做**引用级复用**，不经过任何重建：
 * `watchlist.repos` 原样展开（里面每个元素仍是原对象，各自的 unknownFields 不变），
 * 只有新增的那一条经 toStoredRepo 构造；顶层 unknownFields 直接复用
 * `watchlist.unknownFields` 本身的引用，不重新组装。
 */
export function appendRepo(watchlist: StoredWatchlist, repo: TrackedRepo): StoredWatchlist {
  return {
    version: watchlist.version,
    repos: [...watchlist.repos, toStoredRepo(repo)],
    unknownFields: watchlist.unknownFields,
  };
}

/**
 * 空清单：version 取当前写入版本，repos 为空数组，unknownFields 为空对象——
 * 一份全新造出来的清单不可能带有"磁盘上本工具不认识的顶层字段"，理由与
 * toStoredRepo 里 unknownFields 置空对象一致（字段始终存在，取值恰好为空）。
 */
export function emptyWatchlist(): StoredWatchlist {
  return {
    version: CURRENT_WATCHLIST_VERSION,
    repos: [],
    unknownFields: {},
  };
}

/**
 * 从 source 中筛出键**不在** keys 集合里的键值对，**保持 source 的原始键顺序**——
 * `Object.entries` 返回的顺序就是对象的插入顺序，这是 contracts/watchlist-file.md §3
 * "未知键按读入原顺序追加在后"这条键序稳定要求的基础。纯函数：不改入参、不改 source，
 * 每次调用都返回一个新对象。
 *
 * 本函数按 data-model.md §4 的契约在此实现并导出：从一份已知是 Record<string, unknown>
 * 的扁平记录里剔除已知键、取得"剩下的未知部分"。schema.ts 的 parseWatchlist 在概念上
 * 正是这个操作的使用场景，但它没有反过来导入本函数——那会让本文件（需要从 schema.ts
 * 取 CURRENT_WATCHLIST_VERSION 这个运行时值）与 schema.ts 之间形成运行时循环导入，
 * 所以 schema.ts 选择内联一份等价逻辑（见该文件 extractUnknownFields 的注释）。
 * 本函数仍按契约留在此处、以 data-model.md §4 的签名为准，服务本文件内任何
 * 未来需要"从扁平记录里剔除已知键"的场景。
 *
 * source 的类型标注为 `Readonly<Record<string, unknown>>`（不是裸 unknown，也不是
 * 某个 loose 对象类型），这保证 `Object.entries(source)` 命中
 * `entries<T>(o: { [s: string]: T })` 这个重载、`T` 推成 `unknown`——不是 `any`，
 * 所以不会触发 no-unsafe-assignment（research.md R-10 的类型层理由）。
 *
 * keys 的类型标注为 `ReadonlySet<string>` 而不是更窄的字面量联合 Set：调用方若传入
 * 类似 `new Set(KNOWN_REPO_KEYS)`（`KNOWN_REPO_KEYS` 是 `as const` 数组）这样构造的
 * Set，其元素类型会被推成字面量联合（如 `'canonical' | 'display' | 'addedAt'`），
 * 而 `.has()` 的参数在该类型下只接受同一窄联合，传一个运行时才知道的宽 `string`
 * 会报类型不兼容——本仓库禁止用断言绕过。把参数签名直接收口成宽类型 `ReadonlySet<string>`，
 * 调用方需要显式标注局部变量类型（这是类型标注，不是断言）来把 Set 的类型放宽，
 * 换来 `.has()` 能接受任意 string。
 */
export function omitKeys(
  source: Readonly<Record<string, unknown>>,
  keys: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keys.has(key)) {
      result[key] = value;
    }
  }
  return result;
}
