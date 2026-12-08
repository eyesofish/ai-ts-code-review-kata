import { z } from 'zod';
import type { AppError } from './errors.js';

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

// CanonicalSlugSchema 只接受**已经小写化**的输入——小写是它的不变量之一。
// DisplaySlugSchema 接受原始大小写，两者互不依赖。

/**
 * 校验通过的用户输入：同一个仓库的两种写法，规范形式判重、原始形式展示（FR-004 / FR-005）。
 *
 * 放在本文件而非 tracked-repo.ts：`parseRepoInput` 产出它，若把类型定义反向放到
 * tracked-repo.ts，会让本文件为了返回值类型去导入 tracked-repo.ts，
 * 而 tracked-repo.ts 的排序/判重函数又要用到本文件的 CanonicalSlug —— 形成循环导入。
 */
export type RepoIdentity = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
};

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
const EXPECTED_INPUT_FORM = 'owner/repo（或 https://github.com/owner/repo）';

function rejectInput(raw: string, hint: string): RepoInputOutcome {
  return {
    tag: 'rejected',
    error: {
      tag: 'invalid-input',
      expected: EXPECTED_INPUT_FORM,
      received: `"${raw}"`,
      hint,
    },
  };
}

/**
 * 尝试把输入当作 URL 解析。`new URL()` 对非法 URL 会抛异常，这里把异常本身当控制信号：
 * "解析失败"就等价于"这不是一个 URL，应当当作裸 slug 处理"，不需要读取异常携带的任何文本，
 * 所以不必走 narrowThrown（那个函数是为了"需要向用户解释错误细节"的场景设计的，
 * 这里只是一次 try-parse 式的形状判断，不是在处理一个业务意义上的失败）。
 *
 * 用 new URL(...) 而不是手写前缀判断（如 startsWith('http')）的好处是：
 * `vercel/next.js` 这种裸 slug 里没有合法的 URL scheme（冒号前出现了 `/`），
 * 规范本身就会判它不是一个 URL 并抛错，不会被误判。
 */
function tryParseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/**
 * 从 GitHub URL 的 pathname 里抽出 owner/repo 候选串：去掉前导 /、尾部 .git、尾部 /（FR-003）。
 *
 * 先剥 .git 再剥尾部斜杠：`.git` 是仓库名真正的后缀，属于"名字的一部分被多写了"，
 * 而尾部斜杠只是路径书写习惯；先处理贴着名字的那一层，再处理最外面那一层。
 */
function extractPathCandidate(pathname: string): string {
  let path = pathname;
  if (path.startsWith('/')) {
    path = path.slice(1);
  }
  if (path.endsWith('.git')) {
    path = path.slice(0, -4);
  }
  if (path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path;
}

/**
 * 把"不合格"归成三类、各给一句不同的中文提示，而不是"一句话打包所有情形"（research.md R-12）：
 * 主机不对（在 parseRepoInput 里单独处理）、段数不对（缺斜杠/多斜杠/某段为空）、
 * 段内格式不对（长度超限、字符集非法、以 . 开头、连字符首尾或连续）。
 * 分类依据是对候选串本身的结构判断，不读取 zod 的 issue message/code —— 避免让
 * "提示文案是什么"依赖 zod 内部实现细节。
 */
function classifyFormatHint(candidate: string): string {
  const segments = candidate.split('/');
  if (segments.length !== 2 || segments.some((segment) => segment.length === 0)) {
    return '需要恰好两段，用一个 / 分隔 owner 与 repo，且两段都不能为空';
  }
  return 'owner 只能含字母数字与单个连字符，repo 只能含字母数字与 . _ - 且不能以 . 开头，长度不得超过 39 / 100 字符';
}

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
 * 这里两步都是对各自 schema 的真实、独立的一次 parse，而不是互相推断。
 */
export function parseRepoInput(raw: string): RepoInputOutcome {
  const trimmed = raw.trim();
  const url = tryParseUrl(trimmed);

  if (url !== undefined && url.hostname !== 'github.com') {
    return rejectInput(raw, '仅支持 github.com 上的仓库地址');
  }

  const candidate = url !== undefined ? extractPathCandidate(url.pathname) : trimmed;

  const displayResult = DisplaySlugSchema.safeParse(candidate);
  if (!displayResult.success) {
    return rejectInput(raw, classifyFormatHint(candidate));
  }
  const display = displayResult.data;

  const canonicalResult = CanonicalSlugSchema.safeParse(display.toLowerCase());
  if (!canonicalResult.success) {
    return rejectInput(raw, classifyFormatHint(candidate));
  }

  return {
    tag: 'ok',
    identity: { canonical: canonicalResult.data, display },
  };
}
