# Quickstart: 验证本地追踪清单管理

本文件是**验证手册**，不是实现说明。实现落地后照着走一遍，就能确认本轮交付达标。
类型契约见 [data-model.md](./data-model.md)，接口格式见 [contracts/](./contracts/)。

## 前置

```powershell
node --version   # 应为 v20.19+
npm install      # 依赖只有 zod（运行时）+ tsx/vitest/eslint/typescript（开发期）
```

本地运行走 `tsx`，不要指望 `node src/cli.ts` —— Node 20 不支持原生类型剥离。

**本手册一律用 `npx tsx src/cli.ts`，不用 `npm run dev --`。** 这不是风格偏好：
`npm run` 会把 `> ghwatch@0.0.0 dev` 这样的横幅写进 **stdout**，
场景十那条「失败路径 stdout 必须是 0 字节」的断言会被 npm 自己的输出直接弄假。
平时手敲着玩用 `npm run dev --` 没问题，照本手册走查请用 `npx tsx`。

## 门禁（第一道，三项全绿才算交付）

```powershell
npm run verify   # = typecheck + lint + test
```

单项排查：`npm run typecheck` · `npm run lint` · `npm run test`

`npm run lint` 的两类高频红（都在 research.md 有记录，不要靠猜）：

- 用了 zod 4 已废弃的 API（`.passthrough()` / `.format()` / `z.string().datetime()`）
  → `no-deprecated`。替代写法见 R-01。
- `JSON.parse()` 的 `any` 流出去了 → `no-unsafe-*`。必须写
  `const raw: unknown = JSON.parse(text)`，见 R-02。

## 隔离环境（别污染你的真实主目录）

所有手工验证都加 `GHWATCH_ROOT`，指向一个临时目录：

```powershell
$env:GHWATCH_ROOT = "$env:TEMP\ghwatch-manual"
Remove-Item -Recurse -Force $env:GHWATCH_ROOT -ErrorAction SilentlyContinue
```

清单文件会落在 `$env:GHWATCH_ROOT\.ghwatch\watchlist.json`。

验完清掉：`Remove-Item Env:\GHWATCH_ROOT`

## 场景一：零配置首次添加（US1 / SC-001）

```powershell
npx tsx src/cli.ts add vercel/next.js
echo "exit=$LASTEXITCODE"
Get-Content "$env:GHWATCH_ROOT\.ghwatch\watchlist.json"
```

**预期**：退出码 0；目录与文件被自动创建，无需任何前置步骤；
文件内是 `version: 1` + 一条记录，格式见 [watchlist-file.md](./contracts/watchlist-file.md)。

## 场景二：幂等重复添加（US1 场景 2-3 / SC-007 / FR-009）

```powershell
npx tsx src/cli.ts add Vercel/Next.js       # 仅大小写不同
npx tsx src/cli.ts add vercel/next.js --json
Get-Content "$env:GHWATCH_ROOT\.ghwatch\watchlist.json"
```

**预期**：两次都是退出码 0 并报「已在追踪中」；JSON 输出里 `result` 为 `already-tracked`；
文件里**始终只有一条记录**，且 `addedAt` 仍是首次添加的时刻（**不被刷新**）、
`display` 仍是首次输入的大小写。

## 场景三：列出与顺序（US2 / FR-023）

```powershell
npx tsx src/cli.ts add microsoft/TypeScript
npx tsx src/cli.ts list
npx tsx src/cli.ts list --json
```

**预期**：`microsoft/typescript` 排在 `vercel/next.js` **之前**——按规范标识升序，
与添加先后无关。两种输出顺序一致。

## 场景四：空清单（US2 场景 1 / FR-022）

```powershell
Remove-Item -Recurse -Force "$env:GHWATCH_ROOT\.ghwatch"
npx tsx src/cli.ts list
echo "exit=$LASTEXITCODE"
Test-Path "$env:GHWATCH_ROOT\.ghwatch\watchlist.json"
```

**预期**：退出码 0；输出明确的「尚无追踪仓库」加添加方法；
`Test-Path` 返回 `False` —— **列出不得创建任何文件**。

## 场景五：输入拒绝（FR-007 / FR-001 / FR-003 / FR-006）

逐条跑，每条都应是退出码 2、诊断走 stderr、清单内容不变：

```powershell
npx tsx src/cli.ts add vercel                   # 缺斜杠
npx tsx src/cli.ts add a/b/c                    # 多于一个斜杠
npx tsx src/cli.ts add "  "                     # 纯空白
npx tsx src/cli.ts add https://gitlab.com/a/b   # 非 github.com
npx tsx src/cli.ts add "a b/c"                  # 非法字符
npx tsx src/cli.ts                              # 没有子命令
npx tsx src/cli.ts list --verbose               # 未知选项
```

顺便验两条能通过的：

```powershell
npx tsx src/cli.ts add "  vercel/next.js  "                  # 去两端空白后合法
npx tsx src/cli.ts add https://github.com/vercel/next.js.git # URL + .git 后缀
```

> `npx tsx src/cli.ts add owner/.github` 会被**拒绝**。这是 spec FR-006 规定的行为，
> 与真实 GitHub 语义的已知偏差，不是 bug —— 所有者已裁决**维持拒绝**
> （见 spec.md Assumptions 与 plan.md 风险 1）。

## 场景六：清单损坏不被覆盖（US1 场景 6 / US2 场景 4 / SC-003 / FR-015）

```powershell
$f = "$env:GHWATCH_ROOT\.ghwatch\watchlist.json"

# 6a 非法 JSON
Set-Content $f "{ not json"
npx tsx src/cli.ts add a/b ; echo "exit=$LASTEXITCODE"
Get-Content $f          # 必须原样不变

# 6b 0 字节
Clear-Content $f
npx tsx src/cli.ts list ; echo "exit=$LASTEXITCODE"

# 6c 形状不符
Set-Content $f '{"version":1,"repos":[{"canonical":"a/b"}]}'
npx tsx src/cli.ts list ; echo "exit=$LASTEXITCODE"
```

**预期**：三者退出码都是 3；诊断里有**文件完整路径**与问题性质；
文件内容在命令执行后**完全不变**；不输出调用栈。
6b 的诊断要能让人看出是「0 字节」而不是含糊的 JSON 语法错误。

## 场景七：版本不受支持（US1 场景 9 / FR-030）

```powershell
Set-Content $f '{"version":2,"repos":[]}'
npx tsx src/cli.ts list ; echo "exit=$LASTEXITCODE"
npx tsx src/cli.ts add a/b ; echo "exit=$LASTEXITCODE"
Get-Content $f
```

**预期**：退出码 **5**（不是 3）；诊断里有文件路径、实际版本号、本版本支持的版本，
以及升级提示；文案里**不出现「损坏」字样**；文件不变。

## 场景八：未知字段保留（US1 场景 7 / FR-016）

```powershell
Set-Content $f '{"version":1,"lastSyncedAt":"2027-01-01T00:00:00.000Z","repos":[{"canonical":"vercel/next.js","display":"Vercel/Next.js","addedAt":"2026-12-05T10:00:00.000Z","stars":128000}]}'
npx tsx src/cli.ts add microsoft/TypeScript
Get-Content $f
```

**预期**：添加成功；`lastSyncedAt` 与 `stars` **仍在文件里且值不变**；
新记录正常追加。这是 review 时最该盯的一条——它的失败方式是静默的。

## 场景九：环境变量校验（US1 场景 8 / FR-029）

```powershell
$real = "$env:USERPROFILE\.ghwatch\watchlist.json"
$before = Test-Path $real

$env:GHWATCH_ROOT = ""
npx tsx src/cli.ts add a/b ; echo "exit=$LASTEXITCODE"

$env:GHWATCH_ROOT = "   "
npx tsx src/cli.ts add a/b ; echo "exit=$LASTEXITCODE"

Test-Path $real   # 必须与 $before 相同
```

**预期**：两次都是退出码 2 并说明原因；**绝不**静默回退到真实主目录。
最后那行是本场景的要点：真实主目录下不能因此多出任何文件。

顺带验一条该被**接受**的：

```powershell
$env:GHWATCH_ROOT = "  $env:TEMP\ghwatch-manual  "   # 首尾带空白
npx tsx src/cli.ts list ; echo "exit=$LASTEXITCODE"
```

**预期**：退出码 0 —— `StorageRootSchema` 先 `trim` 再判非空，首尾空白被去掉而不是报错
（research.md R-14）。「空白被去掉」与「纯空白被拒」是同一条 schema 的两面，一起验才说明它对。

## 场景十：流分离（FR-021 / SC-006）

```powershell
npx tsx src/cli.ts list --json 1> out.txt 2> err.txt
Get-Content out.txt    # 可被 JSON 解析
Get-Content err.txt    # 空

npx tsx src/cli.ts add vercel 1> out.txt 2> err.txt
Get-Content out.txt    # 必须是空文件 —— 失败路径 stdout 零输出
Get-Content err.txt    # 诊断在这里
Remove-Item out.txt, err.txt
```

**预期**：成功时 stdout 有内容、stderr 空；失败时 **stdout 是 0 字节**、stderr 有诊断。
失败时 stdout 不得出现半截 JSON。

## 场景十一：原子写入（SC-004 / FR-019）

这条不手工验，由自动化测试覆盖——手工没法在真实写入的任意瞬间杀进程，
所以 clarify 第 4 问定的方案是在写入流程的可测缝隙注入失败：

```powershell
npx vitest run tests/integration/atomic-write.test.ts
```

**该测试必须断言**：注入失败后目标文件与写入前**逐字节相同**、临时文件无残留、
`exitCodeOf(result) === 4`，且重复执行结果一致（不依赖睡眠或时序）。
退出码经 `handleAdd` + `exitCodeOf` 在进程内断言，**不起子进程** —— spec US1 场景 10 要的是
「以 IO 失败**退出码**结束」，只断一个 `io-failure` 对不上原文（tasks.md T025 同口径）。
`prepare` 与 `discard` 跑在真实文件系统上，只有 `commit` 被替换——否则断言验的是假东西。

## 全量测试

```powershell
npm run test                        # 全部
npx vitest run tests/unit           # 纯函数，无 IO
npx vitest run tests/integration    # 真实临时目录 + 注入时钟
npx vitest run tests/e2e            # 子进程 smoke，验真实 fd 分离
```

`tests/harness.test.ts` 是门禁自检，不是功能测试，本轮不改它。

## 交付检查单

- [ ] `npm run verify` 三项全绿
- [ ] 场景一至十手工走通，退出码与输出都对得上
- [ ] 场景十一的自动化测试通过
- [ ] 清单损坏 / 版本不受支持两类路径下，文件内容确认未被修改
- [ ] 未知字段在一次 `add` 往返后确认仍存在
- [ ] `package.json` 的 `dependencies` 仍然只有 `zod` 一项
- [ ] 代码里没有类型断言、没有 `any`、没有 `!`、没有 `@ts-` 注释（门禁会拦，但自己先看一眼）
