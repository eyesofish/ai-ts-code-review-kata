# Implementation Plan: 本地追踪清单管理（add / list）

**Branch**: `round-001`（spec 定稿于 `main` 的 `5623981`） | **Date**: 2026-12-05 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-local-watchlist/spec.md`

## Summary

交付 `ghwatch add <repo>` 与 `ghwatch list` 两条命令的本地实现：输入规范化、GitHub 标识合法性
校验、本地 JSON 清单的原子读写，以及人类可读 / 机器可读双输出。本轮不发任何网络请求。

技术路线按仓库所有者指定：**只用 Node.js 原生能力 + zod + vitest，不引入任何新的运行时依赖**。
具体地——CLI 参数解析用 `node:util` 的 `parseArgs`，原子写入用「同目录临时文件 + `fsync` +
`rename` 覆盖」自己实现，不用 `commander` / `yargs` / `chalk` / `fs-extra` /
`write-file-atomic`。`package.json` 的 `dependencies` 保持只有 `zod` 一项。

架构上的核心取舍只有一个，其余决策都是它的推论：**把所有副作用收拢到一组显式的端口（port）
类型背后，让 `runCli()` 成为一个输入 argv、输出「退出码 + 两条流的内容」的可测函数**。
这样做的直接收益是 FR-019 的原子性可以被自动化断言（在真实文件系统上只替换 `commit` 一步），
而不必靠起子进程发信号去碰运气——这正是 clarify 第 4 问定下的方案。

## Technical Context

**Language/Version**: TypeScript 6.0.3（`strict` + `noUncheckedIndexedAccess` +
`exactOptionalPropertyTypes` + `erasableSyntaxOnly`），目标 Node 20.19.5，ESM
（`module: nodenext`，相对导入必须带 `.js` 后缀）

**Primary Dependencies**: `zod@4.6.7`（唯一运行时依赖）。开发期：`vitest@4.1.12`、
`typescript-eslint@8.74.0`（`strictTypeChecked` + `stylisticTypeChecked`）、`tsx@4.23.15`

**Storage**: 本地单个 JSON 文件 `<root>/.ghwatch/watchlist.json`。默认 `root = os.homedir()`，
可被环境变量 `GHWATCH_ROOT` 覆盖（FR-028 / FR-029）

**Testing**: vitest。单元测试直接调领域函数；集成测试在真实临时目录上跑完整 `runCli()`，
只注入时钟与（原子性测试中的）写入提交步骤；一个端到端 smoke 测试起子进程验流分离与退出码

**Target Platform**: Node 20.19+ CLI，开发机为 Windows 11（路径与 `rename` 语义差异见
research.md R-04）

**Project Type**: 单包 CLI 工具

**Performance Goals**: 无量化目标。清单是用户手工维护的追踪列表，数量级在 10¹–10²；
全量读入 + 全量写回在该规模下无需优化，不做增量写入

**Constraints**: 零网络请求（本轮硬约束）；零新增运行时依赖；零类型断言（宪法原则 I 机械锁死）；
失败路径不得抛未捕获异常、不得输出调用栈（FR-018）

**Scale/Scope**: 2 条命令、6 个退出码（0–5）、31 条 FR、26 条边界条目。
19 个实现文件 + 10 个测试文件（均不含 `tests/harness.test.ts` 门禁自检）

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 宪法条款 | 本设计如何满足 | 判定 |
| --- | --- | --- |
| **I. 类型逃生舱禁令** | 全程零断言。名义类型 `CanonicalSlug` / `IsoTimestamp` 由 zod `.brand<'…'>()` 从 `parse()` 返回值带出（data-model.md §2）。`JSON.parse()` 返回 `any`，统一以 `const raw: unknown = JSON.parse(text)` 接收后交 zod 收窄（research.md R-02）。`catch (e)` 一律经 `narrowThrown(e)` 用 zod 收窄，不直取 `e.message`（data-model.md §5） | PASS |
| **II. 显式导出签名** | 所有 `export` 函数显式标注参数与返回值类型；contracts 与 data-model 已先行把签名定死，实现阶段按签名填空 | PASS |
| **III. 非法状态不可表达** | 命令、读取结果、写入结果、错误全部建模为 `tag` 可辨识联合：`ParsedCommand` / `ReadOutcome` / `WriteOutcome` / `AppError` / `AddOutcome`。无一处用多个独立 boolean 表达互斥状态。`erasableSyntaxOnly` 已机械禁掉 `enum` | PASS |
| **IV. I/O 边界强制运行时校验** | 三条外部入口各有 schema：argv（`parseArgs` + `DisplaySlugSchema` / `CanonicalSlugSchema`）、清单文件（`AnyRecordSchema` → 版本闸门 → `KnownRepoFieldsSchema`，两遍解析见 research.md R-10）、环境变量（`StorageRootSchema = z.string().trim().min(1)`，见 research.md R-14）。本轮不实现 `RemoteRepo`，但 `StoredRepo`（持久化形状）与 `TrackedRepo`（领域模型）**已是两个独立类型**，之间靠 `mapping.ts` 的显式函数转换——第二轮加 `RemoteRepo` 时沿用同一模式 | PASS |
| **V. 设计意图注释** | 每个联合类型、每处边界降级、以及「为什么两步写入」「为什么不转 `Date`」「为什么不用 `localeCompare`」都要求中文注释写明取舍，不写语法说明 | PASS（实现阶段须兑现） |
| **VI. 异常分支显式建模** | 本轮无网络，故宪法点名的超时 / 429 / 404 不适用；对应的本地异常面已逐条建模：ENOENT（视为空清单）、EACCES/EPERM（IO 失败）、0 字节、JSON 非法、形状不符、版本不受支持、`rename` 失败。禁止空 `catch`，所有 `catch` 必须收窄并返回联合分支 | PASS |

**Kata 协议合规**：本轮属阶段一（陷阱模式）。plan / data-model / contracts 由主会话直接产出，
未下放 sub-agent（CLAUDE.md 分层调度规则）。埋坑动作留到实现与对账之后，由主会话独占执行，
本文件及其余设计产物中**不含**任何缺陷引导。

**结论：无违规项，Complexity Tracking 留空。**

### Phase 1 设计完成后的复核

设计产物落定后重新逐条核对，另外用一次性探针（`src/__spike.ts`，验完即删）
把关键类型管道在**真实门禁**上跑了一遍 —— `npm run typecheck` 与 `npm run lint` 均为
exit 0，`npx tsx` 实跑确认了 slug 校验、时间戳收紧、版本闸门三分、未知字段提取、
跨字段交叉校验的运行时行为都与契约一致。

复核结论：六条原则仍全部 PASS，无需进 Complexity Tracking。设计阶段新发现并已处理一项：

- **zod 默认报错是英文，与 FR-031「文案全中文」冲突**（探针实测，非推演）。
  处理方式是分治：全局挂 `z.config(z.locales.zhCN())` 服务形状错误诊断；
  输入拒绝路径不转发 zod 文案，自己写死中文的「期望 / 实际 / 提示」三字段。
  详见 research.md R-12。这不是违规项，是设计缺口，已在契约里补齐。

### 所有者 review 后的契约变更

设计产物交付后经仓库所有者逐点 review，已裁决并落实的变更：

| 点 | 裁决 | 落实 |
| --- | --- | --- |
| `decideAdd` 的 `now` 参数与 `already-tracked` 分支同处一个签名 | **保留原设计** | data-model.md §3 已加硬性标注，实现与后续重构不得以"收紧签名"为由拆掉 `now` |
| `display` 靠「小写形式合法」推断、省掉独立校验 | **打回，改为显式独立校验** | 改成 `Canonical*` / `Display*` 四个段 schema（正则源共用、只在 `i` 标志上分叉），`DisplaySlugSchema` 自带 `z.tuple` 不委托。详见 research.md R-13 —— 实测证明初稿会放行含 `U+212A` 同形字的展示名，是真实缺口 |
| `AnyRecordSchema` 的挡数组 `.refine` | 实测后自行撤除 | `z.record` 本身已拒数组/标量/null，该 refine 冗余，且初稿给它写的理由经实测为错误 |
| 两遍解析（`z.record` → `z.object` strip + 显式 `unknownFields`）而非 `z.looseObject` 隐式透传 | **保留原设计** | data-model.md §4 的取舍说明照原样生效；实现不得改回 `looseObject` 透传 |
| `ReadOutcome.absent` 单独成分支，而非直接返回空清单 | **保留原设计** | list 与 add 对「文件不存在」处理相反，该区别必须留在类型里由调用方穷尽分支 |
| `FileIo` 三分 `prepare`/`commit`/`discard` | **保留原设计** | 为 FR-019 可测性对生产代码形状提的要求，所有者确认不算实现细节泄漏 |

以上六点构成本轮设计的**已裁决清单**。实现阶段（含 sub-agent）不得以"更简洁"、"收紧签名"、
"减少一次解析"等理由改动其中任何一条；确有异议须回报主会话，由所有者重新裁决。

### `/speckit-analyze` 后的所有者裁决（第二批）

跨产物一致性审计查出 19 项（1 CRITICAL / 3 HIGH / 9 MEDIUM / 6 LOW），所有者一次性裁决如下。
**这些同样进入已裁决清单**，实现阶段不得以"简化"为由回退：

| 点 | 裁决 | 落实 |
| --- | --- | --- |
| 环境变量入口实际没有 schema，而 Constitution Check 拿一个并不存在的 `StorageRootSchema` 宣称原则 IV 合规 | **补 schema，严格满足原则 IV** | `StorageRootSchema = z.string().trim().min(1)` 落 `store/paths.ts`（data-model.md §7 / T009）；实测记录见 research.md R-14 |
| 相对路径的 `GHWATCH_ROOT` 靠 `path.resolve` 隐式吃 `process.cwd()`，与"副作用只走端口"冲突 | **cwd 收进端口** | 新增 `Ports.cwd`；`resolveStorageLayout(env, homeDir, cwd)` 改三参；`cli.ts` 装配时传 `process.cwd()` |
| research.md R-07 仍是 `looseObject` 旧写法，与 R-10 / data-model §4 的两遍解析冲突 | **以两遍解析为准** | R-07 代码块改写，并显式标注「机制已被 R-10 取代，本条只定顺序」 |
| 异常收窄函数两套名字（`toErrnoLike` vs `narrowThrown`） | **统一 `narrowThrown` / `NarrowedThrown`** | plan.md 与 research.md R-06 已改名；`ErrnoLikeSchema` 用 `z.object`（实测能读到 `Error` 的不可枚举 `message`） |
| 「存储文件无读权限」「存储目录无写权限」两条边界无测试落点，SC-002 的 100% 不成立 | **补端到端用例** | T024 / T027 各加一条注入 `io-failure` 的用例，断到 `exitCodeOf` === 4 |
| `CorruptReason.shape-mismatch.issues` 的「带出错下标」无人实现、无人断言 | **写进硬性要求** | T007 加第 (d) 条，T018 加对应断言 |
| 原子写入测试只断 `io-failure`，quickstart 却要求断退出码 4 | **提升到退出码层** | T025 改为经 `handleAdd` + `exitCodeOf` 断言，与 spec US1 场景 10 原文对齐 |
| quickstart 用 `npm run dev` 却断言 stdout 为 0 字节（npm 自身的横幅会写进 stdout） | **走查脚本改用 `npx tsx src/cli.ts`** | quickstart 全文替换，并在前置里写明理由 |
| FR-006 拒掉 `owner/.github` 这一偏差长期悬空 | **维持拒绝，不改 spec 行为** | 裁决记录落 spec.md Assumptions，悬空项关闭 |
| tasks.md 缺宪法「阶段一」的收尾门禁；并发示例第一批自带未完成依赖；T023 漏声明依赖 | **补齐** | 新增 Phase 8（主会话独占，交付终点移至其后）；并发批次按依赖重排；T023 补 `依赖 T021` |

## Project Structure

### Documentation (this feature)

```text
specs/001-local-watchlist/
├── plan.md              # 本文件
├── research.md          # Phase 0：技术决策与踩坑记录
├── data-model.md        # Phase 1：类型契约（review 的主靶子）
├── quickstart.md        # Phase 1：验证手册
├── contracts/
│   ├── cli-contract.md      # 命令行表面 + 退出码 + 两种输出的线上格式
│   └── watchlist-file.md    # 磁盘持久化格式与兼容性规则
├── checklists/
│   └── requirements.md  # 已有，16/16 通过
└── tasks.md             # Phase 2 产物，由 /speckit-tasks 生成，本命令不创建
```

### Source Code (repository root)

```text
src/
├── cli.ts                  # 真实入口（bin 指向 dist/cli.js）：挂 zod 中文 locale → 装配真实端口 → runCli → process.exit
├── ports.ts                # Clock / EnvReader / OutputSink / FileIo 端口类型 + Ports（含 homeDir、cwd）
├── adapters/
│   └── node-ports.ts       # 端口的真实实现：fs/os/process 适配，errno 收窄只在这里发生
├── cli/
│   ├── run.ts              # CommandPayload / CliResult 类型声明 + runCli 分派
│   ├── parse-args.ts       # parseArgs 封装 → ParsedCommand 联合；解析失败 → AppError
│   ├── exit-code.ts        # CliResult → 退出码的唯一映射点
│   ├── render.ts           # 人类可读 / 机器可读两套渲染器（只产字符串，不碰流）
│   └── commands/
│       ├── add.ts          # handleAdd(command, ports): Promise<CliResult>
│       └── list.ts         # handleList(command, ports): Promise<CliResult>
├── domain/
│   ├── errors.ts           # AppError 可辨识联合 + CorruptReason + narrowThrown（全仓库 catch 的唯一出口）
│   ├── time.ts             # IsoTimestamp 名义类型（z.iso.datetime().brand）
│   ├── slug.ts             # 输入规范化 + GitHub 规则校验 + CanonicalSlug 名义类型
│   ├── tracked-repo.ts     # TrackedRepo 领域模型、排序、重复判定
│   └── add.ts              # 纯函数：(清单, 新仓库, 时刻) → AddOutcome
└── store/
    ├── paths.ts            # 存储根目录解析（StorageRootSchema 校验 GHWATCH_ROOT，相对路径以 cwd 为基准）
    ├── schema.ts           # StoredWatchlist / StoredRepo 的 zod schema
    ├── mapping.ts          # StoredRepo ↔ TrackedRepo 显式映射（未知字段在此保/还）
    ├── read.ts             # 读取 → ReadOutcome（两阶段：版本闸门 → 形状闸门）
    └── write.ts            # 原子写入编排（prepare / commit 两步 + 失败清理）

tests/
├── harness.test.ts         # 已有的门禁自检，本轮不改
├── unit/
│   ├── slug.test.ts
│   ├── schema.test.ts
│   ├── paths.test.ts
│   ├── add.test.ts
│   └── exit-code.test.ts
├── integration/
│   ├── add.test.ts         # 真实临时目录 + 注入固定时钟（含读写失败的端到端用例）
│   ├── list.test.ts
│   ├── json-output.test.ts   # --json 两条命令的线上格式与顶层键一致性
│   └── atomic-write.test.ts  # 真实文件系统，只替换 commit 一步使其失败
└── e2e/
    └── streams.test.ts     # 起子进程验 stdout/stderr 分离与真实退出码
```

**Structure Decision**：按「领域 / 存储 / CLI」三层切分，依赖方向单向朝内
（`cli/` → `domain/` ← `store/`，`domain/` 不依赖任何一侧）。

这样切的理由是让 review 的四步闭环能对上文件：第一步「只看类型定义」读 `domain/errors.ts` +
`store/schema.ts` + `data-model.md`；第二步「查映射是否字段对字段」读 `store/mapping.ts`
——**未知字段的保留与还原只发生在这一个文件里**，是整个设计里最该被盯住的一处；
第三步「审边界与异常」读 `store/read.ts` + `store/write.ts` + `cli/parse-args.ts`。

不设 `services/` 层：本轮业务逻辑只有「查重后决定是新增还是幂等返回」一件事，
放进 `domain/add.ts` 作纯函数即可。多加一层只会让 review 多翻一次文件而不增加信息。

`adapters/` 与 `cli/commands/` 两个目录是拆 tasks 时补上的，起因是初版树有两处落点缺失
（真实端口实现无处安放；两条命令的编排若都写进 `run.ts` 则无法并发施工）。
两者都只是**文件位置**的补充，**未改动 data-model.md 里任何已裁决的导出签名** ——
`runCli(argv, ports)` 的签名与所在文件保持原样。

## 已知风险（偏差已裁决）

1. **FR-006 会拒掉 `.github` 这类真实存在的仓库。** spec 明确要求拒绝以 `.` 开头的 repo 名
   （理由是避免与路径语义混淆），但 GitHub 上 `owner/.github` 是极常见的合法仓库。
   本轮按 spec 原文实现（拒绝），**这是一处与真实 GitHub 语义的已知偏差**，不是实现 bug。
   **已裁决（所有者，analyze 后）：维持拒绝，本轮不改 FR-006。** 裁决记录落在
   spec.md 的 Assumptions，data-model.md §3 的对照表同步指向该记录，悬空项关闭。
   将来若要放行，须同时明确「repo 名可以是 `.` 开头但不能是 `.` 或 `..`」并撤掉 FR-006 中的
   「以 `.` 开头」一项——属于 spec 变更，不在 plan 阶段擅自调整。
2. **`GHWATCH_ROOT` 这个名字是本阶段取的。** FR-029 只说「覆盖存储**根目录**」，没给变量名。
   按字面取「根目录」语义：`GHWATCH_ROOT` 替换 `os.homedir()` 的位置，
   完整路径仍是 `<root>/.ghwatch/watchlist.json`。若所有者更想要「变量直接指向工具目录本身」
   （即 `<GHWATCH_HOME>/watchlist.json`），说一声即可改，影响面只有 `store/paths.ts` 与两份契约。
   变量值本身现在过 `StorageRootSchema`，相对路径以 `Ports.cwd` 为基准（research.md R-14）。
3. **e2e smoke 测试起子进程，是本轮唯一有环境依赖的测试。** 它走 `npx tsx src/cli.ts`。
   若在 CI 或别的机器上不稳，优先砍它而不是砍集成测试——它验的 FR-021 流分离在集成层
   已由注入的 `OutputSink` 覆盖了九成，子进程只是补上「真实 fd 1/2 确实分开」这最后一寸。

## Complexity Tracking

> Constitution Check 无违规项，本节留空。
