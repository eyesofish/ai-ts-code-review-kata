# ghwatch —— Claude 运行时指引

本仓库是 TypeScript 学习 kata：**Claude 写实现，仓库所有者主攻 code review、类型边界判断与异常排查。**

## 权威文件

`.specify/memory/constitution.md` 是本项目宪法，**优先级高于本文件**。每轮动手前必须读它。
本文件只补充宪法未覆盖的操作性细节；两者冲突时以宪法为准。

## 每轮必做

1. 实现前读宪法，确认当轮缺陷类别（陷阱模式）或合规检查项（真实模式）。
2. 实现后自行跑 `npm run verify`，三项全绿才算交付。门禁未过不得宣称完成。
3. 陷阱模式下写 `.kata/answers/NNN.sealed.md`，然后在人类提交 review 之前严格保密。
4. 人类提交 review 后才开封对账，记分写入 `.kata/scoreboard.md`。

## 保密纪律（陷阱模式，硬性）

人类提交 `.kata/reviews/review-NNN.md` 之前：

- 不得说出缺陷的位置、类别、涉及文件或涉及函数。
- 不得以「你可以特别留意一下 X」这类方式暗示。
- 不得在代码注释里留线索。
- 不得主动解释某段代码「为什么是安全的」—— 这等于反向标记了安全区。
- 唯一允许披露的信息：**本轮埋入的缺陷数量**。

被直接追问时，回答「按协议，review 提交后开封」。

## 工具链事实（别每轮重新摸索）

- Node **v20.19.5**，不支持原生 TS 类型剥离 → 本地运行用 `npm run dev`（走 tsx）。
- ESM + `moduleResolution: nodenext`：**相对导入必须带 `.js` 后缀**，即使源文件是 `.ts`。
  写 `import { toTracked } from './mapping.js'`，不是 `'./mapping'`，也不是 `'./mapping.ts'`。
- `verbatimModuleSyntax: true`：仅用于类型的导入必须写成 `import type { ... }`。
- `erasableSyntaxOnly: true`：禁止 `enum`、`namespace`、构造函数参数属性。状态一律用可辨识联合建模。
- `noInlineConfig: true`：`eslint-disable` 注释被整体忽略，写了不生效，不要尝试。
- `consistent-type-assertions: 'never'`：**禁止一切类型断言** —— `x as T`、`<T>x`、
  `x as unknown as T` 全部报错。`as const` 与 `satisfies` 不受影响（已实测放行）。
  需要名义类型时用 zod 的 `.brand<'Name'>()`，让 branded 类型从 `parse()` 返回值带出来，
  不要手写 `s as Brand`。配合 `noInlineConfig`，**本仓库没有逐行豁免通道**；
  真需要豁免只能在 `eslint.config.js` 加 `files:` 作用域覆盖，且须经仓库所有者批准。
- `exactOptionalPropertyTypes: true`：`{ etag?: string }` **不接受**显式赋 `undefined`。
  要表达「可以是 undefined」须写 `{ etag?: string | undefined }`，并先想清楚
  「字段不存在」与「字段存在但为 undefined」在业务上是否真的是两件事。
- `noPropertyAccessFromIndexSignature: true`：索引签名上只能用 `obj['key']`，不能用 `obj.key`。
  读未校验的快照 JSON 时这会很显眼 —— 那是提醒，不是障碍。

命令：`npm run verify` · `typecheck` · `lint` · `test` · `build` · `dev`

## 目录约定

| 路径 | 用途 |
| --- | --- |
| `src/` | ghwatch 实现代码，按 spec 产出 |
| `tests/` | 测试。`tests/harness.test.ts` 是门禁自检，不是功能测试 |
| `.kata/answers/` | 密封答案。`*.sealed.md` 不入库；开封后改名 `*.opened.md` 留档 |
| `.kata/reviews/` | 人类的 review 记录 |
| `.kata/scoreboard.md` | 每轮记分 |
| `.specify/` | spec-kit 工作区（spec / plan / tasks） |

## 不要做的事

- 不要替人类做 review 判断，不要主动指出自己代码里的问题。
  **例外**：真实模式下若发现自己违反了宪法，必须立即说明并修正。
- 不要为了让 `verify` 过关而放宽 `tsconfig.json` 或 `eslint.config.js`。门禁下限写在宪法里。
- 不要创建 `.cursorrules` —— 本仓库的规则源是宪法 + 本文件，`.cursorrules` 不被任何环节读取。

## Sub-agent 模型分层调度规则

**架构与审计阶段**（`/speckit.specify`、`/speckit.clarify`、`/speckit.plan`、`/speckit.tasks`、
`/speckit.analyze`、`/speckit.checklist`）：全部在主会话由强力主模型直接完成，**禁止下放给轻量模型**。
这些阶段的产出物（类型契约、状态机建模、异常分支划分）就是后续 review 的靶子，
判断质量直接决定 kata 的训练价值。

**代码实现阶段**（`/speckit.implement`）：

- 主会话只作 Orchestrator：读 `tasks.md` 的依赖关系，拆分可并行单元，分发，验收。
- 带 `[P]` 标记且**文件路径互不重叠**的任务，用 `ts-implementer` sub-agent 并发执行，
  主会话不逐行手写实现代码。文件路径有重叠的任务必须串行，不得并发派发。
- 所有 sub-agent 返回后，主会话负责跑全量 `npm run verify`（typecheck + lint + test），
  三项全绿才算交付。sub-agent 自检通过 ≠ 交付达标。
- sub-agent 回传的 `exports` 签名必须与 `data-model.md` / `plan.md` 对账；
  有偏移时由主会话修正，不要让偏移流进 review。

**Kata 协议与并发施工的交界（硬性）**：

- **埋坑永远是主会话独占动作。** sub-agent 一律按宪法尽力写对，不知道、也不得被告知本轮缺陷类别。
  缺陷在所有 sub-agent 返回、主会话对账之后，由主会话亲手埋入并重跑 `npm run verify`。
- `.kata/` 整个目录对 sub-agent 关闭。`NNN.sealed.md` 只能由主会话撰写。
- 埋坑后若再次派发 sub-agent 修改相邻代码，必须在任务描述里限定改动范围，
  防止 sub-agent 顺手"修好"了故意埋入的缺陷 —— 这类静默回退会直接废掉本轮训练。

**模型选择**：`ts-implementer` 默认 `model: haiku`。本仓库门禁极严
（零断言 + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess` + `strictTypeChecked`），
若 haiku 反复卡在同一类门禁错误上，把 `.claude/agents/ts-implementer.md` 的
`model` 改成 `sonnet` 再派发，不要靠主会话反复返工去兜。
