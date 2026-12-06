# Phase 0 Research: 本地追踪清单管理

本文件记录实现前已经**实地核对过**的技术事实与决策。
凡标注「已实测」的条目都来自本仓库 `node_modules` 里的真实类型定义或已安装版本号，
不是凭记忆写的——本仓库门禁极严，记错一个 API 名字就是一次 `npm run verify` 变红。

已安装版本（实测）：Node `v20.19.5`、TypeScript `6.0.3`、zod `4.6.7`、
vitest `4.1.12`、typescript-eslint `8.74.0`。

---

## R-01 `strictTypeChecked` 里有 `no-deprecated`，所以 zod 4 的旧写法会直接让门禁变红

**Decision**：以下 zod API **一律不得使用**，必须用右侧替代：

| 禁用（已被 zod 4 标记 `@deprecated`） | 必须改用 | 用途 |
| --- | --- | --- |
| `schema.passthrough()` | `z.looseObject({...})`（但本轮最终两者都不用，见 R-10） | 保留未知字段（FR-016） |
| `z.string().datetime()` | `z.iso.datetime()` | 校验 ISO 时间戳 |
| `error.format()` / `error.flatten()` | `z.treeifyError(err)` / `z.prettifyError(err)` | 渲染校验失败信息 |
| `z.infer` 之外的 `z.TypeOf` / `z.Infer` | `z.infer` / `z.output` | 类型推导 |

**Rationale**：实测
`node_modules/@typescript-eslint/eslint-plugin/dist/configs/flat/strict-type-checked.js:34`
含 `'@typescript-eslint/no-deprecated': 'error'`，而 `eslint.config.js` 启用了
`tseslint.configs.strictTypeChecked`。又因为 `linterOptions.noInlineConfig: true`
使 `eslint-disable` 注释整体失效，**本仓库没有任何逐行豁免通道**。
实测 `node_modules/zod/v4/classic/schemas.d.ts:494` 为
`/** @deprecated Use z.looseObject() or .loose() instead. */`，
`:164` 为 `/** @deprecated Use z.iso.datetime() instead. */`，
`errors.d.ts:7` 与 `:10` 把 `.format()` / `.flatten()` 都指向 `z.treeifyError()`。
用了这些写法，`npm run lint` 必然失败。

**Alternatives considered**：在 `eslint.config.js` 加 `files:` 作用域覆盖关掉 `no-deprecated`
——否决。宪法规定此类豁免须经仓库所有者批准，且这里根本没有正当理由：替代 API 一一对应，
改个名字的成本远低于削弱门禁。

**已实测放行**：`.refine()`、`.check()`、`.transform()`、`.pipe()`、`.brand<T>()`
均未被标记 deprecated（`schemas.d.ts:19/41/56`、`core.d.ts:23-39`），可放心使用。

---

## R-02 `JSON.parse()` 返回 `any`，必须显式接成 `unknown`

**Decision**：读取清单文件的唯一合法写法是

```ts
const raw: unknown = JSON.parse(text);   // 不是 const raw = JSON.parse(text)
```

随后把 `raw` 交给 zod。整个代码库里 `JSON.parse` 只允许出现在 `store/read.ts` 一处。

**Rationale**：`JSON.parse` 的 lib 签名返回 `any`。`strictTypeChecked` 的
`no-unsafe-assignment` / `no-unsafe-member-access` / `no-unsafe-argument` 会在
`any` 流入任何地方时报错——这组规则是宪法原则 IV 唯一可靠的机械执行点（`eslint.config.js`
的注释里写明了这一点）。而 `any → unknown` 的赋值是该规则明确允许的安全方向，
所以显式标注 `: unknown` 既过得了 lint，又把「这是未校验数据」写在了类型上。

**Alternatives considered**：写 `JSON.parse(text) as unknown` ——否决，
`consistent-type-assertions: 'never'` 禁止一切断言，这行根本编译不过。

---

## R-03 原子写入：同目录临时文件 + `fsync` + `rename` 覆盖

**Decision**：写入拆成三个各自可观察的步骤，由 `store/write.ts` 编排：

1. `prepare`：在**目标文件同一目录**下创建唯一命名的临时文件
   （`watchlist.json.<pid>.<counter>.tmp`），写入全部内容，`filehandle.sync()` 后关闭。
2. `commit`：`fs.rename(tmp, target)` —— 这一步是原子的，目标文件要么是旧内容要么是新内容。
3. `discard`：失败路径上删除临时文件；删除本身再失败也只记录、不覆盖原始错误。

**Rationale**：
- 临时文件必须与目标**同目录**，否则跨设备 `rename` 会退化成「复制 + 删除」，原子性当即失效。
- `sync()` 在 `rename` 之前调用，保证提交的是落盘内容而非页缓存里的半截数据。
- 这个三步划分不是为了好看，而是 FR-019 的可测性要求：测试只替换 `commit` 一步让它抛错，
  `prepare` 和 `discard` 仍跑在**真实文件系统**上，于是「目标文件逐字节未变」「无临时残留」
  这两条断言验的是真东西（clarify 第 4 问的结论）。

**不做目录 `fsync`**：Windows 不支持对目录调 `fsync`，Node 会报错。
FR-019 要求的是「不出现半截状态」，不是「断电后 `rename` 本身必然可见」——
后者属于持久性（durability）而非原子性，spec 没有要求，本轮不实现。此取舍在代码注释中写明。

**Alternatives considered**：
- `write-file-atomic` 包——否决，所有者指定零新增依赖，且这个包内部也就是上面三步。
- 先把原文件备份成 `.bak` 再就地覆盖——否决。崩溃窗口从「`rename` 的一瞬」扩大到
  「整个覆盖写过程」，而且恢复要靠用户手工改名，比直接保住原文件差得远。

---

## R-04 Windows 上 `rename` 覆盖已存在文件是可行的，但有一类环境性失败要显式建模

**Decision**：`commit` 直接用 `fs.rename(tmp, target)`，不做「先删目标再改名」。
`rename` 失败一律映射为 `AppError.tag === 'io-failure'`（退出码 4），
诊断信息里带上目标路径与底层 `errno` 代码。

**Rationale**：Node 在 Windows 上用 `MoveFileEx` + `MOVEFILE_REPLACE_EXISTING` 实现 `rename`，
覆盖已存在文件是支持的，POSIX 与 Windows 行为一致。但 Windows 上存在一类真实失败：
目标文件被杀毒软件或编辑器短暂持有句柄时会返回 `EPERM`/`EBUSY`。
这不是逻辑错误，属于 IO 失败，有明确的用户可读含义（「文件被占用，稍后重试」），
所以它必须是联合类型里的一个分支，而不是被 `catch` 吞掉或重试掩盖。

**不做自动重试**：重试会把一次确定性失败变成不确定延迟，且 spec 没有要求。
明确报错让用户自己决定，比悄悄重试三次更诚实。

---

## R-05 排序用 `<` / `>` 直接比较，不用 `localeCompare`

**Decision**：
```ts
const sorted = [...repos].sort((a, b) =>
  a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0,
);
```

**Rationale**：FR-023 要求顺序不受运行环境 locale 影响。`String.prototype.localeCompare`
的结果依赖 ICU 与当前 locale——同一份清单在 `zh-CN` 与 `en-US` 机器上可能排出不同顺序，
正是 FR-023 要防的事。`<` / `>` 比较 UTF-16 码元，完全确定。

**关于「码元 vs 码位」**：JS 的 `<` 比较的是 UTF-16 码元，严格说与 Unicode 码位顺序在
BMP 之外（代理对）会不一致。但 FR-006 把仓库名限制在 `A-Za-z0-9._-` 范围内，
规范标识全部是 ASCII，**两种顺序在本项目的取值域上完全等价**。
这不是侥幸，是 FR-006 带来的真实保证——在 `domain/tracked-repo.ts` 的注释里写明这条推理，
免得将来有人放宽字符集时忘了这里有个隐含前提。

**Alternatives considered**：`Intl.Collator` 固定 locale——否决。能达到确定性，
但引入了一个「为什么要指定 locale」的解释负担，而取值域是 ASCII 时它没有任何额外收益。

---

## R-06 `parseArgs` 的失败是抛异常，必须收窄后映射为退出码 2

**Decision**：用 `node:util` 的 `parseArgs`，配置
`{ strict: true, allowPositionals: true, options: { json: { type: 'boolean' } } }`，
整个调用包在 `try/catch` 里；`catch` 中用 zod 收窄错误形状后统一映射为
`AppError.tag === 'invalid-input'`（退出码 2），诊断信息附用法说明。

**Rationale**：实测 `@types/node` 已带 `parseArgs` 签名
（`node_modules/@types/node/util.d.ts:1308`），无需额外类型包。
`strict: true` 下未知选项、给布尔选项传值等情况会**抛错**而不是返回错误对象，
所以必须捕获——这是 CLI 的外部输入边界，宪法原则 IV 要求它经过校验才能进业务逻辑。

`catch (e)` 里的 `e` 是 `unknown`，宪法禁止直取 `e.message`。统一走一个收窄函数：

```ts
const ErrnoLikeSchema = z.object({ code: z.string(), message: z.string() });
// 返回 { tag: 'errno', code, message } | { tag: 'opaque', text: string }
export function narrowThrown(e: unknown): NarrowedThrown { /* safeParse 后分支 */ }
```

这个函数是**全仓库所有 `catch` 块的唯一出口**（`parse-args`、`read`、`write` 共用），
于是「异常是怎么被收窄的」在 review 时只需要看一处。
名字与类型以 data-model.md §5 为准：`narrowThrown` / `NarrowedThrown`。

**用 `z.object` 而不是 `z.looseObject`**（已实测）：收窄只需要 `code` 与 `message` 两个字段，
多余键对分支判断没有用，没必要透传。实测 `z.object({ code, message })` 能从
`Object.assign(new Error('boom'), { code: 'EACCES' })` 上取到 `message` —— 尽管
`Error.prototype.message` 是不可枚举属性，zod 走的是属性读取而不是 `Object.keys`，所以拿得到。
这是本条的实测前提：若改成只认可枚举属性的写法，Node 抛出的 errno 错误会全部落进 `opaque` 分支。

**Alternatives considered**：
- `commander` / `yargs`——否决，所有者指定零新增依赖，而本轮只有 2 条命令 1 个布尔选项。
- 手写 `argv` 遍历——否决。`parseArgs` 是原生能力，手写等于重新实现一遍还更容易错。

---

## R-07 版本闸门必须排在形状闸门**之前**，且不能用 `z.literal`

**Decision**：读取分两阶段。**机制**用两遍解析（`z.record` → `z.object`，见 R-10）；
本条只负责**顺序**：

```ts
// 阶段一：先确认是对象，再只看版本，不管其余形状
const AnyRecordSchema = z.record(z.string(), z.unknown());
const version = z.number().int().safeParse(record['version']);   // 缺失/非整数 → corrupt
// 阶段二：版本受支持后，才逐条校验 repos 的已知字段
const KnownRepoFieldsSchema = z.object({ canonical: …, display: …, addedAt: … });
```

`SUPPORTED_WATCHLIST_VERSIONS = [1] as const`；阶段一通过后若版本不在其中 → `version-unsupported`
（退出码 5），**不进入阶段二**。

> 初稿这里写的是 `VersionEnvelopeSchema` / `StoredWatchlistSchema` 两个
> `z.looseObject` schema。**那套写法已被 R-10 取代**（`looseObject` 的隐式透传靠不住），
> 留着会和 data-model.md §4 的两遍解析以及 plan.md 的已裁决清单第 4 点打架。
> 本条只对「顺序」负责；schema 的构造方式一律以 R-10 与 data-model.md §4 为准。

**Rationale**：顺序决定用户看到什么。若先做完整形状校验，一个「版本号为 2、形状也随之改变」
的将来格式会被报成「清单损坏」——而 clarify 第 1 问的结论恰恰是：文件完好，只是比工具新，
报成损坏会诱导用户删掉自己的数据。把版本闸门提前，这个误报就从源头上不可能发生。

**为什么 `version` 用 `z.number().int()` 而不是 `z.literal(1)`**：
用 `z.literal(1)` 的话，解析出来的类型是字面量 `1`，后续写
`if (!SUPPORTED_WATCHLIST_VERSIONS.includes(parsed.version))` 会被
`@typescript-eslint/no-unnecessary-condition`（`strictTypeChecked` 成员）判为恒假条件而报错
——而且更糟的是，那样一来「版本不受支持」就成了 schema 失败，退回到「损坏」语义，
与 FR-030 直接冲突。**版本必须作为一个普通数字解出来，再由业务逻辑判断是否受支持。**
这是本轮设计里最容易被写反的一处，已在 data-model.md §5 重复标注。

**缺失 / 非数字的 `version`** → 阶段一 schema 失败 → `watchlist-corrupt`（退出码 3）。
符合 FR-015「必需字段缺失即损坏」。

---

## R-08 0 字节文件与「文件不存在」是两条不同的分支，必须在读 bytes 后立刻分流

**Decision**：`store/read.ts` 的判定顺序固定为：

1. `fs.readFile` 抛 `ENOENT` → `ReadOutcome.tag === 'absent'` → 视为空清单（FR-013），
   **不创建文件**。
2. `fs.readFile` 抛其他 errno（`EACCES` / `EPERM` / `EISDIR` …）→ `io-failure`（退出码 4）。
3. 读到内容但 `text.length === 0` → `watchlist-corrupt`，原因 `empty-file`（FR-014）。
4. `JSON.parse` 抛错 → `watchlist-corrupt`，原因 `invalid-json`。
5. 版本闸门（R-07）→ 可能 `version-unsupported`。
6. 形状闸门 → 可能 `watchlist-corrupt`，原因 `shape-mismatch`。

**Rationale**：顺序 1 与 2 的区分是 FR-013 与 FR-020 的分界，错一步就会把「首次运行」
报成 IO 错误，或把「权限不足」悄悄当成空清单然后覆盖掉一个读不到的文件——后者是数据丢失级别的事故。
第 3 步必须显式写出来：`JSON.parse('')` 本来也会抛错，落到第 4 步同样是退出码 3，
但诊断信息会变成含糊的 JSON 语法错误；spec 的 Assumptions 明确说「0 字节更可能是写入中断残留」，
给它独立的原因分支才能让用户看懂发生了什么（SC-003）。

---

## R-09 不把 `addedAt` 转成 `Date`，全程保持 ISO 字符串

**Decision**：`addedAt` 在 schema、领域模型、输出里一律是 branded 字符串
`IsoTimestamp`（`z.iso.datetime().brand<'IsoTimestamp'>()`），不做 `new Date(...)` 往返。

**Rationale**：JSON 没有日期类型，转成 `Date` 再写回必然经过 `toISOString()`，
而 `toISOString()` 会把 `"2026-12-05T10:00:00Z"` 规范化成 `"2026-12-05T10:00:00.000Z"`。
这是对用户文件内容的**静默改写**——FR-009 要求重复添加不得修改已有记录，
FR-016 的整体精神是不糟蹄用户数据，一次毫米级的格式规范化照样违背这两条。
保持字符串原样，读进来什么样写回去就什么样。

**代价**：领域层拿不到可直接做时间运算的类型。本轮不需要（排序按 slug，不按时间，见 R-05），
第二轮若要算「多久没同步」，在那一处显式转换即可——转换点少且显式，比全程 `Date` 更可控。

**Alternatives considered**：存 epoch 毫秒数——否决。人类无法直接读懂清单文件，
而 spec 的 SC-003 明确要求用户能靠肉眼检视这个文件定位问题。

---

## R-10 未知字段用「两遍解析 + 显式字段」保留，不靠 `looseObject` 的隐式透传

**Decision**：`StoredRepo` 与 `StoredWatchlist` 都带一个显式的
`unknownFields: Readonly<Record<string, unknown>>`。解析分两遍：

```ts
// 第一遍：确认是对象，拿到 Record<string, unknown> —— 未知字段从这里提取
const AnyRecordSchema = z.record(z.string(), z.unknown());

// 第二遍：只校验已知字段；z.object 默认 strip，输出里不会混进未知键
const KnownRepoFieldsSchema = z.object({ canonical: …, display: …, addedAt: … });
```

**不需要额外挡数组**（实测）：`z.record(z.string(), z.unknown())` 对 `[]`、`[1,2]`、
`"s"`、`42`、`null` 全部 reject，只接受普通对象，FR-015 的「顶层不是预期类型」已被它覆盖。
初稿曾打算加一条 `.refine((v) => !Array.isArray(v))` 并写了「不挡的话 `[]` 会走到形状闸门」
作为理由 —— 该理由经实测为**错误**，已删除。在本仓库里多余的运行时检查是误导性信号：
它会让 reviewer 花时间猜这层防御在防什么。

`store/mapping.ts` 的 `omitKeys()` 负责把非已知键收进 `unknownFields`，序列化时再并回去。

**Rationale**：两层理由。

其一是语义上的：`z.looseObject` 解析出来的对象确实原样带着多余键，于是「直接
`JSON.stringify` 回去」看起来也能满足 FR-016。但那样一来，保留行为依赖的是
「中间没人重建过这个对象」这个脆弱前提——任何一次 `{ ...record, addedAt: x }` 式的改写、
任何一次经过领域模型的往返，都会把它悄悄丢掉，而且**编译器完全不会报错**。
把未知字段提成一个有名字的字段，丢弃它就必须显式地不写它，review 时也只需要看
`mapping.ts` 一个文件（宪法 review 四步闭环第 2 步点名的「映射是否字段对字段对上了」）。

其二是类型上的：要从 loose 输出里「收集剩下的键」就得过 `Object.entries`，而
`Object.entries` 的重载选择取决于入参类型是否带索引签名——命中 `entries(o: {})` 这个重载时
返回的是 `[string, any][]`，`any` 一流出来 `no-unsafe-assignment` 立刻报错。
`z.record(z.string(), z.unknown())` 的输出类型**确定**是 `Record<string, unknown>`，
`Object.entries` 必然命中 `entries<T>(o: { [s: string]: T })` 重载、`T` 推成 `unknown`。
不去赌 zod 的推导细节，比事后调试 lint 报错省事。

**代价**：每条记录多一次解析。清单规模在 10¹–10² 量级，可忽略。

**序列化顺序**：已知键按固定顺序写在前，未知键按读入时的原顺序追加在后。
这样同一份文件反复读写不会产生无意义的键序抖动，`git diff` 也干净。

---

## R-11 测试分层：绝大多数断言不起子进程

**Decision**：
- **unit**：直接调领域纯函数（`slug` / `add` / `schema` / `paths` / `exit-code`），无 IO。
- **integration**：在 `fs.mkdtemp` 出来的真实临时目录上跑完整 `runCli(argv, ports)`，
  注入固定时钟（让 `addedAt` 可断言）与内存 `OutputSink`（让两条流分别可读）。
  原子性测试额外只替换 `commit` 一步。
- **e2e**：一个 smoke 测试，`spawn` 子进程跑 `npx tsx src/cli.ts`，验真实 fd 1/2 分离与退出码。

**Rationale**：spec 的验收面集中在退出码与两条流的内容上，这些都能通过注入 `OutputSink`
在进程内断言，速度快且无环境依赖。起子进程只为补上最后一寸——「真实 fd 确实是分开的」
——这件事进程内无论如何证不了，所以留一个，但只留一个。

**文案断言粒度**：按 clarify 第 5 问的结论，断言关键要素（期望形式、实际收到的值、
存储文件完整路径）是否出现，**不逐字比对整句**。断言用 `expect(text).toContain(...)`
一类，不用快照。

**不加 `vitest.config.ts`**：vitest 默认的 include 已覆盖 `tests/**/*.test.ts`，
`npm run test` 现有的 `vitest run --passWithNoTests` 直接可用。零配置就能跑的事不加配置文件。

---

## R-12 zod 默认报错是英文，而 FR-031 要求文案全中文——分两处治

这条是写完 Phase 1 之后用一次性探针实跑发现的缺口，不是推演出来的。

**实测现象**：`CanonicalSlugSchema.safeParse('vercel')` 的默认 issue message 是
`Too small: expected array to have >=2 items`。这种文本若直接进入用户可见的诊断信息，
就同时违反 FR-031（文案须中文）和 FR-007（要指明「期望形式」与「实际收到什么」）。

**Decision（两处分治）**：

1. **全局挂中文 locale**：`src/cli.ts` 启动时执行一次
   `z.config(z.locales.zhCN())`（zod 4 自带 `zh-CN`，实测
   `node_modules/zod/v4/locales/zh-CN.d.ts` 存在且 `locales/index.d.ts` 导出 `zhCN`）。
   实测生效后形状错误变成「无效输入：期望 string，实际接收 数字」，可以直接展示。
   这条主要服务 `CorruptReason.shape-mismatch.issues` —— 那些 issue 文本是会进诊断信息的。

2. **输入路径不转发 zod 文案**：`parseRepoInput` **不得**把 issue message 塞进
   `AppError.invalid-input`。原因是元组长度错误挂中文 locale 之后变成
   「数值过小：期望 array >=2 项」—— 中文了，但对一个输错成 `vercel` 的用户依然是天书，
   他需要看到的是「期望 owner/repo 形式」。
   所以 `invalid-input` 的 `expected` / `received` / `hint` 三个字段一律由本项目自己写死中文，
   zod 在这条路径上只负责「通过 / 不通过」，不负责解释。

**Rationale**：区别在于读者。形状错误的读者是「清单文件被手工改坏了，想知道哪个字段不对」
的人，zod 的字段级描述正对口；输入错误的读者是「刚敲错一条命令」的人，他要的是正确形式，
而不是一个解析器内部视角的约束描述。同一套 issue 文本服务不了这两种人，所以分治。

**Alternatives considered**：给每条 schema 都手写 `message` 覆盖默认文案——否决。
段内规则（owner/repo 的长度与字符集）已经各自带了中文 message，但元组长度、类型不匹配这类
错误是 zod 结构层产生的，逐个覆盖要钻进 `z.tuple` 的参数里，散落且容易漏；
挂全局 locale 一行解决，剩下的用分治处理。

## R-13 `display` 必须独立校验，不能靠「小写形式合法」推断

这条是**仓库所有者 review 打回**后改的，初稿是错的，错因值得留档。

**初稿的做法**：`DisplaySlugSchema` 实现为
`z.string().refine((s) => CanonicalSlugSchema.safeParse(s.toLowerCase()).success)`，
理由是「`toLowerCase()` 在 ASCII 取值域内只改变字母大小写、不改变字符集合，
所以小写形式合法蕴含原始形式合法」，据此省掉输入路径上对 `display` 的单独校验。

**打回理由**：那是一条跨需求的隐式依赖（挂在 FR-006 的字符集约束上），
而且在磁盘读取路径上后果更严重——那里 `canonical` 与 `display` 是两个**独立字段**，
`display` 从没被结构性校验过，只要它小写后能过 `canonical` 的规则就放行。

**实测反例**（不是推演）：开尔文符号 `U+212A` 的 `toLowerCase()` 是 ASCII 的 `'k'`。

| 输入 | 推断式校验（初稿） | 独立校验（改后） |
| --- | --- | --- |
| `"K/x"` | **ACCEPT** | reject |
| `"K/x"`（ASCII） | ACCEPT | ACCEPT |
| `"ſomething/x"`（长 s U+017F） | reject | reject |

初稿会接受并存下一条 `display` 含非 ASCII 同形字、`canonical` 为 `k/x` 的记录，
而跨字段检查 `display.toLowerCase() === canonical` **照样通过**——缺口完全无声。
所以这次打回关掉的是真实缺陷，不只是改掉一个说法。

**Decision**：`canonical` 与 `display` 各有一组段 schema，正则源共用常量、
只在是否带 `i` 标志上分叉；`DisplaySlugSchema` 有自己的 `z.tuple`，**不委托**给
`CanonicalSlugSchema`。输入路径与磁盘路径都做两次独立校验，磁盘路径再加交叉比对。

**Alternatives considered**：
- 给 display 的正则加 `u` 标志做完整 Unicode 大小写折叠——否决。取值域本来就该是 ASCII，
  正解是直接把字符集卡死，而不是把折叠规则做得更聪明。
- 只在磁盘路径加独立校验、输入路径仍用推断——否决。两条路径规则不一致，
  会出现「手敲进去被拒、写进文件再读却被接受」之类难以解释的差异。

**实测确认**：改后 `npm run typecheck` 与 `npm run lint` 均 exit 0；
`DisplaySlugSchema` 输出保持普通 `string`（展示名不是名义类型，没有同一性语义，不加 brand）。

## R-14 环境变量入口也要过 schema；相对路径的解析基准收进 Ports

这条是 `/speckit-analyze` 查出的缺口，所有者裁决后补的。

**缺口**：FR-017 点名「命令行参数、清单存储文件内容、**环境变量**」三条入口都要经运行时校验，
但初稿只给了前两条 schema，环境变量路径上只有一段手写的「空串 / 纯空白」判断。
plan.md 的 Constitution Check 当时写了个 `StorageRootSchema` 来宣称原则 IV 合规 ——
而那个名字在 data-model 与 tasks 里都不存在。合规论证不能挂在一个不存在的导出名上。

**Decision**：

```ts
// src/store/paths.ts
export const StorageRootSchema = z.string().trim().min(1);
```

**已实测**（zod 4.6.7）：`trim` 在 `min` 之前生效 ——

| 输入 | 结果 |
| --- | --- |
| `''` | rejected |
| `'   '` | rejected |
| `'  C:/tmp  '` | ok，值为 `'C:/tmp'`（首尾空白被去掉） |
| `'./rel'` | ok，值原样透出 |

`.trim()` 未被 zod 4 标记 `@deprecated`（带着它跑 `npm run lint` 为 exit 0），
不触发 R-01 的禁用清单。

**环境变量未设置时不过这个 schema**：「未设置」是默认行为（回落 `homeDir`），
「设了一个非法值」才是错误。把两者合并成一次 schema 调用就会丢掉这个区别，
而 FR-029 要的恰恰是这个区别。

**相对路径的基准收进端口**：上表最后一行是关键 —— schema 只保证「非空」，
相对路径仍需要一个解析基准。基准取 `Ports.cwd`（由 `src/cli.ts` 传 `process.cwd()`），
**不在 `store/paths.ts` 里直接读 `process.cwd()`**。理由与 `homeDir` 一致：
那是端口之外的隐式输入，放任它，「`GHWATCH_ROOT` 是相对路径」这条分支的行为就取决于
测试进程当时在哪个目录 —— 既不可断言，也破坏了 plan.md「所有副作用收拢到显式端口背后」的取舍。

**Alternatives considered**：
- 让 `resolveStorageLayout` 内部调 `path.resolve(root)`（隐式吃 `process.cwd()`）——否决，同上。
- 在 schema 里连带做路径规范化（`.transform(path.resolve)`）——否决。schema 的职责是判合法，
  路径拼装是 `resolveStorageLayout` 的职责；混在一起，「哪一层决定了最终路径」就说不清了。

---

## 遗留在 plan 之外、本轮明确不做的技术选项

- **不加文件锁**：spec 的 Assumptions 已把并发写入列为明确接受的限制。
- **不加 `--help` / `--version`**：spec 未要求。无参数或非法参数时输出用法提示即可（FR-007）。
- **不加彩色输出**：spec 的 Out of Scope 点名排除，这也顺带省掉了 `chalk`。
- **不实现 `RemoteRepo`**：spec 的 Key Entities 明令本轮任何代码不得预先引入它。
