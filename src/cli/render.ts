import type { CommandPayload } from './run.js';
import type { AppError, CorruptReason, IoOperation } from '../domain/errors.js';
import type { TrackedRepo } from '../domain/tracked-repo.js';

/**
 * 本文件只负责把结果"翻译"成字符串，不调用 process.stdout / console.* 等任何输出 API。
 * 这样"渲染出的内容对不对"（本文件的纯函数单测）与"写到了哪条流、是否真的只在
 * 成功时才写"（runCli 的集成测试）可以分开验证——FR-021 / FR-026 的输出纪律落在
 * runCli 里，这里只产字符串，调用方自己决定用 writeOut 还是 writeErr。
 */

/**
 * 三个渲染函数共用的结尾纪律：返回值恰好以一个 '\n' 结尾，行间用 '\n' 分隔，末尾不留空行。
 * 调用方可以把返回值直接整段写进流，不必再自行拼接换行——"渲染结果先拼成完整字符串、
 * 确认成功后一次写出"的纪律不会因为"换行到底归谁加"这件小事出现缝隙。
 */
function joinLines(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

/**
 * listed 分支按 repos.length 再分流：空清单与非空清单的文案要素完全不同（FR-022），
 * 但两者在 CommandPayload 里共用同一个 tag，所以分流逻辑收在这个分支内部，
 * 不在上层另开一个"是否为空"的判别字段——那会把一个已经穷尽的三态联合拆成四态。
 */
function renderListed(repos: readonly TrackedRepo[]): string {
  if (repos.length === 0) {
    return joinLines(['尚无追踪仓库。用 `ghwatch add <owner/repo>` 添加第一个。']);
  }

  // 本函数不排序：顺序由调用方（handleList 调过 sortByCanonical 之后）决定，
  // 这里按收到的顺序原样输出。重复排序不仅多余，一旦两处排序规则将来不同步，
  // 还会出现"明明调了 sortByCanonical，结果却不是那个顺序"的诡异 bug。
  //
  // 对齐只是美观：用本批最长展示名的长度做 padEnd，不追求字符宽度意义上的精确对齐——
  // 展示名含中日韩字符时等宽对齐本就不可靠，为它引入复杂的显示宽度计算不值得。
  const width = repos.reduce((max, repo) => Math.max(max, repo.display.length), 0);
  const lines = [
    `共 ${String(repos.length)} 个追踪中的仓库：`,
    ...repos.map((repo) => `  ${repo.display.padEnd(width)}  ${repo.addedAt}`),
  ];
  return joinLines(lines);
}

/**
 * CommandPayload 的三个 tag 用 switch 一次性穷尽，不用 if-else 链：
 * 这样将来新增第四种成功结果时，switch-exhaustiveness-check 会在这里直接爆红，
 * 不必依赖人工记得"新增分支时记得改渲染层"。
 */
export function renderHuman(payload: CommandPayload): string {
  switch (payload.tag) {
    case 'added':
      return joinLines([`已加入追踪：${payload.repo.display}`]);
    case 'already-tracked':
      // payload.repo 是清单里已有的那条记录（见 domain/add.ts 的
      // AddDecision.already-tracked），回放的 addedAt 是原有添加时间，
      // 不是本次调用的当前时间（FR-009）——这里绝不能重新取一次时钟。
      return joinLines([`已在追踪中：${payload.repo.display}（添加于 ${payload.repo.addedAt}）`]);
    case 'listed':
      return renderListed(payload.repos);
  }
}

/**
 * 线上 JSON 里 repo 对象的字段集合（contracts/cli-contract.md §5）。
 * 单独声明一个类型而不是直接甩一个 Record<string, unknown>——后者带索引签名，
 * 会被 noPropertyAccessFromIndexSignature 盯上，往后任何读取都要写成
 * obj['canonical']；这里给出的是一个普通对象类型，没有那层麻烦。
 */
type JsonRepo = {
  readonly canonical: TrackedRepo['canonical'];
  readonly display: TrackedRepo['display'];
  readonly addedAt: TrackedRepo['addedAt'];
};

/**
 * TrackedRepo → 线上 repo 对象，逐字段显式构造（canonical / display / addedAt，
 * 严格按这个顺序），不用 `{ ...repo }` 展开。
 * 理由：线上 JSON 是对外契约，TrackedRepo 是内部领域模型——data-model.md §1
 * 已经点名第二轮会往 TrackedRepo 加同步状态、远端快照这类字段。如果这里展开
 * 整个 repo，新字段会在没有人做任何决定的情况下自动出现在用户脚本解析的
 * 输出里；逐字段枚举迫使"要不要把某个新字段放进线上契约"变成一次必须有人
 * 主动改这段代码才会发生的决定，而不是展开运算符的副作用。
 */
function toJsonRepo(repo: TrackedRepo): JsonRepo {
  return {
    canonical: repo.canonical,
    display: repo.display,
    addedAt: repo.addedAt,
  };
}

/**
 * 机器可读输出的唯一入口（contracts/cli-contract.md §5）。switch 覆盖
 * CommandPayload 的三个 tag，理由与 renderHuman 相同：switch-exhaustiveness-check
 * 保证将来新增第四种成功结果时这里直接编译报红，不依赖人工记得同步改两处渲染。
 *
 * 只处理成功载荷，不接受 AppError：FR-021 要求一切诊断走 stderr，US3 场景 3
 * 要求机器可读模式下 stdout 不产生半截不可解析的内容——两条合起来，失败时
 * stdout 唯一合法的输出是什么都不输出。调用方只会在 CliResult.tag === 'ok'
 * 时才调用这里，所以本函数没有、也不该有渲染错误的分支。
 *
 * 内部 tag → 线上 result 的改名只发生在这一处 switch 里：宪法原则 III 要求
 * 内部可辨识联合统一用 tag 作判别字段，方便 review 时按同一约定扫描所有
 * 状态机；线上契约面向写脚本的人，`result` 比 `tag` 更望文生义。两边各自对
 * 各自的读者最优，这里是唯一的桥接点。如果将来有人想"统一命名省掉这次转换"，
 * 代价是让内部建模被外部契约的措辞牵着走，或者让外部契约背上一个只有看过
 * 本仓库宪法才看得懂的字段名——这一行转换比那两个代价都便宜，不要省。
 *
 * 'listed' 的空清单与非空清单共用这一条路径，不单独开分支：FR-024 / SC-005
 * 要求两者顶层键集合完全一致（都只有 "repos" 这一个键）。`repos.map` 在空
 * 数组上天然产出 []，如果在这里为"空"另写一条分支，反而会制造"顶层键集合
 * 可能跟非空情形不一样"的风险——这正是 FR-024 想堵住的事。
 */
export function renderJson(payload: CommandPayload): string {
  switch (payload.tag) {
    case 'added':
      return `${JSON.stringify({ result: 'added', repo: toJsonRepo(payload.repo) }, null, 2)}\n`;
    case 'already-tracked':
      return `${JSON.stringify({ result: 'already-tracked', repo: toJsonRepo(payload.repo) }, null, 2)}\n`;
    case 'listed':
      return `${JSON.stringify({ repos: payload.repos.map(toJsonRepo) }, null, 2)}\n`;
  }
}

// AppError 各分支的字段派生自 errors.ts 本身而不是在本文件重复手写一遍，
// 避免两处字段定义走样（比如 errors.ts 加了新字段，本文件却毫无察觉地漏用）。
type InvalidInputError = Extract<AppError, { readonly tag: 'invalid-input' }>;
type VersionUnsupportedError = Extract<AppError, { readonly tag: 'watchlist-version-unsupported' }>;
type IoFailureError = Extract<AppError, { readonly tag: 'io-failure' }>;

/**
 * invalid-input 这个 tag 由两个源头共用：parseArgv 的参数级拒绝（子命令缺失/不认识、
 * 位置参数数量不对、未知选项）与 parseRepoInput 的标识格式拒绝。渲染层只看得到 tag，
 * 看不到来源，所以开头用一句通用的"输入不合法"，不用"标识形式非法"这类偏向单一来源的
 * 措辞——否则"没有子命令"这类场景会被报成一句不相关的"标识形式非法"。
 * expected / received / hint 三个字段必须全部出现（FR-007）：hint 是针对具体原因的提示，
 * 只用 expected/received 两个字段会丢掉这条提示，等于把 FR-007 的一半实现又拆掉了。
 */
function renderInvalidInput(error: InvalidInputError): string {
  return `输入不合法：期望 ${error.expected}，实际收到 ${error.received}。${error.hint}`;
}

/**
 * watchlist-corrupt 按 reason.tag 再穷尽分流为三条路径：三种原因对"用户下一步该做什么"
 * 的指引完全不同，不能揉成一句笼统的"清单损坏"就把 reason 丢掉。
 */
function renderCorrupt(path: string, reason: CorruptReason): readonly string[] {
  switch (reason.tag) {
    case 'empty-file':
      // 特意点出"0 字节"，不走进 invalid-json 分支报一句含糊的 JSON 语法错误：
      // 0 字节文件大概率是写入中断残留，独立提示才能让用户看懂发生了什么（research.md R-08）。
      return [`清单已损坏：${path} 是 0 字节文件（空文件不等同于空清单）`];
    case 'invalid-json':
      return [`清单已损坏：${path} 包含无法解析的 JSON（${reason.message}）`];
    case 'shape-mismatch':
      // issues 是用户唯一的定位线索（SC-003），逐条列出，不能只报一句"形状不符"就把它们丢掉。
      return [`清单已损坏：${path} 记录形状不符：`, ...reason.issues.map((issue) => `  - ${issue}`)];
  }
}

/**
 * ⚠ 本分支文案禁止出现"损坏"字样（FR-030 硬性）：版本不受支持时文件本身是完好的，
 * 只是比当前工具新；报成"损坏"会诱导用户以为文件坏了、进而删掉自己的数据。
 * 这是它与 watchlist-corrupt 分支之间刻意保持的唯一关键措辞差异，不是疏漏。
 */
function renderVersionUnsupported(error: VersionUnsupportedError): string {
  const supportedText = error.supported.map((version) => String(version)).join('、');
  return `清单版本不受支持：${error.path} 标记为版本 ${String(error.found)}，本版本支持 ${supportedText}。请升级 ghwatch。`;
}

/**
 * operation 是写入编排内部的步骤名（英文术语），直接展示给用户只会造成困惑——
 * 用 switch 逐一翻译成中文说法。这样 IoOperation 将来新增成员时
 * switch-exhaustiveness-check 会在这里直接爆红，提醒补一条译文，而不是静默漏译。
 */
function translateIoOperation(operation: IoOperation): string {
  switch (operation) {
    case 'read':
      return '读取';
    case 'create-dir':
      return '创建目录';
    case 'write-temp':
      return '写入临时文件';
    case 'commit-rename':
      return '提交改名';
    case 'cleanup-temp':
      return '清理临时文件';
  }
}

function renderIoFailure(error: IoFailureError): string {
  return `无法写入：${error.path} ${translateIoOperation(error.operation)}失败（${error.code}）`;
}

/**
 * AppError 的五个 tag 用 switch 一次性穷尽，理由与 renderHuman 相同：将来新增错误分支时
 * 要在这里直接爆红，而不是悄悄复用某个不相关的诊断文案。
 * 任何分支都不输出调用栈（FR-018）——AppError 本身就是结构化字段的联合类型，
 * 不携带原始异常对象或堆栈信息，所以这里没有"不小心带出栈"的风险。
 */
export function renderDiagnostic(error: AppError): string {
  switch (error.tag) {
    case 'invalid-input':
      return joinLines([renderInvalidInput(error)]);
    case 'watchlist-corrupt':
      return joinLines(renderCorrupt(error.path, error.reason));
    case 'watchlist-version-unsupported':
      return joinLines([renderVersionUnsupported(error)]);
    case 'io-failure':
      return joinLines([renderIoFailure(error)]);
    case 'internal':
      return joinLines([`未预期的内部错误：${error.detail}`]);
  }
}
