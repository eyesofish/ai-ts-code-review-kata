---

description: "Task list for 本地追踪清单管理（add / list）"
---

# Tasks: 本地追踪清单管理（add / list）

**Input**: Design documents from `/specs/001-local-watchlist/`

**Prerequisites**: plan.md、spec.md（已定稿）、research.md、data-model.md、contracts/、quickstart.md

**Tests**: 本 feature **明确需要测试**。依据：spec.md 的 SC-002 要求 26 条边界条目全部有确定输出、
SC-004 经 clarify 第 4 问改为「可自动化验证」、quickstart.md 场景十一点名由自动化测试覆盖。
文案断言粒度按 FR-031 —— 断言关键要素，不逐字比对。

**Organization**: 按用户故事分阶段。但本 feature 有一处结构性例外，见下方「本 feature 的故事独立性边界」。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并发执行（文件路径互不重叠、且所依赖任务已完成）
- **[Story]**: 所属用户故事（US1 / US2 / US3）
- 所有任务都带确切文件路径

## Path Conventions

单包项目：源码在 `src/`，测试在 `tests/`，均位于仓库根。完整目录树见 plan.md「Source Code」。

---

## 施工纪律（动笔前必读，违反即返工）

来自 CLAUDE.md 与宪法，对本轮每个任务都有效：

- **相对导入必须带 `.js` 后缀**（ESM + `moduleResolution: nodenext`），即使源文件是 `.ts`。
- **仅用于类型的导入写 `import type { ... }`**（`verbatimModuleSyntax`）。
- **禁止一切类型断言**、`any`、`!`、`@ts-` 注释。`eslint-disable` 注释写了不生效。
- **所有 `export` 函数必须显式标注全部参数与返回值类型**。
- **`JSON.parse` 的结果必须接成 `const raw: unknown = ...`**（research.md R-02）。
- **禁用 zod 4 已废弃 API**：`.passthrough()`、`.format()`、`.flatten()`、
  `z.string().datetime()`。替代写法见 research.md R-01 —— 用了就是 lint 红。
- **data-model.md 的导出签名是契约**，不得擅自修改。plan.md「所有者 review 后的契约变更」
  列的六点是**已裁决清单**，不得以「更简洁」「收紧签名」「少一次解析」为由改动。
- 发现设计产物自相矛盾，回报主会话，不要自行拍板。

---

## 本 feature 的故事独立性边界（结构性例外，必须先理解）

spec-kit 默认每个用户故事可独立实现、独立交付。本 feature 做不到严格独立，原因是**门禁**：
`@typescript-eslint/switch-exhaustiveness-check` 使任何对 `ParsedCommand` 或
`CommandPayload` 的 `switch` **必须一次覆盖全部分支**。`runCli` 要分派 add 与 list 两条命令，
所以它无法只实现 US1 的那一半——写一半就是 lint 红。

应对办法（已体现在下面的阶段划分里）：

1. 每条命令的编排各自独占一个文件（`src/cli/commands/add.ts` / `list.ts`），US1 与 US2 因此
   **文件不重叠、可并发施工**。
2. **US1 与 US2 的集成测试直接调 `handleAdd` / `handleList`，不经过 `runCli`**。
   这样两个故事各自仍可独立验证，不必等 CLI 装配完成。
3. `runCli` 与 `src/cli.ts` 的装配单独成 Phase 5（跨故事），排在 US1 + US2 之后。
4. US3（机器可读输出）因此排在 Phase 6 —— 它要改 `run.ts` 的渲染选择，必须等装配落地。

---

## Phase 1: Setup（共享基础设施）

**Purpose**: 目录骨架。本仓库的 tsconfig / eslint / vitest 已在 bootstrap 轮配好，
**本阶段不得新增或修改任何配置文件**。

- [ ] T001 创建源码与测试目录骨架：`src/domain/`、`src/store/`、`src/adapters/`、`src/cli/commands/`、`tests/unit/`、`tests/integration/`、`tests/e2e/`（不新增配置文件，不改 `package.json`、`tsconfig*.json`、`eslint.config.js`）

---

## Phase 2: Foundational（阻塞所有用户故事）

**Purpose**: 类型层、领域基元、存储层、端口与 CLI 外壳。三个故事都依赖它。

**⚠️ CRITICAL**: 本阶段未完成前，任何用户故事不得开工。

- [ ] T002 [P] 实现 `src/domain/errors.ts`：`CorruptReason`、`IoOperation`、`AppError` 五分支联合、`NarrowedThrown`、`narrowThrown(e: unknown)` 与其内部的 `ErrnoLikeSchema`。字段约束以 data-model.md §5 为准，逐个点名：`AppError.invalid-input.expected` / `.received` / `.hint`、`AppError.watchlist-corrupt.path` / `.reason`、`AppError.watchlist-version-unsupported.path` / `.found` / `.supported`、`AppError.io-failure.path` / `.operation` / `.code` / `.message`、`AppError.internal.detail`、`CorruptReason.invalid-json.message`、`CorruptReason.shape-mismatch.issues`。两个 `.path` 字段不是可选的装饰——FR-015 与 FR-030 都要求诊断里出现**存储文件完整路径**。`ErrnoLikeSchema` 用 `z.object`（不是 `looseObject`，理由见 research.md R-06 的实测说明）。`narrowThrown` 是全仓库所有 `catch` 块的唯一出口（research.md R-06），禁止在别处写 `instanceof` 收窄链
- [ ] T003 [P] 实现 `src/domain/time.ts`：`IsoTimestampSchema` 与 `IsoTimestamp`。约束见 data-model.md `TrackedRepo.addedAt` 与 `StoredRepo.addedAt` —— 用 `z.iso.datetime()` 加 `.brand<'IsoTimestamp'>()`，默认只接受 `Z` 结尾、拒绝 `+08:00` 偏移；注释写明「不转 `Date`」的理由（research.md R-09）
- [ ] T004 实现 `src/domain/slug.ts`：`OWNER_SEGMENT_SOURCE` / `REPO_SEGMENT_SOURCE` 两个正则源常量、`notDotPrefixed`、四个段 schema（`CanonicalOwner` / `CanonicalRepo` / `DisplayOwner` / `DisplayRepo`）、`CanonicalSlugSchema`、`DisplaySlugSchema`、`RepoIdentity`、`RepoInputOutcome`、`parseRepoInput`。约束见 data-model.md §2 与 `TrackedRepo.canonical`、`TrackedRepo.display`、`RepoIdentity.canonical`、`RepoIdentity.display`。**两点硬性要求**：(a) `DisplaySlugSchema` 必须有自己的 `z.tuple`，不得委托 `CanonicalSlugSchema`（research.md R-13，已裁决）；(b) `parseRepoInput` 不得把 zod 的 issue message 转发给用户，`invalid-input` 三字段自己写死中文（research.md R-12）。依赖 T002
- [ ] T005 [P] 实现 `src/ports.ts`：`Clock`、`EnvReader`、`OutputSink`、`ReadTextOutcome`、`StepOutcome`、`PreparedWrite`、`PrepareOutcome`、`FileIo`、`Ports`（含 `homeDir` **与 `cwd`**）。签名照 data-model.md §7 原样。端口一律返回联合类型而不抛异常。`cwd` 与 `homeDir` 同理由：相对路径的解析基准由调用方传入，实现里**不得**出现 `process.cwd()`（research.md R-14）。依赖 T003
- [ ] T006 实现 `src/domain/tracked-repo.ts`：`TrackedRepo`、`sortByCanonical`、`findByCanonical`。字段见 data-model.md `TrackedRepo.canonical` / `TrackedRepo.display` / `TrackedRepo.addedAt`。排序必须用 `<` / `>` 直接比较，**禁用 `localeCompare`**，并在注释里写明「码元顺序与码位顺序在本取值域等价，前提是 FR-006 的 ASCII 约束」（research.md R-05）。依赖 T003、T004
- [ ] T007 实现 `src/store/schema.ts`：`CURRENT_WATCHLIST_VERSION`、`SUPPORTED_WATCHLIST_VERSIONS`、`KNOWN_REPO_KEYS`、`KNOWN_WATCHLIST_KEYS`、`StoredRepo`、`StoredWatchlist`、`AnyRecordSchema`、`KnownRepoFieldsSchema`、`WatchlistParseOutcome`、`parseWatchlist`、`serializeWatchlist`。约束见 data-model.md `StoredRepo.canonical` / `.display` / `.addedAt` / `.unknownFields` 与 `StoredWatchlist.version` / `.repos` / `.unknownFields`。**三点硬性要求**：(a) 校验顺序为 record → 版本闸门 → repos 逐条 → 跨字段比对，顺序不可调换（research.md R-07/R-08）；(b) `version` 必须解成 `z.number().int()`，**禁用 `z.literal`**；(c) `AnyRecordSchema` 不加挡数组的 `.refine`（`z.record` 已覆盖，已裁决撤除）；(d) `corrupt(shape-mismatch)` 的 `issues` **必须带上出错记录的下标**，让用户一眼看出是第几条记录坏了（data-model.md §4、contracts/watchlist-file.md §5）。依赖 T002、T003、T004
- [ ] T008 实现 `src/store/mapping.ts`：`toTrackedRepo`、`toStoredRepo`、`toTrackedRepos`、`appendRepo`、`emptyWatchlist`、`omitKeys`。`StoredRepo.unknownFields` 与 `StoredWatchlist.unknownFields` 的保留与还原**只允许发生在本文件**（data-model.md §4、research.md R-10）；`toStoredRepo` 为新记录把 `unknownFields` 置空对象而非 `undefined`。依赖 T006、T007
- [ ] T009 [P] 实现 `src/store/paths.ts`：`STORAGE_ROOT_ENV`（值为 `GHWATCH_ROOT`）、`DATA_DIR_NAME`、`WATCHLIST_FILE_NAME`、`StorageRootSchema`、`StorageLayout`、`StorageLayoutOutcome`、`resolveStorageLayout(env, homeDir, cwd)`。字段见 data-model.md `StorageLayout.rootDir` / `.dataDir` / `.filePath`。**三点硬性要求**：(a) `StorageRootSchema = z.string().trim().min(1)` —— 环境变量是宪法原则 IV / FR-017 点名的三条外部入口之一，必须过 schema，不得只写手搓的空白判断（research.md R-14）；(b) 环境变量**未设置**时直接用 `homeDir`，**不过 schema**（「未设置」是默认行为，「设了非法值」才是错误）；设为空串或纯空白必须**拒绝并报 `invalid-input`**，绝不静默回退（FR-029）；(c) 相对路径以传入的 `cwd` 为基准解析（`path.resolve(cwd, root)`），实现里**不得出现 `process.cwd()`**。依赖 T002、T005
- [ ] T010 实现 `src/store/read.ts`：`ReadOutcome` 三分支与 `loadWatchlist`。判定顺序严格照 research.md R-08：ENOENT → `absent`；其他 errno → `io-failure`；0 字节 → `corrupt(empty-file)`；JSON 失败 → `corrupt(invalid-json)`；再交 `parseWatchlist`。`absent` 必须单独成分支，不得直接返回空清单（已裁决保留）。依赖 T002、T005、T007
- [ ] T011 实现 `src/store/write.ts`：`WriteOutcome` 与 `saveWatchlist`，编排 `ensureDir → prepare → commit`，任一步失败都走 `discard` 清理并返回 `io-failure`；`discard` 自身失败只记录、不覆盖原始错误。依赖 T002、T005、T007、T009
- [ ] T012 [P] 实现 `src/adapters/node-ports.ts`：`Clock` / `EnvReader` / `OutputSink` / `FileIo` 的真实实现。`FileIo.prepare` 在**目标文件同目录**建唯一命名临时文件、写入后 `filehandle.sync()` 再关闭；`commit` 用 `fs.rename` 覆盖；不对目录做 `fsync`（Windows 不支持，且那是持久性不是原子性）。errno 收窄只在本文件发生，一律经 `narrowThrown`。细节见 research.md R-03、R-04。依赖 T002、T005
- [ ] T013 [P] 实现 `src/cli/parse-args.ts`：`ParsedCommand`、`ParseArgvOutcome`、`parseArgv`。用 `node:util` 的 `parseArgs`，配置 `{ strict: true, allowPositionals: true, options: { json: { type: 'boolean' } } }`，整段包 `try/catch` 并经 `narrowThrown` 映射为 `invalid-input`。字段见 data-model.md `ParsedCommand.input` / `.json`。四类拒绝：无子命令、子命令不认识、`add` 位置参数不是恰好一个、未知选项。拒绝清单见 contracts/cli-contract.md §1。依赖 T002
- [ ] T014 [P] 在 `src/cli/run.ts` 中**仅声明类型**：`CommandPayload`（`added` / `already-tracked` / `listed` 三分支）与 `CliResult`（`ok` / `failed`）。`runCli` 的实现留到 T028 —— 这样两条命令的编排文件能先于装配开工。签名照 data-model.md §6 原样。依赖 T002、T006
- [ ] T015 [P] 实现 `src/cli/render.ts` 的 `renderHuman(payload)` 与 `renderDiagnostic(error)`。`renderHuman` 必须一次覆盖 `CommandPayload` 全部三个 tag（`switch-exhaustiveness-check` 强制）。文案全中文（FR-031），要素清单见 contracts/cli-contract.md §4：成功要有展示名；`already-tracked` 要回放**原有**添加时间；空清单要有「尚无追踪仓库」加可照抄的添加方法；诊断要有问题性质 + 存储文件完整路径 + 期望/实际。`renderJson` 留到 T030。依赖 T002、T006、T014
- [ ] T016 [P] 实现 `src/cli/exit-code.ts`：`ExitCode` 与 `exitCodeOf`。用 `switch` over tag，映射表见 data-model.md §5 末与 contracts/cli-contract.md §2（0/1/2/3/4/5）。**退出码字面量只允许出现在本文件**。依赖 T002、T014
- [ ] T017 [P] 写 `tests/unit/slug.test.ts`：覆盖 data-model.md §3 的输入对照表全部 11 行（含 owner 段连字符那一行 —— `-bad/x`、`bad-/x`、`a--b/x` 均拒），外加 R-13 的同形字反例（`U+212A` 开头的展示名必须被拒）。依赖 T004
- [ ] T018 [P] 写 `tests/unit/schema.test.ts`：覆盖 contracts/watchlist-file.md §5 状态判定表中与解析相关的全部行——顶层非对象、`version` 缺失/非整数、`version` 不受支持、`repos` 非数组、记录字段缺失/类型错、`display.toLowerCase() !== canonical`、未知字段保留往返、键序稳定。外加一条：`repos` 里第 2 条记录坏掉时，`shape-mismatch` 的 `issues` 里**能定位到是第几条**（对应 T007 的第 (d) 条要求）。依赖 T007
- [ ] T019 [P] 写 `tests/unit/paths.test.ts`：环境变量未设置 / 空串 / 纯空白 / 相对路径 / 首尾带空白的绝对路径五种情形。断言：空串与纯空白被拒且**不回退到传入的 homeDir**；未设置时走 `homeDir` 且不报错；首尾空白被 `trim` 掉（`'  C:/tmp  '` → `C:/tmp`）；同一个相对路径配**两个不同的 `cwd`** 解出两个不同的 `filePath` —— 这条是在钉「基准来自参数而不是 `process.cwd()`」，所以测试本身**不得**改动进程工作目录。依赖 T009
- [ ] T020 [P] 写 `tests/unit/exit-code.test.ts`：六个退出码逐一断言，含成功路径为 0。依赖 T016

**Checkpoint**: 类型层、存储层、端口与 CLI 外壳就绪，三个故事可开工（US1 与 US2 文件不重叠，可并发）。

---

## Phase 3: User Story 1 - 把一个仓库加入追踪清单 (Priority: P1) 🎯 MVP

**Goal**: 用户一条命令把仓库写进本地清单，零前置步骤；重复添加幂等且不改动已有记录。

**Independent Test**: 在从未运行过本工具的临时目录上调 `handleAdd` 一次，检查清单文件出现该记录；
再调一次，检查仍只有一条且 `addedAt` 未被刷新。**不依赖 `runCli`，不依赖 list 命令。**

### Implementation for User Story 1

- [ ] T021 [P] [US1] 实现 `src/domain/add.ts`：`AddDecision`（`insert` / `already-tracked`）与 `decideAdd(existing, candidate, now)`。命中已有记录必须返回 `existing` **原件**，绝不用 `now` 重建（FR-009）。`now` 参数与 `already-tracked` 分支同处一个签名是**已裁决保留**的张力点，不得拆分或改成惰性回调（plan.md 已裁决清单）。依赖 T006
- [ ] T022 [US1] 实现 `src/cli/commands/add.ts` 的 `handleAdd(command, ports): Promise<CliResult>`：`parseRepoInput` → `resolveStorageLayout` → `loadWatchlist`（`absent` 时用 `emptyWatchlist()`）→ `decideAdd` → `insert` 走 `appendRepo` + `saveWatchlist`，`already-tracked` **不写盘**。任一失败分支都不得写盘（FR-012）。依赖 T008、T009、T010、T011、T014、T021

### Tests for User Story 1

- [ ] T023 [P] [US1] 写 `tests/unit/add.test.ts`：`decideAdd` 的两个分支，重点断言 `already-tracked` 返回的是 `existing` 原件且 `addedAt` 等于首次值（SC-007）。依赖 T021
- [ ] T024 [US1] 写 `tests/integration/add.test.ts`：在 `fs.mkdtemp` 临时目录上注入固定时钟跑 `handleAdd`，覆盖 spec.md US1 验收场景 1–9 —— 零配置首次添加、幂等重复、仅大小写不同、缺斜杠拒绝、URL 形式、文件损坏不覆盖、未知字段保留、环境变量空值拒绝且不污染传入 homeDir、版本不受支持退出码区别于损坏。文案断言只查关键要素（FR-031）。**外加两条 IO 失败用例**（覆盖 spec Edge Cases 的「存储文件无读权限」「存储目录无写权限」与 SC-002 的 100% 口径）：分别注入 `FileIo.readText → io-failure` 与 `FileIo.ensureDir → io-failure`，断言 `CliResult` 为 `failed` + `io-failure`、`exitCodeOf(result) === 4`、且已有清单文件内容逐字节不变。**不要用 `fs.chmod` 造权限失败** —— Windows 上它只能切只读位，造不出读失败的 `EACCES`，那样写出来的是一条在开发机上无声失效的测试；端口注入是这条边界唯一确定可测的缝隙。依赖 T012、T016、T022
- [ ] T025 [P] [US1] 写 `tests/integration/atomic-write.test.ts`：覆盖 US1 场景 10 与 SC-004。经 `handleAdd` 跑完整添加流程，用真实 `node-ports` 但**只替换 `commit` 一步**使其返回 `io-failure`，断言目标文件与写入前**逐字节相同**、临时文件无残留、结果为 `io-failure`、**且 `exitCodeOf(result) === 4`**，重复执行结果一致（不得用 `sleep` 或时序巧合）。断到退出码是因为 spec US1 场景 10 与 quickstart 场景十一要的都是「以 IO 失败**退出码**结束」，只断 `io-failure` 对不上原文。`prepare` 与 `discard` 必须跑在真实文件系统上——否则断言验的是假东西。依赖 T011、T012、T016、T022

**Checkpoint**: US1 可独立验证。此时 add 的全部领域与存储行为已可断言，CLI 尚未装配。

---

## Phase 4: User Story 2 - 查看已追踪的仓库 (Priority: P2)

**Goal**: 列出当前追踪的仓库与加入时间，空清单给出明确提示且不创建文件。

**Independent Test**: 空目录上调 `handleList`，断言得到 `listed` 空集合且**文件系统无任何新增文件**；
再放入 3 条记录，断言全部列出且顺序为规范标识升序。**不依赖 `runCli`，不依赖 add 命令。**

### Implementation for User Story 2

- [ ] T026 [US2] 实现 `src/cli/commands/list.ts` 的 `handleList(command, ports): Promise<CliResult>`：`resolveStorageLayout` → `loadWatchlist` → `absent` 与空 `repos` 都产出 `listed` 空集合（FR-013 / FR-022）→ `toTrackedRepos` → `sortByCanonical`。**读取路径一律不得创建目录或文件**。依赖 T008、T009、T010、T014

### Tests for User Story 2

- [ ] T027 [US2] 写 `tests/integration/list.test.ts`：覆盖 spec.md US2 验收场景 1–4 —— 存储不存在时输出「尚无追踪仓库」且 `Test-Path` 级别确认**未创建任何文件**、`repos: []` 行为与之一致、3 条记录按规范标识升序（断言 `microsoft/typescript` 排在 `vercel/next.js` 之前，与添加先后无关，FR-023）、0 字节文件判为损坏退出码 3。**外加一条 IO 失败用例**：注入 `FileIo.readText → io-failure`，断言 `io-failure` + `exitCodeOf(result) === 4`（与退出码 3 明确区分，FR-020），且读取路径**仍未创建任何文件**。依赖 T012、T016、T026

**Checkpoint**: US1 与 US2 均可独立验证。

---

## Phase 5: CLI 装配（跨故事，非用户故事阶段）

**Purpose**: 把两条命令接到真实进程边界。本阶段**不含故事标签**——它同时服务 US1 与 US2，
且因 `switch-exhaustiveness-check` 无法只装配其中一条（见「故事独立性边界」）。

- [ ] T028 在 `src/cli/run.ts` 中实现 `runCli(argv, ports)`：`parseArgv` → 对 `ParsedCommand` 穷尽分派到 `handleAdd` / `handleList` → 渲染 → 写流。**输出纪律（FR-026）**：渲染结果先拼成完整字符串，**只有成功才写 stdout**；失败路径只写 stderr，stdout 一个字节都不输出。依赖 T013、T015、T022、T026
- [ ] T029 实现 `src/cli.ts` 入口：首行执行一次 `z.config(z.locales.zhCN())`（research.md R-12）→ 用 `node-ports` 装配真实 `Ports`（`os.homedir()` 传入 `homeDir`，`process.cwd()` 传入 `cwd`）→ `runCli` → `exitCodeOf` → `process.exit`。`process.cwd()` 与 `os.homedir()` **只允许在这一个文件里出现**（research.md R-14）。入口不得出现业务逻辑，也不得出现退出码字面量。依赖 T005、T012、T016、T028

**Checkpoint**: `npm run dev -- add <repo>` 与 `npm run dev -- list` 可真实运行。

---

## Phase 6: User Story 3 - 以机器可读格式输出结果 (Priority: P3)

**Goal**: `--json` 下输出单一可解析结构，`add` 带结果判别字段，空清单与非空顶层键一致。

**Independent Test**: 空清单与非空清单分别取 `list --json`，确认均可一次 `JSON.parse` 且顶层键集合相同；
连续两次 `add --json` 同一仓库，确认 `result` 分别为 `added` 与 `already-tracked`。

> 排在 Phase 5 之后而非按优先级紧随 US2：它要改 `run.ts` 的渲染选择，必须等装配落地。

### Implementation for User Story 3

- [ ] T030 [US3] 在 `src/cli/render.ts` 增加 `renderJson(payload)`：线上格式严格照 contracts/cli-contract.md §5 —— `list` 为 `{ "repos": [...] }`（空/非空顶层键完全一致，FR-024）、`add` 为 `{ "result": "added" | "already-tracked", "repo": {...} }`。内部 `tag` 到线上 `result` 的改名**只允许发生在本函数**，并在注释写明这是故意暴露的映射点。输出不得混入任何人类可读文字（FR-025）。依赖 T014、T015
- [ ] T031 [US3] 在 `src/cli/run.ts` 接入渲染选择：按 `ParsedCommand.json` 决定走 `renderHuman` 还是 `renderJson`。失败路径**无论哪种模式**都只写 stderr、stdout 留空——不输出 JSON 错误对象（contracts/cli-contract.md §5 末）。依赖 T028、T030

### Tests for User Story 3

- [ ] T032 [US3] 写 `tests/integration/json-output.test.ts`：覆盖 spec.md US3 验收场景 1–5 —— 空清单与非空清单的 `list --json` 顶层键集合相同且均可解析、记录三字段齐全、`add --json` 两次的 `result` 不同且退出码均为 0、错误时 stdout 为空字节且 stderr 有诊断、JSON 输出不含人类可读提示文字。依赖 T012、T031

**Checkpoint**: 三个故事全部可独立验证。

---

## Phase 7: Polish & Cross-Cutting Concerns

- [ ] T033 [P] 写 `tests/e2e/streams.test.ts`：`spawn` 子进程跑 `npx tsx src/cli.ts`，验真实 fd 1/2 分离与真实退出码（FR-021 / SC-006）。成功时 stdout 有内容、stderr 空；失败时 stdout 为 **0 字节**、stderr 有诊断。这是本轮唯一有环境依赖的测试，不稳时优先砍它而非砍集成测试（plan.md 风险 3）。依赖 T029
- [ ] T034 按 quickstart.md 场景一至十手工走查一遍，逐条核对退出码与输出要素；用 `GHWATCH_ROOT` 指向临时目录，不得污染真实主目录。依赖 T029、T031
- [ ] T035 跑全量 `npm run verify`（typecheck + lint + test）三项全绿，并核对 `package.json` 的 `dependencies` 仍然只有 `zod` 一项、`tsconfig*.json` 与 `eslint.config.js` 未被改动。依赖 T033、T034。**注意这不是本轮最后一道门禁**，见 Phase 8

---

## Phase 8: 本轮收尾（主会话独占）

**Purpose**: 兑现 `.specify/memory/constitution.md`「Kata 训练协议 · 阶段一」对第 1–3 轮规定的收尾义务。
本轮编号 001，在该阶段的覆盖范围内。

**执行者限制（硬性）**：本阶段由主会话亲手执行，**不得下放 sub-agent**，也不得写进任何 sub-agent 的
任务描述。`.kata/` 整个目录对 sub-agent 关闭（CLAUDE.md「Kata 协议与并发施工的交界」）。
收尾动作的具体内容按协议处理、**不落在本文件里** —— 本文件是施工文档，会被 sub-agent 读到。

- [ ] T036 按宪法「Kata 训练协议 · 阶段一」完成本轮收尾，产物写入 `.kata/answers/001.sealed.md`（该文件不入库），随后**重跑** `npm run verify`，确认 typecheck + lint + test 三项仍全绿。**本轮交付以这一次的绿为准**；若收尾动作使任一项变红，必须调整收尾动作，不得放宽 `tsconfig.json` / `eslint.config.js`，也不得改动既有测试。依赖 T035

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 Setup**：无依赖
- **Phase 2 Foundational**：依赖 Phase 1 —— **阻塞全部用户故事**
- **Phase 3 US1 / Phase 4 US2**：均依赖 Phase 2；两者文件不重叠，**可并发**
- **Phase 5 CLI 装配**：依赖 US1 + US2 两者的编排文件（`switch` 必须一次覆盖两条命令）
- **Phase 6 US3**：依赖 Phase 5
- **Phase 7 Polish**：依赖 Phase 5 + Phase 6
- **Phase 8 收尾**：依赖 Phase 7 全部完成 —— 主会话独占，**本轮最终门禁在此**

### 文件级依赖要点（并发派发的安全边界）

| 文件 | 由谁产出 | 谁会再改它 |
| --- | --- | --- |
| `src/cli/run.ts` | T014（仅类型） | T028（加 `runCli`）、T031（加渲染选择）——**三者必须串行，不得并发派发** |
| `src/cli/render.ts` | T015（human + diagnostic） | T030（加 `renderJson`）——**串行** |
| 其余文件 | 各自一个任务 | 无人再改 |

两个会被二次改动的文件就是上表这两个。派发 sub-agent 时，凡任务触及
`run.ts` 或 `render.ts`，必须确认前一个改它的任务已完成。

### Parallel Opportunities

`[P]` 的前提是**文件不重叠 ＋ 前置已返回**，两条缺一不可。按这两条算出来的批次是：

- Phase 2 共六批（批内文件互不重叠，且前置都在更早的批次里）：
  1. **T002、T003** —— T001 之后无任何前置
  2. **T004、T005、T013** —— 前置分别是 T002 / T003 / T002
  3. **T006、T009、T012、T017**
  4. **T007、T014、T019**
  5. **T008、T010、T011、T015、T016、T018**
  6. **T020**
- Phase 3 与 Phase 4 可**整体并发**（US1 动 `domain/add.ts` + `cli/commands/add.ts`，
  US2 动 `cli/commands/list.ts`）。
- Phase 3 内：**T021 必须先行**（T023 测的就是它的产出，不能与它同批）；T021 返回后 T023 可开工；
  T024 与 T025 都等 T022，两者文件不重叠、可并发。

---

## Parallel Example: Phase 2 的前两批

一批里不能混进「前置就在同一批」的任务 —— 那不是并发，是撞依赖。

```text
# 第一批：T001 之后无任何前置，文件不重叠，一次派发
Task: T002 实现 src/domain/errors.ts
Task: T003 实现 src/domain/time.ts

# 第二批：等第一批两个都返回、主会话对账完签名之后再派发
Task: T004 实现 src/domain/slug.ts         （前置 T002）
Task: T005 实现 src/ports.ts               （前置 T003）
Task: T013 实现 src/cli/parse-args.ts      （前置 T002）
```

## Parallel Example: US1 与 US2 并发

```text
# 两条命令的编排文件互不重叠
Task: T022 实现 src/cli/commands/add.ts   [US1]
Task: T026 实现 src/cli/commands/list.ts  [US2]
```

---

## Implementation Strategy

### MVP First（只做 US1）

1. Phase 1 Setup
2. Phase 2 Foundational（**关键路径，阻塞一切**）
3. Phase 3 US1
4. **停下验证**：跑 `tests/unit/add.test.ts`、`tests/integration/add.test.ts`、
   `tests/integration/atomic-write.test.ts`，确认 add 的领域与存储行为全部成立
5. 此时还没有可运行的 CLI —— 若要能手敲命令，需补 Phase 4 + Phase 5
   （门禁不允许只装配一条命令，见「故事独立性边界」）

### Incremental Delivery

1. Setup + Foundational → 地基就绪
2. US1 → 独立验证（MVP 的领域能力）
3. US2 → 独立验证
4. Phase 5 装配 → 命令可真实运行
5. US3 → 机器可读输出可用
6. Polish → e2e + quickstart + 全量门禁
7. 收尾 → 按协议收尾并重跑门禁（主会话独占，见 Phase 8）

### 并发施工策略（按 CLAUDE.md 的分层调度）

1. 主会话读本文件的依赖关系，拆出可并行单元
2. Phase 2 按「Parallel Opportunities」列的**六批**派发 `ts-implementer`，
   每批内文件不重叠**且前置已返回** —— 不要把前置和后继塞进同一批
3. Phase 3 与 Phase 4 的两个编排文件（T022 / T026）同批派发；T021 须先于 T023
4. Phase 5 起串行（都触及 `run.ts`）
5. 每批返回后，主会话把 sub-agent 回传的 `exports` 签名与 data-model.md 对账，
   有偏移由主会话修正，不让偏移流进 review
6. 全量 `npm run verify` 由主会话跑，sub-agent 自检通过 ≠ 交付达标

---

## Notes

- `[P]` = 文件路径互不重叠且依赖已就绪。**文件重叠的任务绝不并发派发**（见文件级依赖表）。
- `tests/harness.test.ts` 是门禁自检，**本轮不改**。
- `.kata/` 整个目录对 sub-agent 关闭，只有主会话可写。
- 测试文案断言只查关键要素，不逐字比对、不用快照（FR-031 / clarify 第 5 问）。
- 本轮**不实现** `RemoteRepo`、不发任何网络请求、不加文件锁、不加 `--help` / `--version`、
  不加彩色输出、不实现版本迁移。
- 每个任务或一组逻辑任务完成后提交一次；在任一 Checkpoint 可停下独立验证。
