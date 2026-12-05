# ghwatch Constitution

本仓库是一个 TypeScript 学习 kata：**Claude 生成实现代码，人类主攻 code review、类型边界判断与异常排查**。
因此本宪法的首要目的不是让代码最快跑通，而是约束 Claude 生成出**适合被人类 review 的代码**——
契约显式、非法状态不可表达、异常分支摊在明面上。任何以"先能跑"为由的妥协都不构成豁免理由。

## Core Principles

### I. 类型逃生舱禁令 (NON-NEGOTIABLE)

- **禁止 `any`**，含隐式 any。需要"任意类型"时必须用 `unknown` 搭配类型守卫收窄。
- **禁止 `@ts-ignore` 与 `@ts-expect-error`**。
- **禁止非空断言 `!`**。空值必须走显式分支处理。
- **禁止一切类型断言**：`x as T`、`<T>x`、以及用于绕开「两类型不相关」检查的 `x as unknown as T`。
  `as const` 与 `satisfies` 不属于类型断言，不受此条约束 —— 二者都不绕过类型检查。
- 违规的修复方式必须是**类型守卫（type predicate）或 zod 运行时校验**，不得是换一个断言绕过。
- 需要名义类型（nominal type）时用 **zod 的 `.brand<'Name'>()`**，不要手写 `s as Brand`。
  `.brand()` 让 branded 类型从 `parse()` 的返回值自然带出，全程零断言。

**执行边界**：上述四类**已全部机械锁死** —— `no-explicit-any`、`ban-ts-comment`、
`no-non-null-assertion`、`consistent-type-assertions: { assertionStyle: 'never' }`。
且 `linterOptions.noInlineConfig: true` 使 `eslint-disable` 注释整体失效，
**本仓库不存在逐行豁免通道**。

若某处确有正当理由需要断言，唯一途径是在 `eslint.config.js` 中新增一个 `files:` 作用域覆盖块，
并在该块注释里写明理由 —— 这样豁免范围集中可见、可被 review，而不是散落在代码各处。
新增此类覆盖须经仓库所有者批准，Claude 不得自行添加。

### II. 显式导出签名

所有 `export` 的函数与方法必须显式标注**全部参数类型与返回值类型**，不得依赖推断。
局部变量、回调内联参数可以依赖推断。

**理由**：review 的第一眼看的是契约而非实现。返回值靠推断时，"函数悄悄多出一条返回 `undefined`
的路径"这种变更在 diff 里完全不可见——显式返回值类型会让它在签名处就爆红。

### III. 非法状态不可表达

业务状态必须用**可辨识联合（discriminated union）**建模，判别字段统一命名为 `tag`。
禁止用多个独立 boolean 表达互斥状态。异步状态与错误必须是联合类型的成员，
不得退化为 `string` 或裸 `Error`。

本项目基线示例：

```ts
// 四态互斥：不存在"既 syncing 又 failed"的组合，编译器强制每处消费都穷尽分支
type SyncState =
  | { tag: 'idle' }
  | { tag: 'syncing'; startedAt: Date }
  | { tag: 'ok'; at: Date; etag: string }
  | { tag: 'failed'; at: Date; reason: FetchError };
```

**理由**：`isLoading` + `isError` + `data` 三个独立字段可表达 8 种组合，其中 5 种是非法状态。
运行时 bug 基本都藏在那 5 种里，而布尔建模让类型系统无法替你排除它们。

### IV. I/O 边界强制运行时校验

- 所有外部数据入口——**GitHub API 响应、磁盘快照文件、命令行参数**——必须经 zod schema
  解析后才能进入领域模型。
- API 原始响应类型（`RemoteRepo`）与本地领域模型（`TrackedRepo`）必须是**两个独立声明的类型**，
  之间以显式映射函数转换。**禁止把前者 `as` 成后者。**
- 解析失败必须返回联合类型的错误分支，不得抛裸异常穿透到 CLI 顶层。

**理由**：编译期类型对运行时数据零保证。`fetch().json()` 产出的是未知数据，不解析就直接当成
`RemoteRepo` 使用，等于把类型系统关掉还自我感觉良好。两类型分离的目的是让 upstream 字段变更
在**映射函数一处爆红**，而不是在业务逻辑深处静默变成 `undefined`。

### V. 设计意图注释

复杂类型、状态机、边界处理必须附**简短中文注释说明为什么这样建模**。
禁止注释基础语法——不写 `// 这是一个联合类型`。

**理由**：本仓库的产出物是 review 能力，注释的读者是 reviewer。解释语法是噪音，解释取舍才是信号。

### VI. 异常分支显式建模

- **`catch` 块禁止吞错**：禁止空 `catch`，禁止仅 `console.log` 后继续执行原流程。
- `catch (e)` 中的 `e` 是 `unknown`，必须收窄后使用，不得直取 `e.message`。
- 以下场景必须**各有**明确的联合类型分支与降级逻辑：网络超时、429 限流（含 `Retry-After`）、
  404、字段缺失、空数组、分页截断。

**理由**：happy path 由 AI 写出来通常是对的；缺陷几乎全部集中在异常与边界分支。
这里是 review 的主战场，所以必须在类型层面就把分支摊开，而不是靠 `try/catch` 兜住一切。

## Kata 训练协议

**角色分工**：Claude 生成实现代码；人类（仓库所有者）主攻 code review、类型边界判断与异常排查。
Claude 不得代替人类完成 review 判断。

### 阶段一 · 陷阱模式（第 1–3 轮）

1. Claude 按本宪法实现当轮 feature，同时按指定缺陷类别**故意埋入 2–3 个缺陷**。
2. 答案写入 `.kata/answers/NNN.sealed.md`（`NNN` 为三位轮次编号）。
3. **在人类提交 review 之前，Claude 必须严格保密**：不得透露缺陷的位置、类别、涉及文件，
   不得以提问、提示、强调、代码注释或任何间接方式暗示。唯一允许披露的信息是**本轮缺陷数量**。
4. 人类在 `.kata/reviews/review-NNN.md` 写完 review 后，Claude 才开封 `.sealed.md` 并对账记分：
   命中（hit）/ 漏掉（miss）/ 误报（false positive）。
5. 人类指出的、答案文件里没有的**真实**缺陷记为额外命中（bonus），不计入误报。

### 阶段二 · 真实模式（命中率连续稳定 > 80% 后切换）

Claude 严格按宪法尽力写对，不再故意埋坑；人类 review 抓真实残留问题。
模式切换须经人类显式确认，不得由 Claude 自行判定。

### 埋坑约束（硬性）

- 缺陷必须是**真实世界会发生的 TS 陷阱**。候选类别：非法状态可表达、下标越界
  （`noUncheckedIndexedAccess` 覆盖不到的间接访问）、`catch` 吞错或降级到错误的默认值、
  **映射函数取错源字段或漏映射字段**、schema 漏覆盖某条外部入口、可选字段当必填用、
  联合类型漏分支。
  注意：`as` 掩盖 schema 不匹配**已不再是可用的埋坑类别** —— 它被
  `consistent-type-assertions: 'never'` 机械拦死，会直接让 `npm run verify` 变红，
  违反下面「不得使门禁失败」那条。
- **禁止**通过语法混淆、故意拼写错误、刻意晦涩命名或死代码造坑。
- 埋入的缺陷**不得使 `npm run verify` 失败**。必须是能通过 `tsc --noEmit`、ESLint 与既有测试，
  但在运行时或语义上错误的缺陷——否则编译器替人类做完了 review，训练无效。
- 缺陷类别应逐轮轮换，不得连续两轮全部重复同一类别。

## 质量门禁与 Review 流程

### 交付门禁

每轮实现交付前，Claude 必须自行跑通 `npm run verify`（`tsc --noEmit` + `eslint` + 测试），
**三项全绿才算交付**。门禁未过而仍宣称交付，视为违反本宪法。

**tsconfig 下限**（不得下调）：`strict: true`、`noUncheckedIndexedAccess: true`。

**ESLint 下限**（不得关闭、不得降级）：`@typescript-eslint/no-explicit-any`、`ban-ts-comment`、
`no-non-null-assertion`、`no-unnecessary-type-assertion`、
`consistent-type-assertions`（`assertionStyle: 'never'`）、`explicit-module-boundary-types`、
`switch-exhaustiveness-check`、`no-floating-promises`，
以及 `strictTypeChecked` 预设带来的 `no-unsafe-*` 系列。

`linterOptions.noInlineConfig` 必须保持 `true` —— `eslint-disable` 注释一律失效。

### 人类 Review 四步闭环（顺序不得颠倒）

1. **只看类型定义**：先读 `types.ts` 与 schema，不看实现。判断这些字段能否准确表达业务状态、
   是否仍存在可表达的非法状态组合。
2. **猎杀逃生舱 —— 已机械化，这一步改查语义**：`any`/`as`/`!`/`@ts-` 现由 ESLint 全部拦死，
   代码里不该再出现（出现了说明有人改了配置，优先查 `eslint.config.js` 的 diff）。
   这一步的真实任务是查机器看不见的那层：
   - **映射函数是否字段对字段真的对上了？** `as` 被堵住了，但 `{ fullName: raw.name }`
     取错源字段、`stars: raw.watchers_count` 拿错含义相近的字段，编译器照样放过。
     这是 `as` 盲区被封之后剩下的同类风险，且更隐蔽。
   - **zod schema 是否真的覆盖了所有外部入口？** 有没有哪条路径绕过了 `parse` 直接取值。
   - **有没有新增的 `files:` 作用域豁免？** 若有，理由是否站得住。
3. **审查边界与异常**：跳过 happy path，直接读 `catch` 块、空数组、超时、429、字段缺失处的降级逻辑。
4. **类型解释器**：遇到看不懂的高级类型（`Pick`、`Omit`、泛型 `extends` 约束、条件类型），
   要求 Claude 用大白话说明它在限制什么、传错参数会在哪一行报错。Claude 必须据实解释，
   **不得淡化或回避**与本轮埋坑相关的类型。

## Governance

本宪法优先于一切其他实践与便利性考虑。与宪法冲突的代码不得交付，"先跑通再说"不构成豁免理由。

**修订程序**：修订须直接记录在 `.specify/memory/constitution.md`，由仓库所有者批准。
影响面写入该次修订的 **commit message**，而不是留在文件里 —— `/speckit-constitution` 生成的
Sync Impact Report 只是提交前的临时复核材料，提交前必须从文件中删除，否则宪法正文会越积越脏。
若修订收紧了既有原则，commit message 须同时说明既有代码的迁移方式。

**版本策略**（语义化版本）：

- **MAJOR**：移除或重新定义原则，造成向后不兼容的治理变更。
- **MINOR**：新增原则或章节，或实质性扩充既有指引。
- **PATCH**：措辞澄清、错别字、不改变语义的细化。

**合规审查**：

- 每次 `/speckit-plan` 必须在 Constitution Check 阶段逐条核对本宪法；违规项须在 plan 中显式记录
  理由或改设计，不得默认通过。
- 每轮 review 的记分结果与违规项记入 `.kata/scoreboard.md`。
- 运行时开发指引见 `CLAUDE.md`。`CLAUDE.md` 不得与本宪法冲突，冲突时以本宪法为准。

**Version**: 1.1.0 | **Ratified**: 2026-12-05 | **Last Amended**: 2026-12-05
