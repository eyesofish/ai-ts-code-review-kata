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

上面这些事实在 `.claude/agents/ts-implementer.md` 里有一份副本（施工员设了 `omitClaudeMd`，读不到本文件），
改这里要同步改那里。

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

## 大脑 / 双手分工（Sub-agent 调度规则）

**分工**：主会话是**大脑**（项目 settings 固定 `opus[1m]`，effort 随启动参数，所有者的 `claude` 别名带
`--effort max`），负责架构、写派发简报、对账、验收、埋坑。`ts-implementer` 是**双手**（frontmatter 定为
Haiku + `effort: low`），只照简报写代码和单测，靠门禁快速试错，不做深度推理。

> 项目 `.claude/settings.json` 里的 `modelSettings["claude-haiku-5-5"].maxEffortLevel: "low"` 是保险，不要删：
> `CLAUDE_CODE_EFFORT_LEVEL` 环境变量的优先级高于 frontmatter 的 `effort`（round-001 的施工员就是被全局设置的
> 这个变量锁在了 max），而 effort 封顶对环境变量同样生效。

**架构与审计阶段**（`/speckit.specify`、`/speckit.clarify`、`/speckit.plan`、`/speckit.tasks`、
`/speckit.analyze`、`/speckit.checklist`）：全部在主会话由强力主模型直接完成，**禁止下放给轻量模型**。
这些阶段的产出物（类型契约、状态机建模、异常分支划分）就是后续 review 的靶子，
判断质量直接决定 kata 的训练价值。

**代码实现阶段**（`/speckit.implement`）—— 主会话只作 Orchestrator，不逐行手写实现代码：

1. **派发单元 = 一个源码任务 + 只测它的单测任务**（一对一，如 T004 + T017）：同一份简报、同一个施工员
   先写单测再写实现并跑绿，省一次冷启动。集成测试、e2e 测试各自成单元，等前置源码全部返回后再派。
   **手工走查类任务（如 quickstart 走查）留在主会话** —— 它要建临时目录、清理现场，正是施工员被禁止的操作。
   带 `[P]` 且文件路径互不重叠的单元可并发派发；有重叠的必须串行。`tasks.md` 仍逐任务打 `[X]`。
2. **简报必须自包含** —— 这是大脑把思考前置的地方，双手不再通读设计产物。每份简报写明：
   - 单元包含的任务编号与一句话目标
   - 独占文件清单（施工员只许动这些）
   - 导出签名：从 `data-model.md` **逐字照抄**
   - 硬性要求：从 `tasks.md` 该任务条目照抄
   - 测试判定：从 spec / contracts / data-model 的表格**逐行照抄**输入与期望，编号 R01、R02…
     （施工员的用例名带编号，验收时按编号核对是否齐全）。不得写「测你实现出来的行为」——
     判定标准必须来自设计产物，否则源码和单测会犯同一个错
   - 依赖模块：路径 + 要用到的导出签名
   - 需要时点名参考章节（如 research.md R-07）
3. **派发 `ts-implementer` 不传 `model`、不传 `effort`**。`.claude/hooks/guard-implementer-dispatch.sh`
   会机械拒绝 —— round-001 主会话 32/32 次派发都传了 `model=sonnet`，口头规则拦不住。
4. **升配阶梯**（按单元计，只有这一条路）：
   1. haiku 首派。
   2. 门禁仍红：主会话读报错写纠偏说明，用 SendMessage **续跑同一个**施工员（保留上下文，免冷启动）。
   3. 仍红：简报**首行**写「升配：<任务号>，haiku 两次门禁未过：<一句话原因>」，传 `model: "sonnet"`，
      只对这一个单元生效（hook 认这个首行标记）。
   4. 仍红：停止派发该单元。先判断是简报缺陷（修简报后从第 1 步重来）还是设计产物矛盾
      （报所有者裁决）；两者都不是时由主会话亲手修，并在完成报告里注明。

   **不得修改 frontmatter 的 `model` 来升配** —— 那会让之后的每一次派发都升配。
5. **大脑验收**（全部单元返回后、埋坑之前）：
   - 跑全量 `npm run verify`（typecheck + lint + test），三项全绿才算交付。sub-agent 自检通过 ≠ 交付达标。
   - 回传的 `exports` 签名与 `data-model.md` / `plan.md` 对账，有偏移由主会话修正，不让偏移流进 review。
   - 逐单元对照简报的硬性要求与测试判定（按 R 编号），读一遍实现和单测 —— 双手是轻量模型，只对签名不够。
   - 结果被标为 partial（撞了 `maxTurns`）的单元必须续跑补完；门禁绿了也不算验收 —— 缺的可能正是某个分支。

   偏差由主会话定点重派（限定改动范围）或亲手修。
6. **完成报告附派发表**：单元 | 任务号 | 实际模型 | 派发次数 | `gateRounds`。
   若首派即绿的比例长期偏低，由所有者决定是否把双手的 effort 调到 `medium`
   （frontmatter 与 settings 封顶同步改）。

**Kata 协议与并发施工的交界（硬性）**：

- **埋坑永远是主会话独占动作。** sub-agent 一律按宪法尽力写对，不知道、也不得被告知本轮缺陷类别。
  缺陷在所有 sub-agent 返回、主会话验收之后，由主会话亲手埋入并重跑 `npm run verify`。
- `.kata/` 整个目录对 sub-agent 关闭。`NNN.sealed.md` 只能由主会话撰写。
  `ts-implementer` 设了 `omitClaudeMd: true`，连本文件里的协议描述都看不到。
- 简报只能从设计产物如实摘录，**不得通过故意省略需求来埋坑** —— 那样的缺陷是施工员"写"出来的，
  不会进 sealed 文件，记分就乱了。埋坑只在验收之后由主会话亲手做。
- 埋坑后**不得再派施工员改动含坑文件**。若必须派发 sub-agent 修改相邻代码，须在任务描述里限定改动范围，
  防止 sub-agent 顺手"修好"了故意埋入的缺陷 —— 这类静默回退会直接废掉本轮训练。
- **埋坑之后不做任何自动审计、自动 review，也不派 agent 检查代码**，包括 `/code-review`、`/simplify`、
  `/security-review`、`/speckit-converge`（converge 会把坑当成未完成工作写进 `tasks.md`，人类一眼就能看到）。
  review 是人类的训练；自动审计会替人类做完 review，还可能把埋入的缺陷暴露出来。大脑的验收只发生在埋坑之前。
