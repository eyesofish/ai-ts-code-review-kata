# Contract: 命令行表面

本文件定义 ghwatch 对外暴露的全部接口：命令、选项、退出码、两种输出格式。
这是用户与脚本实际依赖的东西，变更即破坏性变更。

## 1. 命令

```text
ghwatch add <repo> [--json]
ghwatch list [--json]
```

`<repo>` 接受两种写法：

- `owner/repo`（允许前后空白，允许任意大小写）
- `https://github.com/owner/repo`（允许尾部 `/`，允许 `.git` 后缀）

`--json` 切到机器可读输出。不带则输出人类可读文案（中文，FR-031）。

**本轮不提供** `--help`、`--version`、`remove`、`sync`，以及彩色输出。
参数非法时输出用法提示，但那是诊断信息的一部分，不是独立的 help 命令。

### 拒绝输入的情形（全部退出码 2）

| 情形 | 示例 |
| --- | --- |
| 没有子命令 | `ghwatch` |
| 子命令不认识 | `ghwatch remove a/b` |
| `add` 缺少位置参数 | `ghwatch add` |
| `add` 位置参数多于一个 | `ghwatch add a/b c/d` |
| 未知选项 | `ghwatch list --verbose` |
| 给布尔选项传值 | `ghwatch list --json=yes` |
| 标识形式非法 | `ghwatch add vercel`、`ghwatch add a/b/c` |
| 环境变量 `GHWATCH_ROOT` 为空串或纯空白 | `GHWATCH_ROOT=" " ghwatch list` |

## 2. 退出码

| 码 | 含义 | 触发条件 |
| --- | --- | --- |
| 0 | 成功 | 含「已在追踪中」的幂等成功 |
| 1 | 未预期的内部错误 | 兜底；正常路径不应出现 |
| 2 | 输入非法 | 见上表 |
| 3 | 清单损坏 | 0 字节、JSON 非法、形状不符 |
| 4 | IO 失败 | 权限不足、磁盘错误、`rename` 被占用 |
| 5 | 清单版本不受支持 | 版本标记是本版本不认识的值 |

退出码 5 与 3 必须分开：文件完好、只是比当前工具新，报成「损坏」会诱导用户删掉数据。

## 3. 流的分配

- **stdout**：只有正常结果。
- **stderr**：一切诊断与错误信息。
- 任何失败路径下 **stdout 一个字节都不输出** —— 不输出半截 JSON，也不输出「操作失败」字样。
- 任何失败路径都不输出调用栈。

实现纪律：渲染结果先拼成完整字符串，确认成功后一次写出。

## 4. 人类可读输出

断言这些文案时只检查**关键要素是否出现**，不逐字比对（clarify 第 5 问）。
下面的措辞是示意，不是冻结的字面量。

### `add` 成功（新增）

```text
已加入追踪：vercel/next.js
```

要素：动作已完成的表述、仓库的展示名（原始大小写）。

### `add` 幂等（已在追踪中）

```text
已在追踪中：vercel/next.js（添加于 2026-12-05T10:00:00.000Z）
```

要素：「已在追踪」语义、展示名、原有的添加时间（**不是当前时间**）。

### `list` 非空

```text
共 2 个追踪中的仓库：
  Vercel/Next.js        2026-12-05T10:00:00.000Z
  microsoft/TypeScript  2026-12-04T08:30:00.000Z
```

要素：每行含展示名与添加时间；顺序按规范标识升序（上例中 `microsoft/typescript`
排在 `vercel/next.js` 之前 —— 与添加先后无关）。

### `list` 空清单

```text
尚无追踪仓库。用 `ghwatch add <owner/repo>` 添加第一个。
```

要素：明确的「尚无」表述 + 可照抄的添加方法。退出码 0，且**不创建任何文件**。

### 诊断信息

```text
标识形式非法：期望 owner/repo（或 https://github.com/owner/repo），实际收到 "vercel"
清单已损坏：D:\Users\me\.ghwatch\watchlist.json 是 0 字节文件（空文件不等同于空清单）
清单版本不受支持：D:\Users\me\.ghwatch\watchlist.json 标记为版本 2，本版本支持 1。请升级 ghwatch。
无法写入：D:\Users\me\.ghwatch\watchlist.json 提交改名失败（EPERM）
```

要素（逐条都要有）：问题性质、**存储文件的完整路径**（损坏与版本两类必须有）、
「期望什么 / 实际收到什么」（输入非法必须有）。
版本不受支持的文案里**不得出现「损坏」字样**。

## 5. 机器可读输出（`--json`）

单一 JSON 结构，一次 `JSON.parse` 可解析，不混入任何人类可读提示文字。

### `list --json`（非空）

```json
{
  "repos": [
    {
      "canonical": "microsoft/typescript",
      "display": "microsoft/TypeScript",
      "addedAt": "2026-12-04T08:30:00.000Z"
    },
    {
      "canonical": "vercel/next.js",
      "display": "Vercel/Next.js",
      "addedAt": "2026-12-05T10:00:00.000Z"
    }
  ]
}
```

### `list --json`（空清单）

```json
{ "repos": [] }
```

**顶层键集合与非空情形完全相同**，消费方不需要为「空」写特例分支（FR-024 / SC-005）。

### `add --json`（新增）

```json
{
  "result": "added",
  "repo": {
    "canonical": "vercel/next.js",
    "display": "vercel/next.js",
    "addedAt": "2026-12-05T10:00:00.000Z"
  }
}
```

### `add --json`（已在追踪中）

```json
{
  "result": "already-tracked",
  "repo": {
    "canonical": "vercel/next.js",
    "display": "Vercel/Next.js",
    "addedAt": "2026-12-05T10:00:00.000Z"
  }
}
```

两者退出码都是 0。**`result` 是调用方唯一需要读的判别字段**，不必解析任何文案（FR-011）。
`already-tracked` 时 `repo` 回放的是清单里**已有**的那条记录（含其原始 `display` 与
原始 `addedAt`），不是本次输入——这样脚本能看出「清单里存的是什么」。

### 关于 `result` 与内部 `tag` 不同名

内部的可辨识联合按宪法统一用 `tag` 作判别字段，线上格式用 `result`。
这个改名只发生在 `renderJson` 一处，是故意暴露的一个映射点：
线上契约要对脚本作者读得通，内部建模要对宪法读得通，两边各自最优，中间显式转换。

### 错误时的机器可读输出

**stdout 不输出任何内容**，诊断只走 stderr（文字与人类可读模式一致）。
不输出 JSON 错误对象——FR-021 要求一切诊断走错误流，而 US3 场景 3 要求
stdout 不产生半截不可解析的内容；两条合起来的唯一解是 stdout 留空。

消费方的正确用法：先看退出码，非 0 就读 stderr，不要试图解析 stdout。

## 6. 环境变量

| 变量 | 作用 | 校验 |
| --- | --- | --- |
| `GHWATCH_ROOT` | 覆盖存储**根目录**（替换 `os.homedir()` 的位置）。完整路径仍为 `<root>/.ghwatch/watchlist.json` | 过 `StorageRootSchema`（`z.string().trim().min(1)`）。未设置 → 用主目录（**不过 schema**，「未设置」不是「值非法」）；空串或纯空白 → 拒绝并报输入非法（退出码 2），**绝不静默回退**；首尾空白被去掉 |

相对路径按**进程的工作目录**解析（`path.resolve(cwd, root)`）。这个 `cwd` 是 `Ports` 上的一个
显式字段，由 `src/cli.ts` 传入 `process.cwd()` —— 存储层自己不读 `process.cwd()`。
这样「`GHWATCH_ROOT` 是相对路径」这条分支在测试里可以不改动进程工作目录就被断言（research.md R-14）。

> 变量名由 plan 阶段取定（spec 只说「覆盖存储根目录」，未给名字）。
> 若所有者更想要「变量直接指向工具目录本身」，改动面只有 `store/paths.ts` 与本文件。
