import { z } from 'zod';
import { CanonicalSlugSchema, DisplaySlugSchema } from '../domain/slug.js';
import type { CanonicalSlug } from '../domain/slug.js';
import { IsoTimestampSchema } from '../domain/time.js';
import type { IsoTimestamp } from '../domain/time.js';
import type { CorruptReason } from '../domain/errors.js';

/**
 * 当前版本与本次构建能读懂的版本集合，是下面 parseWatchlist 版本闸门唯一的事实来源。
 * 两者现阶段相等（只有版本 1），但概念不同：CURRENT 是"本工具会写出去的版本"，
 * SUPPORTED 是"本工具读得懂的版本集合"——将来版本 2 上线时，本工具仍应能读版本 1 的旧文件，
 * 这条分界必须留在类型/常量层面，不能合并成一个值。
 */
export const CURRENT_WATCHLIST_VERSION = 1;
export const SUPPORTED_WATCHLIST_VERSIONS = [1] as const;

/** 已知键集合 —— 未知字段提取与序列化键序都以它为准，是单一事实来源 */
export const KNOWN_REPO_KEYS = ['canonical', 'display', 'addedAt'] as const;
export const KNOWN_WATCHLIST_KEYS = ['version', 'repos'] as const;

/**
 * SUPPORTED_WATCHLIST_VERSIONS / KNOWN_*_KEYS 的元素类型都是字面量联合（readonly 数组的产物）。
 * 若直接拿 .includes(x) 或 new Set(arr).has(x) 去判断一个运行时才知道的宽类型值
 * （这里是 number / string），参数类型会被收窄成字面量联合而报类型不兼容——
 * 而本仓库禁止用断言绕过。这里把 Set 本身的类型显式标注成宽类型（ReadonlySet<string>），
 * 这是类型标注不是断言，不受 consistent-type-assertions 影响，换来的是 .has() 能接受任意 string。
 */
const knownRepoKeys: ReadonlySet<string> = new Set(KNOWN_REPO_KEYS);
const knownWatchlistKeys: ReadonlySet<string> = new Set(KNOWN_WATCHLIST_KEYS);

/** 磁盘记录。unknownFields 是显式的兼容性义务字段，不是实现细节（FR-016 / research.md R-10） */
export type StoredRepo = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
  readonly addedAt: IsoTimestamp;
  readonly unknownFields: Readonly<Record<string, unknown>>;
};

export type StoredWatchlist = {
  readonly version: number;
  readonly repos: readonly StoredRepo[];
  readonly unknownFields: Readonly<Record<string, unknown>>;
};

/**
 * 第一遍：只确认顶层是对象，并拿到 Record<string, unknown>——未知字段就是从这里提取的。
 *
 * 不额外加挡数组的 .refine：实测 z.record(z.string(), z.unknown()) 本身就会拒绝
 * []、[1,2]、"s"、42、null，只接受普通对象，FR-015「顶层不是预期类型」已经被它覆盖。
 * 多加一层这类检查已被裁决撤除——在本仓库里，覆盖不到任何新情形的运行时检查是误导性信号，
 * reviewer 会花时间猜它到底在防什么。
 */
const AnyRecordSchema = z.record(z.string(), z.unknown());

/**
 * 第二遍：只校验已知字段。z.object 默认 strip，输出里不会混进未知键。
 * canonical 与 display 在磁盘上是两个独立的字段，各自过 domain/slug.ts 里独立声明的 schema；
 * 校验通过后，parseWatchlist 还会再做一次 display.toLowerCase() === canonical 的交叉比对——
 * 两道检查各自拦不同的篡改方式，缺一不可（见 parseWatchlist 第 4 步）。
 *
 * 为什么不直接用 z.looseObject / .passthrough() 一步到位透传多余键：那样"保留未知字段"
 * 依赖的是"中间没人重建过这个对象"这个脆弱前提——任何一次 `{ ...r, addedAt: x }` 式的改写
 * 都会把未知字段悄悄丢掉，而编译器完全不会报错。两遍解析把未知字段变成一个有名字的字段
 * （unknownFields），丢弃它就必须显式地不写它。.passthrough() 更是直接禁用：
 * zod 4 已经把它标记为弃用方法（JSDoc 挂的就是弃用标签），而本仓库 strictTypeChecked 含
 * no-deprecated，写了就是 lint 红——这里特意不把那个标签原文写出来，避免本段注释自己
 * 被 TypeScript 的文档解析器当成挂在 KnownRepoFieldsSchema 上的同一个标签。
 */
const KnownRepoFieldsSchema = z.object({
  canonical: CanonicalSlugSchema,
  display: DisplaySlugSchema,
  addedAt: IsoTimestampSchema,
});

export type WatchlistParseOutcome =
  | { readonly tag: 'ok'; readonly watchlist: StoredWatchlist }
  | { readonly tag: 'corrupt'; readonly reason: CorruptReason }
  | { readonly tag: 'version-unsupported'; readonly found: number };

/**
 * 顶层解析失败时用：zod 报出的 path 原样拼成「路径: 消息」；path 为空（顶层本身形状就不对）
 * 时给一个兜底占位，不让用户看到一个光秃秃的冒号开头的字符串。
 */
function formatRootIssues(error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(顶层)';
    return `${path}: ${issue.message}`;
  });
}

/**
 * version、repos 这类字段是直接对取出来的值调用 safeParse（不是通过 z.object 的子字段），
 * zod 报出的 issue.path 恒为空数组，不会自带是哪个字段出了问题——这里手动把字段名前缀补上，
 * 否则用户只会看到一句"不是整数/不是数组"而不知道是哪个字段。
 */
function formatFieldIssues(fieldLabel: string, error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => `${fieldLabel}: ${issue.message}`);
}

/**
 * repos 数组里某一条记录校验失败时用：issues 必须带上是第几条（下标），
 * 否则用户只知道"清单坏了"却不知道该去改文件里的哪一处记录
 * （contracts/watchlist-file.md §5 的硬性要求）。
 */
function formatRepoIssues(index: number, error: z.ZodError): readonly string[] {
  return error.issues.map((issue) => {
    const subPath = issue.path.length > 0 ? `.${issue.path.join('.')}` : '';
    return `repos[${String(index)}]${subPath}: ${issue.message}`;
  });
}

/**
 * 提取未知字段：从一个已确认是 Record<string, unknown> 的对象里，筛出不在已知键集合里的键，
 * 按 Object.entries 读入的原始顺序组装成一个新对象（FR-016、contracts/watchlist-file.md §3）。
 *
 * 为什么没有复用 store/mapping.ts 的同名能力（那是 T008 的任务，尚未落盘）：
 * mapping.ts 的 emptyWatchlist() 需要从本文件导入 CURRENT_WATCHLIST_VERSION 这个运行时值；
 * 若本文件反过来导入 mapping.ts 的 omitKeys，两个模块之间就会形成运行时循环导入。
 * parseWatchlist 本身就是解析边界，而 KNOWN_*_KEYS 又是本文件定义的单一事实来源，
 * 未知字段提取放在这里最自然，所以在本文件内联实现，不依赖 mapping.ts。
 */
function extractUnknownFields(
  record: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!knownKeys.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * 校验顺序不可调换（research.md R-07 / R-08，contracts/watchlist-file.md §5）：
 *   1) AnyRecordSchema      —— 顶层不是对象 → corrupt(shape-mismatch)
 *   2) 版本闸门              —— version 缺失/非整数 → corrupt；整数但不在支持集 → version-unsupported
 *   3) repos 数组与逐条记录   —— 任一条不合格 → corrupt(shape-mismatch)，issues 带上出错下标
 *   4) 每条记录交叉校验       —— display.toLowerCase() !== canonical → corrupt
 *
 * 第 2 步必须排在第 3 步之前：若先做完整形状校验，一个"版本号为 2、形状也随之改变"的将来格式
 * 会被报成"清单损坏"——而 clarify 第 1 问的结论恰恰是：文件完好，只是比工具新，报成损坏
 * 会诱导用户删掉自己仍然完好的数据。把版本闸门提前，这个误报就从源头上不可能发生。
 *
 * 第 2 步里 version 必须解成 z.number().int()，不能用 z.literal(1)：用字面量会让
 * "是否受支持"退化成 schema 失败（即损坏语义），直接违反 FR-030；而且后续若写成
 * .includes(version) 式的判断，参数类型会被收窄成字面量联合，传入运行时拿到的宽 number
 * 会被 no-unnecessary-condition 判为恒假而报 lint 错。版本必须先作为一个普通数字解出来，
 * 再由业务逻辑（而不是 schema 本身）判断是否受支持。
 */
export function parseWatchlist(raw: unknown): WatchlistParseOutcome {
  // 第 1 步：顶层必须是对象。
  const recordResult = AnyRecordSchema.safeParse(raw);
  if (!recordResult.success) {
    return {
      tag: 'corrupt',
      reason: { tag: 'shape-mismatch', issues: formatRootIssues(recordResult.error) },
    };
  }
  const record = recordResult.data;

  // 第 2 步：版本闸门，必须排在第 3 步之前（原因见本函数顶部注释）。
  const versionResult = z.number().int().safeParse(record['version']);
  if (!versionResult.success) {
    return {
      tag: 'corrupt',
      reason: { tag: 'shape-mismatch', issues: formatFieldIssues('version', versionResult.error) },
    };
  }
  const version = versionResult.data;
  const isSupportedVersion = SUPPORTED_WATCHLIST_VERSIONS.some((supported) => supported === version);
  if (!isSupportedVersion) {
    return { tag: 'version-unsupported', found: version };
  }

  // 第 3 步：repos 必须是数组，且逐条校验。
  const reposArrayResult = z.array(z.unknown()).safeParse(record['repos']);
  if (!reposArrayResult.success) {
    return {
      tag: 'corrupt',
      reason: { tag: 'shape-mismatch', issues: formatFieldIssues('repos', reposArrayResult.error) },
    };
  }

  const repos: StoredRepo[] = [];
  for (const [index, item] of reposArrayResult.data.entries()) {
    const itemRecordResult = AnyRecordSchema.safeParse(item);
    if (!itemRecordResult.success) {
      return {
        tag: 'corrupt',
        reason: { tag: 'shape-mismatch', issues: formatRepoIssues(index, itemRecordResult.error) },
      };
    }

    const knownFieldsResult = KnownRepoFieldsSchema.safeParse(itemRecordResult.data);
    if (!knownFieldsResult.success) {
      return {
        tag: 'corrupt',
        reason: { tag: 'shape-mismatch', issues: formatRepoIssues(index, knownFieldsResult.error) },
      };
    }

    // 第 4 步：跨字段校验——display 与 canonical 必须指向同一个仓库（contracts/watchlist-file.md §3）。
    // 手工编辑出一条 canonical: "a/b" 配 display: "X/Y" 的记录是真实会发生的事，
    // 不校验的话"展示出来的东西"和"判重用的东西"就是两个仓库。
    const { canonical, display, addedAt } = knownFieldsResult.data;
    if (display.toLowerCase() !== canonical) {
      return {
        tag: 'corrupt',
        reason: {
          tag: 'shape-mismatch',
          issues: [
            `repos[${String(index)}]: display（${display}）与 canonical（${canonical}）不一致，清单可能已被手工改坏`,
          ],
        },
      };
    }

    repos.push({
      canonical,
      display,
      addedAt,
      unknownFields: extractUnknownFields(itemRecordResult.data, knownRepoKeys),
    });
  }

  // 第 5 步：提取顶层未知字段，组装 StoredWatchlist。
  return {
    tag: 'ok',
    watchlist: {
      version,
      repos,
      unknownFields: extractUnknownFields(record, knownWatchlistKeys),
    },
  };
}

/**
 * 把一条记录拼成待序列化的普通对象：已知字段 canonical → display → addedAt 固定顺序写在前，
 * unknownFields 的内容展开并回到同一层级（它本身不是磁盘上的字段名，不能写成
 * { "unknownFields": {...} }，否则会直接破坏 FR-016 的往返），按读入时的原顺序追加在后。
 *
 * addedAt 直接写回 StoredRepo 里已经是字符串的值，不经过 new Date(...) / toISOString() 往返
 * ——那会把 "...T10:00:00Z" 静默改写成 "...T10:00:00.000Z"（research.md R-09）。
 */
function repoToPlainObject(repo: StoredRepo): Record<string, unknown> {
  return {
    canonical: repo.canonical,
    display: repo.display,
    addedAt: repo.addedAt,
    ...repo.unknownFields,
  };
}

/**
 * 已知键按 version → repos 固定顺序写在前，未知键按读入时的原顺序追加在后，
 * 让同一份文件反复读写不产生键序抖动、git diff 干净（contracts/watchlist-file.md §3）。
 * 两空格缩进、末尾带换行、UTF-8（JS 字符串本身就是）——与磁盘格式契约保持一致（§2）。
 */
export function serializeWatchlist(watchlist: StoredWatchlist): string {
  const plain = {
    version: watchlist.version,
    repos: watchlist.repos.map(repoToPlainObject),
    ...watchlist.unknownFields,
  };
  return `${JSON.stringify(plain, null, 2)}\n`;
}
