# Phase 1 Data Model: 本地追踪清单管理

本文件是本轮的**类型契约**，也是 review 四步闭环第一步（「只看类型定义」）的阅读对象。
实现阶段不得擅自改动这里的导出签名；发现契约本身有矛盾要回报主会话，不要自行拍板。

所有相对导入在实际代码中都必须带 `.js` 后缀（ESM + `moduleResolution: nodenext`），
本文件的代码块为可读性省略了导入语句。

---

## 1. 为什么分成三组类型

| 层 | 类型 | 职责 | 谁可以依赖它 |
| --- | --- | --- | --- |
| 领域 | `TrackedRepo`、`RepoIdentity`、`CanonicalSlug`、`IsoTimestamp` | 业务含义上的"一个被追踪的仓库" | 所有层 |
| 持久化 | `StoredRepo`、`StoredWatchlist` | 磁盘上那份 JSON 的形状，**含未知字段** | 仅 `store/` |
| 接口 | `ParsedCommand`、`CommandPayload`、`CliResult`、`AppError` | 进程边界上的输入与结果 | 仅 `cli/` + `domain/errors` |

`TrackedRepo` 与 `StoredRepo` 是**两个独立声明的类型**，中间靠 `store/mapping.ts` 的显式函数转换。
这不是多余的一层：宪法原则 IV 要求外部数据形状与领域模型分离，目的是让「磁盘格式变了」
这件事在**映射函数一处爆红**，而不是在业务逻辑深处静默变成 `undefined`。
第二轮引入 `RemoteRepo` 时沿用同一模式，`RemoteRepo → TrackedRepo` 的映射也落在同一个文件。

两者的实质差别只有一处，但很关键：**`StoredRepo` 带 `unknownFields`，`TrackedRepo` 不带**。
未知字段是持久化层的兼容性义务（FR-016），不是业务信息，不应该漏进领域模型。

---

## 2. 名义类型（branded types）

```ts
// src/domain/slug.ts

/**
 * 两条段规则的正则源共用一份常量，只在大小写敏感性上分叉：
 * 规范形式要求已小写（不给 i 标志），展示名允许原始大小写（给 i 标志）。
 *
 * 共用 source 是为了避免两处正则将来失同步；但**必须分成两组 schema**，
 * 因为 canonical 与 display 是两个独立字段，各自都要能单独成立 ——
 * 不得用"另一个过了所以这个也过"的推断代替校验（见 research.md R-13）。
 */
const OWNER_SEGMENT_SOURCE = '^[a-z0-9](?:-?[a-z0-9])*$';
const REPO_SEGMENT_SOURCE = '^[a-z0-9._-]+$';

/** 不得以 `.` 开头，连带排除 `.` 与 `..`（FR-006） */
function notDotPrefixed(s: string): boolean {
  return !s.startsWith('.');
}

// ── 规范形式的段：要求已小写 ──
const CanonicalOwnerSchema = z
  .string()
  .min(1, 'owner 不能为空')
  .max(39, 'owner 超过 GitHub 上限（39 字符）')
  .regex(new RegExp(OWNER_SEGMENT_SOURCE), 'owner 只能含小写字母、数字与单个连字符');

const CanonicalRepoSchema = z
  .string()
  .min(1, 'repo 不能为空')
  .max(100, 'repo 超过 GitHub 上限（100 字符）')
  .regex(new RegExp(REPO_SEGMENT_SOURCE), 'repo 只能含小写字母、数字与 . _ - 三种符号')
  .refine(notDotPrefixed, 'repo 名不能以 . 开头（含 . 与 ..）');

// ── 展示名的段：同一组规则，允许原始大小写 ──
const DisplayOwnerSchema = z
  .string()
  .min(1, 'owner 不能为空')
  .max(39, 'owner 超过 GitHub 上限（39 字符）')
  .regex(new RegExp(OWNER_SEGMENT_SOURCE, 'i'), 'owner 只能含字母、数字与单个连字符');

const DisplayRepoSchema = z
  .string()
  .min(1, 'repo 不能为空')
  .max(100, 'repo 超过 GitHub 上限（100 字符）')
  .regex(new RegExp(REPO_SEGMENT_SOURCE, 'i'), 'repo 只能含字母、数字与 . _ - 三种符号')
  .refine(notDotPrefixed, 'repo 名不能以 . 开头（含 . 与 ..）');

/**
 * 规范标识的唯一构造通道：字符串进、branded 字符串出，全程零断言。
 * 用 z.tuple([owner, repo]) 而不是一条大正则，是为了让"斜杠数量不对"
 * 与"某一段字符非法"产生两种不同的报错信息 —— 前者命中元组长度，后者命中段内规则。
 */
export const CanonicalSlugSchema = z
  .string()
  .transform((s) => s.split('/'))
  .pipe(z.tuple([CanonicalOwnerSchema, CanonicalRepoSchema]))
  .transform(([owner, repo]) => `${owner}/${repo}`)
  .pipe(z.string().brand<'CanonicalSlug'>());

export type CanonicalSlug = z.infer<typeof CanonicalSlugSchema>;

/**
 * 展示名：**结构上独立**的校验通道 —— 自己的分段 schema、自己的元组，
 * 不委托给 CanonicalSlugSchema。输出是普通 string 而非 branded：
 * 展示名不是名义类型，它只是一个用于呈现的字符串，没有同一性语义。
 */
export const DisplaySlugSchema = z
  .string()
  .transform((s) => s.split('/'))
  .pipe(z.tuple([DisplayOwnerSchema, DisplayRepoSchema]))
  .transform(([owner, repo]) => `${owner}/${repo}`);
```

`CanonicalSlugSchema` 只接受**已经小写化**的输入——小写是它的不变量之一。
`DisplaySlugSchema` 接受原始大小写，两者互不依赖。

```ts
// src/domain/time.ts

/**
 * 时间戳保持 ISO 字符串而不转 Date：转 Date 再写回必经 toISOString()，
 * 会把 "…T10:00:00Z" 规范化成 "…T10:00:00.000Z" —— 那是对用户文件的静默改写（research.md R-09）。
 * z.iso.datetime() 默认只接受 Z 结尾、不接受 +08:00 偏移；本工具是唯一写入方，
 * 收紧到 Z 可以让"手工编辑过的时间戳"在形状闸门就被拦住，而不是悄悄进入领域模型。
 */
export const IsoTimestampSchema = z.iso.datetime().brand<'IsoTimestamp'>();

export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;
```

> **零断言要点**：`CanonicalSlug` 与 `IsoTimestamp` 都只能从 `parse()` / `safeParse()`
> 的返回值得到。代码里任何地方想"手造"一个都做不到——`s as CanonicalSlug` 会被
> `consistent-type-assertions: 'never'` 拦死，而这正是用 `.brand()` 而非手写品牌接口的理由。

---

## 3. 领域模型

```ts
// src/domain/tracked-repo.ts

/** 校验通过的用户输入：同一个仓库的两种写法，规范形式判重、原始形式展示（FR-004 / FR-005） */
export type RepoIdentity = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
};

/** 清单里的一条记录（领域视角）。本轮不含任何来自 GitHub 的字段 —— 本轮不联网 */
export type TrackedRepo = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
  readonly addedAt: IsoTimestamp;
};

/**
 * 确定顺序：按规范标识升序。用 < / > 而非 localeCompare —— 后者依赖 locale，
 * 会让同一份清单在不同机器上排出不同结果，正是 FR-023 要防的事。
 * 比较的是 UTF-16 码元，与码位顺序在 BMP 外会分叉；但 FR-006 把取值域限制在 ASCII，
 * 两者在本项目上完全等价。将来若放宽字符集，这条前提要重新审（research.md R-05）。
 */
export function sortByCanonical(repos: readonly TrackedRepo[]): readonly TrackedRepo[];

/** 判重只看规范形式，大小写差异视为同一仓库（FR-004） */
export function findByCanonical(
  repos: readonly TrackedRepo[],
  canonical: CanonicalSlug,
): TrackedRepo | undefined;
```

### 添加决策（纯函数，无 IO）

```ts
// src/domain/add.ts

/** 幂等添加的两种结果必须可被调用方区分，不能都笼统报"成功"（FR-011） */
export type AddDecision =
  | { readonly tag: 'insert'; readonly repo: TrackedRepo }
  | { readonly tag: 'already-tracked'; readonly existing: TrackedRepo };

/**
 * now 由调用方传入而不是函数内部取时钟：既满足 FR-010，也让 addedAt 在测试中可断言。
 * 命中已有记录时返回 existing 原件 —— FR-009 要求不得刷新其添加时间，
 * 所以这里绝不能用 now 重建一个 TrackedRepo。
 *
 * ⚠ 此签名经仓库所有者 review 后**明确保留**：`now` 与 `already-tracked` 分支同处一个
 * 函数签名内是已知的张力点（`now` 只应流进 `insert` 分支），不是疏漏。
 * 实现与后续重构**不得**以"收紧签名"为由把 `now` 拆出去或改成惰性回调。
 */
export function decideAdd(
  existing: readonly TrackedRepo[],
  candidate: RepoIdentity,
  now: IsoTimestamp,
): AddDecision;
```

### 输入规范化

```ts
// src/domain/slug.ts（续）

export type RepoInputOutcome =
  | { readonly tag: 'ok'; readonly identity: RepoIdentity }
  | { readonly tag: 'rejected'; readonly error: AppError };

// ⚠ 这条路径**不得**把 zod 的 issue message 转发给用户（research.md R-12）。
// 实测 CanonicalSlugSchema 对 'vercel' 的报错挂中文 locale 后是「数值过小：期望 array >=2 项」
// —— 中文了，但对刚敲错命令的人依然是天书。invalid-input 的三个字段一律自己写死中文：
//   expected: 'owner/repo（或 https://github.com/owner/repo）'
//   received: 原始输入（原样回显，含引号，便于看出首尾空白）
//   hint:     针对具体失败原因的一句话
// zod 在这条路径上只负责"通过 / 不通过"，不负责解释。

/**
 * 处理顺序固定：
 *   1) 去两端空白
 *   2) 若是 URL 则校验主机为 github.com 后抽出 path，去尾部 / 与 .git
 *   3) 过 DisplaySlugSchema 得 display（**独立校验，原样保留大小写**）
 *   4) 把 display 小写化后过 CanonicalSlugSchema 得 canonical（**独立校验**）
 *
 * 第 3 步与第 4 步是两次互不依赖的校验，缺一不可（research.md R-13）。
 * 不得省掉第 3 步、改用"canonical 过了所以 display 也合法"的推断 ——
 * 实测存在反例：开尔文符号 U+212A 小写后是 ASCII 的 'k'，
 * 于是推断式校验会放行一个含非 ASCII 同形字的展示名，而交叉比对
 * display.toLowerCase() === canonical 照样通过，缺口完全无声。
 */
export function parseRepoInput(raw: string): RepoInputOutcome;
```

| 输入 | 结果 |
| --- | --- |
| `vercel/next.js` | ok，canonical=`vercel/next.js`，display=`vercel/next.js` |
| `Vercel/Next.js` | ok，canonical=`vercel/next.js`，display=`Vercel/Next.js` |
| `"  vercel/next.js  "` | ok（去两端空白后，FR-002） |
| `https://github.com/vercel/next.js` | ok（含尾部 `/`、`.git` 后缀亦可，FR-003） |
| `https://gitlab.com/a/b` | rejected（非 github.com 主机，FR-003） |
| `vercel` / `vercel/` / `/next.js` / `a/b/c` | rejected（元组长度或段为空，FR-001） |
| `""` / `"   "` | rejected |
| 含空格、`~`、`:`、`?` 的名称 | rejected（段内正则，FR-006） |
| owner > 39 或 repo > 100 字符 | rejected（FR-006） |
| `-bad/x`、`bad-/x`、`a--b/x` | rejected（owner 段连字符规则：不得首尾、不得连续，FR-006） |
| `owner/.github`、`owner/.`、`owner/..` | rejected（FR-006 的 `.` 开头规则，**与真实 GitHub 语义的已知偏差；所有者已裁决维持拒绝，见 spec.md Assumptions**） |

---

## 4. 持久化模型

磁盘格式见 [contracts/watchlist-file.md](./contracts/watchlist-file.md)。

```ts
// src/store/schema.ts

export const CURRENT_WATCHLIST_VERSION = 1;
export const SUPPORTED_WATCHLIST_VERSIONS = [1] as const;

/** 已知键集合 —— 未知字段提取与序列化键序都以它为准，是单一事实来源 */
export const KNOWN_REPO_KEYS = ['canonical', 'display', 'addedAt'] as const;
export const KNOWN_WATCHLIST_KEYS = ['version', 'repos'] as const;

/** 磁盘记录。unknownFields 是显式的兼容性义务字段，不是实现细节（FR-016 / research.md R-10） */
export type StoredRepo = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
  readonly addedAt: IsoTimestamp;
  readonly unknownFields: Readonly<Record<string, unknown>>;
};

export type StoredWatchlist = {
  readonly version: number;
  readonly repos: readonly StoredRepo[];
  readonly unknownFields: Readonly<Record<string, unknown>>;
};
```

### 两遍解析：先拿 record，再校验已知字段

```ts
/**
 * 第一遍：确认是对象并拿到 Record<string, unknown> —— 未知字段就从这里提取。
 *
 * 不额外加挡数组的 refine：实测 z.record 自己就拒掉 []、[1,2]、标量与 null，
 * 只接受普通对象，已经覆盖 FR-015 的"顶层不是预期类型"。再加一层是冗余检查，
 * 在本仓库里会变成误导性信号 —— reviewer 会花时间猜它为什么存在。
 */
const AnyRecordSchema = z.record(z.string(), z.unknown());

/**
 * 第二遍：只校验已知字段。z.object 默认 strip，所以输出里不会混进未知键。
 * canonical 与 display 在磁盘上是两个独立字段，各自过自己的 schema（§2），
 * 校验通过后还要交叉比对 display.toLowerCase() === canonical ——
 * 三道检查各自拦不同的篡改方式，缺一不可。
 */
const KnownRepoFieldsSchema = z.object({
  canonical: CanonicalSlugSchema,
  display: DisplaySlugSchema,
  addedAt: IsoTimestampSchema,
});
```

> **为什么不用 `z.looseObject`**：它确实能原样透传多余键，但那样一来"保留"依赖的是
> 「中间没人重建过这个对象」这个脆弱前提——一次 `{ ...r, addedAt: x }` 就会把未知字段
> 悄悄丢掉，而编译器完全不会报错。两遍解析把未知字段变成一个**有名字的字段**，
> 丢弃它就必须显式地不写它。顺带也绕开了"zod 的 loose 输出类型到底有没有索引签名"
> 这个会影响 `Object.entries` 重载选择的细节（research.md R-10）。
>
> `.passthrough()` 更是直接禁用：zod 4 已标 `@deprecated`，而 `strictTypeChecked`
> 含 `no-deprecated`，写了就是 lint 红（research.md R-01）。

### 解析结果：三分支联合

```ts
export type WatchlistParseOutcome =
  | { readonly tag: 'ok'; readonly watchlist: StoredWatchlist }
  | { readonly tag: 'corrupt'; readonly reason: CorruptReason }
  | { readonly tag: 'version-unsupported'; readonly found: number };

/**
 * 校验顺序不可调换（research.md R-07）：
 *   1) AnyRecordSchema      —— 不是对象 → corrupt(shape-mismatch)
 *   2) 版本闸门              —— version 缺失/非整数 → corrupt；整数但不在支持集 → version-unsupported
 *   3) repos 数组与逐条记录   —— 任一条不合格 → corrupt(shape-mismatch)，issues 里带上出错下标
 *   4) 每条记录交叉校验       —— display.toLowerCase() !== canonical → corrupt
 *
 * 第 2 步必须排在第 3 步之前：否则一个"版本号为 2、形状也随之改变"的将来格式
 * 会被报成"清单损坏"，而那正是 clarify 第 1 问要避免的误导 —— 文件完好，只是比工具新。
 *
 * 第 2 步里 version 必须解成 z.number().int()，不能用 z.literal(1)：
 * 用字面量会让"是否受支持"退化成 schema 失败（即损坏语义，违反 FR-030），
 * 而且后续的 includes 判断会被 no-unnecessary-condition 判为恒假而报 lint 错。
 */
export function parseWatchlist(raw: unknown): WatchlistParseOutcome;

/** 序列化：已知键按固定顺序在前，未知键按读入原顺序追加在后，保证反复读写不产生键序抖动 */
export function serializeWatchlist(watchlist: StoredWatchlist): string;
```

### 映射与未知字段

```ts
// src/store/mapping.ts
// ★ review 重点文件：未知字段的保留与还原、以及 Stored ↔ Tracked 的字段对应，全部只发生在这里

export function toTrackedRepo(stored: StoredRepo): TrackedRepo;

/** 新记录没有未知字段，unknownFields 置空对象而非 undefined —— 字段始终存在，少一种状态 */
export function toStoredRepo(repo: TrackedRepo): StoredRepo;

export function toTrackedRepos(watchlist: StoredWatchlist): readonly TrackedRepo[];

/** 追加一条记录，并原样保留顶层与其余记录的 unknownFields */
export function appendRepo(watchlist: StoredWatchlist, repo: TrackedRepo): StoredWatchlist;

/** 空清单：version 取当前版本，repos 为空数组，unknownFields 为空对象 */
export function emptyWatchlist(): StoredWatchlist;

export function omitKeys(
  source: Readonly<Record<string, unknown>>,
  keys: ReadonlySet<string>,
): Readonly<Record<string, unknown>>;
```

---

## 5. 错误模型

```ts
// src/domain/errors.ts

export type CorruptReason =
  | { readonly tag: 'empty-file' }
  | { readonly tag: 'invalid-json'; readonly message: string }
  | { readonly tag: 'shape-mismatch'; readonly issues: readonly string[] };

export type IoOperation =
  | 'read'
  | 'create-dir'
  | 'write-temp'
  | 'commit-rename'
  | 'cleanup-temp';

/**
 * 一切失败都是这个联合的成员，没有裸 Error、没有 string、没有抛到顶层的异常（FR-018）。
 * 字段设计都是为了 SC-003：用户只凭一行输出就要能定位问题，所以路径、期望、实际收到什么
 * 必须是结构化字段，而不是拼进一个 message 里。
 */
export type AppError =
  | { readonly tag: 'invalid-input'; readonly expected: string; readonly received: string; readonly hint: string }
  | { readonly tag: 'watchlist-corrupt'; readonly path: string; readonly reason: CorruptReason }
  | {
      readonly tag: 'watchlist-version-unsupported';
      readonly path: string;
      readonly found: number;
      readonly supported: readonly number[];
    }
  | {
      readonly tag: 'io-failure';
      readonly path: string;
      readonly operation: IoOperation;
      readonly code: string;
      readonly message: string;
    }
  | { readonly tag: 'internal'; readonly detail: string };
```

### 异常收窄的唯一出口

```ts
// src/domain/errors.ts（续）

const ErrnoLikeSchema = z.object({ code: z.string(), message: z.string() });

export type NarrowedThrown =
  | { readonly tag: 'errno'; readonly code: string; readonly message: string }
  | { readonly tag: 'opaque'; readonly text: string };

/**
 * 全仓库所有 catch 块的唯一出口。catch (e) 里 e 是 unknown，宪法禁止直取 e.message，
 * 这里用 zod 收窄而不是 instanceof 链 —— 收窄逻辑集中一处，review 只需看这一个函数。
 * 收不出 errno 形状时落到 opaque 分支，仍然带上可读文本，绝不丢弃信息、绝不空 catch。
 */
export function narrowThrown(e: unknown): NarrowedThrown;
```

### 退出码映射

```ts
// src/cli/exit-code.ts

export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * FR-027 的唯一实现点。用 switch over tag，由 switch-exhaustiveness-check 保证
 * 将来新增错误分支时这里必然爆红 —— 不会出现"新错误静默复用了别人的退出码"。
 */
export function exitCodeOf(result: CliResult): ExitCode;
```

| `AppError.tag` | 退出码 | FR |
| --- | --- | --- |
| （成功，`CliResult.tag === 'ok'`） | 0 | FR-027 |
| `internal` | 1 | FR-027 |
| `invalid-input` | 2 | FR-007 / FR-029 |
| `watchlist-corrupt` | 3 | FR-014 / FR-015 |
| `io-failure` | 4 | FR-020 |
| `watchlist-version-unsupported` | 5 | FR-030 |

---

## 6. 进程边界类型

```ts
// src/cli/parse-args.ts

export type ParsedCommand =
  | { readonly tag: 'add'; readonly input: string; readonly json: boolean }
  | { readonly tag: 'list'; readonly json: boolean };

export type ParseArgvOutcome =
  | { readonly tag: 'ok'; readonly command: ParsedCommand }
  | { readonly tag: 'rejected'; readonly error: AppError };

/**
 * 包装 node:util 的 parseArgs（strict: true, allowPositionals: true,
 * options: { json: { type: 'boolean' } }）。strict 模式下未知选项会**抛错**，
 * 所以整段包在 try/catch 里，catch 走 narrowThrown 后统一映射为 invalid-input（research.md R-06）。
 *
 * 另外三类拒绝：没有子命令、子命令不是 add/list、add 的位置参数不是恰好一个。
 */
export function parseArgv(argv: readonly string[]): ParseArgvOutcome;
```

```ts
// src/cli/run.ts

/** 命令成功时的载荷。三种成功结果互斥，add 的两种结果在类型层面就是两个分支（FR-011） */
export type CommandPayload =
  | { readonly tag: 'added'; readonly repo: TrackedRepo }
  | { readonly tag: 'already-tracked'; readonly repo: TrackedRepo }
  | { readonly tag: 'listed'; readonly repos: readonly TrackedRepo[] };

export type CliResult =
  | { readonly tag: 'ok'; readonly payload: CommandPayload }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 全部可测逻辑的顶点。副作用只通过 ports 发生，所以集成测试能在真实临时目录上
 * 跑完整流程，同时注入固定时钟让 addedAt 可断言。
 *
 * 输出纪律（FR-026）：渲染结果先拼成完整字符串，**只有成功才写 stdout**；
 * 失败路径只写 stderr，stdout 保持一个字节都不输出 —— 避免机器可读模式下
 * 消费方拿到半截不可解析的内容。
 */
export function runCli(argv: readonly string[], ports: Ports): Promise<CliResult>;
```

```ts
// src/cli/render.ts
// 纯函数，只产字符串，不碰流 —— 这样"输出内容"与"输出到哪条流"可以分开测

export function renderHuman(payload: CommandPayload): string;
export function renderJson(payload: CommandPayload): string;
export function renderDiagnostic(error: AppError): string;
```

机器可读输出的线上格式见 [contracts/cli-contract.md](./contracts/cli-contract.md)。

---

## 7. 端口（依赖注入）

```ts
// src/ports.ts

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
```

### 存储路径解析

```ts
// src/store/paths.ts

export const STORAGE_ROOT_ENV = 'GHWATCH_ROOT';
export const DATA_DIR_NAME = '.ghwatch';
export const WATCHLIST_FILE_NAME = 'watchlist.json';

export type StorageLayout = {
  readonly rootDir: string;
  readonly dataDir: string;
  readonly filePath: string;
};

export type StorageLayoutOutcome =
  | { readonly tag: 'ok'; readonly layout: StorageLayout }
  | { readonly tag: 'rejected'; readonly error: AppError };

/**
 * 环境变量这条外部入口的运行时校验（宪法原则 IV / FR-017）。它和 argv、清单文件一样
 * 必须过 schema 才能进业务逻辑 —— 三条入口一视同仁，不给任何一条开"反正只是个字符串"的后门。
 *
 * 实测语义（zod 4.6.7）：trim 在 min 之前生效，所以 '' 与 '   ' 都落到 rejected；
 * '  C:/tmp  ' 解出的是去空白后的 'C:/tmp'。路径首尾空白一律视为用户笔误而非有意义的路径字符
 * —— Windows 上带尾随空格的路径本身就不合法，留着它只会换来一个更难懂的 ENOENT。
 */
export const StorageRootSchema = z.string().trim().min(1);

/**
 * 环境变量未设置 → 用 homeDir，**此路径不过 StorageRootSchema**：
 * 「未设置」与「设了一个非法值」是两件事，前者是默认行为，后者必须报错。
 * 已设置 → 一律过 StorageRootSchema；空串或纯空白 → **拒绝并报 invalid-input**，
 * 绝不静默回退到 homeDir（FR-029）：静默回退会让用户以为写进了隔离目录，
 * 实际污染了真实主目录，而且这种错误完全无声。
 *
 * 相对路径以 cwd 为基准解析（`path.resolve(cwd, root)`），cwd 由 Ports 传入而不是读
 * process.cwd() —— 后者是端口之外的隐式输入，会让这条分支的行为取决于测试进程当时在哪个目录。
 *
 * 注意 process.env 是索引签名类型，noPropertyAccessFromIndexSignature 下
 * 只能写 process.env['GHWATCH_ROOT']，不能写 process.env.GHWATCH_ROOT。
 * 这也正好把"未设置(undefined)"与"设为空串('')"两种状态摊在明面上 —— 它们的处理不同。
 */
export function resolveStorageLayout(
  env: EnvReader,
  homeDir: string,
  cwd: string,
): StorageLayoutOutcome;
```

### 读取与写入

```ts
// src/store/read.ts

export type ReadOutcome =
  | { readonly tag: 'loaded'; readonly watchlist: StoredWatchlist }
  | { readonly tag: 'absent' }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 'absent' 单独成一个分支而不是直接返回空清单：list 遇到它要输出"尚无追踪仓库"
 * 且**不得创建文件**（FR-013 / US2 场景 1），add 遇到它则要建目录建文件（FR-008）。
 * 两条命令的处理不同，所以这个区别必须留在类型里，由调用方穷尽分支决定。
 *
 * 判定顺序见 research.md R-08，不可调换。
 */
export function loadWatchlist(fileIo: FileIo, filePath: string): Promise<ReadOutcome>;
```

```ts
// src/store/write.ts

export type WriteOutcome =
  | { readonly tag: 'ok' }
  | { readonly tag: 'failed'; readonly error: AppError };

/**
 * 原子写入编排：ensureDir → prepare → commit，任一步失败都走 discard 清理临时文件
 * 并返回 io-failure。discard 自身再失败只记录、不覆盖原始错误 ——
 * 否则"为什么写失败"会被"清理也失败"盖掉，用户看到的是次要原因。
 */
export function saveWatchlist(
  fileIo: FileIo,
  layout: StorageLayout,
  watchlist: StoredWatchlist,
): Promise<WriteOutcome>;
```

---

## 8. 状态流转

本轮没有长生命周期的状态机（那是第二轮 `SyncState` 的事）。单次命令的流转是一条直线，
分支点全部是上面那几个联合类型：

```text
argv ──parseArgv──▶ ParsedCommand ─┬─ add ──┐
                   │                └─ list ─┤
                   └─ rejected ──▶ AppError  │
                                             ▼
                              resolveStorageLayout
                                   │        │
                              rejected      ok
                                   │        ▼
                                   │   loadWatchlist ──┬─ loaded
                                   │                   ├─ absent
                                   │                   └─ failed ──▶ AppError
                                   │                   │
                                   │        ┌──────────┴───────────┐
                                   │     [list]                 [add]
                                   │        │                      │
                                   │   sortByCanonical      decideAdd
                                   │        │                 │        │
                                   │        │            insert   already-tracked
                                   │        │                 │        │
                                   │        │          saveWatchlist   │（不写盘，FR-009）
                                   │        │            │      │      │
                                   │        │           ok   failed    │
                                   ▼        ▼            ▼      ▼      ▼
                                 ─────── CliResult ───────────────────────
                                              │
                                   renderHuman / renderJson / renderDiagnostic
                                              │
                                        exitCodeOf ──▶ process.exit
```

关键不变量：

1. **失败路径绝不写盘。** `already-tracked` 也不写盘（FR-009 / FR-012 / SC-007）。
2. **失败路径 stdout 零输出。** 诊断只走 stderr（FR-021 / FR-026）。
3. **`addedAt` 只在 `insert` 分支由传入的 `now` 产生一次。** 任何其他路径都不得触碰它。
4. **退出码只在 `exitCodeOf` 一处决定。** 其余代码不得出现字面量退出码。

---

## 9. 需求覆盖对照

| FR | 落点 |
| --- | --- |
| FR-001 / FR-006 | `Canonical*` / `Display*` 四个段 schema、`z.tuple` 长度约束 |
| FR-002 / FR-003 | `parseRepoInput` 的前置规范化步骤 |
| FR-004 / FR-005 | `RepoIdentity`（canonical + display 两字段）、`findByCanonical` |
| FR-007 | `AppError.invalid-input` 的 `expected` / `received` / `hint` 三字段 |
| FR-008 | `FileIo.ensureDir` + `saveWatchlist` 编排 |
| FR-009 / FR-012 | `AddDecision.already-tracked` 返回 `existing` 原件，且不调 `saveWatchlist` |
| FR-010 | `decideAdd` 的 `now` 参数 |
| FR-011 | `CommandPayload` 的 `added` / `already-tracked` 两分支 + JSON 的 `result` 字段 |
| FR-013 | `ReadOutcome.absent` |
| FR-014 | `CorruptReason.empty-file` |
| FR-015 | `CorruptReason.shape-mismatch` + `AppError.watchlist-corrupt.path` |
| FR-016 | `StoredRepo.unknownFields` / `StoredWatchlist.unknownFields` + `mapping.ts` |
| FR-017 | 三条入口各有 schema：argv（`parseArgv` + `CanonicalSlugSchema` / `DisplaySlugSchema`）、清单文件（`AnyRecordSchema` → 版本闸门 → `KnownRepoFieldsSchema`）、环境变量（`StorageRootSchema`） |
| FR-018 | 全部结果为联合类型；`narrowThrown` 保证无异常穿透 |
| FR-019 | `FileIo` 的 prepare / commit / discard 三分 + `saveWatchlist` 清理路径 |
| FR-020 | `AppError.io-failure`（带 `operation` 便于定位哪一步） |
| FR-021 / FR-025 / FR-026 | `OutputSink` 双方法 + `runCli` 的"成功才写 stdout"纪律 |
| FR-022 | `renderHuman` 对 `listed` 空数组的分支 |
| FR-023 | `sortByCanonical` |
| FR-024 | `renderJson`（契约见 cli-contract.md） |
| FR-027 | `exitCodeOf` |
| FR-028 / FR-029 | `resolveStorageLayout` + `STORAGE_ROOT_ENV` + `StorageRootSchema`（相对路径以 `Ports.cwd` 为基准） |
| FR-030 | `WatchlistParseOutcome.version-unsupported` + 两阶段校验顺序 |
| FR-031 | `renderHuman` / `renderDiagnostic` 全中文；测试断言关键要素 |
