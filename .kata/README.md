# Kata 协议速查

完整规则见 `.specify/memory/constitution.md` 的「Kata 训练协议」章节。本文件只是操作速查。

## 一轮的完整流程

```
1. 你      /speckit-specify → /speckit-plan → /speckit-tasks   （定义当轮要建什么）
2. Claude  /speckit-implement                                   （写实现 + 跑 verify 全绿）
           └─ 陷阱模式：同时写 .kata/answers/NNN.sealed.md（你先别看）
3. Claude  只告诉你：本轮埋了 N 个缺陷。位置、类别、文件一律不说。
4. 你      按四步闭环 review，填 .kata/reviews/review-NNN.md
           ① 只看类型定义 → ② 猎杀 any/as/! → ③ 盯 catch 与边界 → ④ 让 Claude 解释看不懂的类型
5. Claude  开封对账 → 记分写入 scoreboard.md → sealed.md 改名 opened.md 留档
```

## 阶段

| 阶段 | 轮次 | Claude 行为 |
| --- | --- | --- |
| 陷阱模式 | 1–3 | 故意埋 2–3 个真实世界会发生的 TS 缺陷，密封答案 |
| 真实模式 | 命中率连续稳定 > 80% 后 | 严格按宪法尽力写对，你抓真实残留问题 |

模式切换须由你显式确认，Claude 不得自行判定。

## 记分口径

- **命中 (hit)**：答案文件里有，你也指出来了。
- **漏掉 (miss)**：答案文件里有，你没指出来。
- **误报 (false positive)**：你指出来了，但那里其实没问题。
- **额外命中 (bonus)**：你指出了答案文件里没有的**真实**缺陷。计入命中，不计入误报。

命中率 = 命中 ÷ (命中 + 漏掉)。误报率单独记，不抵扣命中率 —— 因为真实 review 里
「判断这段其实没问题」和「找出有问题的地方」是两种独立能力，要分开看增长曲线。

## 答案文件为什么不入库

`.gitignore` 忽略了 `.kata/answers/*.sealed.md`。否则你一跑 `git status` 或 `git diff`
就会看到答案文件的内容，密封协议当场失效。开封后 Claude 把它改名为 `NNN.opened.md`
（不在忽略列表里）再提交留档。

**review 期间请只看工作区代码，不要看 `git stash list` 之类可能夹带答案的地方。**

## 埋坑的边界（Claude 受约束，你可以据此申诉）

允许的缺陷类别：

- 非法状态可表达（用布尔组合代替可辨识联合）
- 下标越界（`noUncheckedIndexedAccess` 覆盖不到的间接访问）
- `catch` 吞错，或降级到了错误的默认值
- **映射函数取错源字段或漏映射字段**（`fullName: raw.name` 取错、`stars: raw.watchers_count`
  拿了含义相近但不对的字段 —— 编译器全程放过）
- zod schema 漏覆盖某条外部入口
- 可选字段当必填用
- 联合类型漏分支

~~`as` 掩盖 schema 不匹配~~ —— **已失效**。`consistent-type-assertions: 'never'` 把它机械拦死了，
埋进去会直接让 `npm run verify` 变红，违反「不得使门禁失败」。所以第 ② 步你要查的不再是
「有没有 `as`」，而是「映射函数字段对字段有没有对上」。

禁止的造坑手法：语法混淆、故意拼写错误、刻意晦涩命名、死代码。
**且埋入的缺陷不得让 `npm run verify` 失败** —— 必须是能过编译器和 linter、
但在运行时或语义上错误的缺陷。否则编译器替你做完了 review，这一轮等于白练。

如果你发现某个「缺陷」实际上违反了上述边界（比如纯粹是拼写错误、或者 `verify` 本来就会红），
可以直接判它无效，该轮不计入漏掉。
