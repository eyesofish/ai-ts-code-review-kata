import { describe, expect, it } from 'vitest';
import {
  CURRENT_WATCHLIST_VERSION,
  KNOWN_REPO_KEYS,
  KNOWN_WATCHLIST_KEYS,
  parseWatchlist,
  serializeWatchlist,
  SUPPORTED_WATCHLIST_VERSIONS,
} from '../../src/store/schema.js';
import type { StoredWatchlist, WatchlistParseOutcome } from '../../src/store/schema.js';

/**
 * 覆盖 contracts/watchlist-file.md §5 状态判定表中与解析相关的全部行，外加：
 *   - 出错下标定位（T007 第 (d) 条要求）：repos 里坏掉的那一条记录，issues 必须能定位到具体下标。
 *   - 未知字段往返与键序（FR-016 / contracts §3）：parseWatchlist 保留未知字段，
 *     serializeWatchlist 按固定顺序写回已知键、按读入相对顺序追加未知键，且 addedAt 原样保留。
 *
 * 不覆盖：0 字节文件、非法 JSON —— 那两行判定发生在 store/read.ts（先读字节再 JSON.parse），
 * parseWatchlist 的入参已经是 JSON.parse 过的值，不负责这两种情形。
 *
 * 断言粒度（FR-031 / clarify 第 5 问）：
 *   - 结构化字段（tag、found、unknownFields 的键值、Object.keys 的顺序）断确切值。
 *   - issue 文本只断关键要素（下标、是否非空）是否出现，不逐字比对整句、不断言 zod 原始
 *     issue message 的措辞（挂了中文 locale 之后措辞还会变，见 research.md R-12）。
 */

type PlainRecord = Record<string, unknown>;

/** 窄化 JSON.parse 的输出：确认是非 null、非数组的普通对象，才能安全用 Object.keys 检查键序 */
function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 自定义类型谓词而不是直接在调用处用 Array.isArray：
 * lib.es5 里 Array.isArray 的谓词是 `arg is any[]`，直接用会让窄化后的变量带上 any，
 * 下游任何一次解构都会触发 no-unsafe-*。这里包一层，把谓词改写成 unknown[]，全程不出现 any。
 */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** 取数组第 index 项并断言它是个普通对象；越界（undefined）与非对象统一在这里判定失败 */
function recordAt(values: readonly unknown[], index: number): PlainRecord {
  const item: unknown = values[index];
  if (!isPlainRecord(item)) {
    expect.fail(`下标 ${String(index)} 处的元素应是一个对象，实际是 ${JSON.stringify(item)}`);
    return {};
  }
  return item;
}

/** 先排除 'ok' 以外的分支，再把 watchlist 取出来——调用方不必在每个 it() 里重复这段窄化 */
function assertOk(outcome: WatchlistParseOutcome): StoredWatchlist {
  if (outcome.tag !== 'ok') {
    expect.fail(`期望 tag === 'ok'，实际是 '${outcome.tag}'：${JSON.stringify(outcome)}`);
    return { version: CURRENT_WATCHLIST_VERSION, repos: [], unknownFields: {} };
  }
  return outcome.watchlist;
}

/** 先排除其他分支，再确认 reason.tag === 'shape-mismatch'，返回 issues 供下标/字段定位断言 */
function assertShapeMismatch(outcome: WatchlistParseOutcome): readonly string[] {
  if (outcome.tag !== 'corrupt') {
    expect.fail(`期望 tag === 'corrupt'，实际是 '${outcome.tag}'：${JSON.stringify(outcome)}`);
    return [];
  }
  if (outcome.reason.tag !== 'shape-mismatch') {
    expect.fail(`期望 reason.tag === 'shape-mismatch'，实际是 '${outcome.reason.tag}'`);
    return [];
  }
  return outcome.reason.issues;
}

/** 先排除其他分支，再把 found 取出来 */
function assertVersionUnsupportedFound(outcome: WatchlistParseOutcome): number {
  if (outcome.tag !== 'version-unsupported') {
    expect.fail(`期望 tag === 'version-unsupported'，实际是 '${outcome.tag}'：${JSON.stringify(outcome)}`);
    return Number.NaN;
  }
  return outcome.found;
}

describe('parseWatchlist —— contracts/watchlist-file.md §5 状态判定表', () => {
  describe('顶层是数组或标量 → corrupt + shape-mismatch', () => {
    const cases: readonly (readonly [label: string, raw: unknown])[] = [
      ['空数组 []', []],
      ['非空数组 [1,2]', [1, 2]],
      ['字符串', 'not-an-object'],
      ['数字', 42],
      ['null', null],
    ];

    for (const [label, raw] of cases) {
      it(`${label} 应判定为 corrupt / shape-mismatch`, () => {
        const issues = assertShapeMismatch(parseWatchlist(raw));
        expect(issues.length).toBeGreaterThan(0);
      });
    }
  });

  describe('version 缺失或非整数 → corrupt + shape-mismatch', () => {
    const cases: readonly (readonly [label: string, raw: unknown])[] = [
      ['version 缺失', { repos: [] }],
      ['version 是小数 1.5', { version: 1.5, repos: [] }],
      ['version 是字符串 "1"', { version: '1', repos: [] }],
      ['version 是布尔 true', { version: true, repos: [] }],
    ];

    for (const [label, raw] of cases) {
      it(`${label} 应判定为 corrupt / shape-mismatch`, () => {
        const issues = assertShapeMismatch(parseWatchlist(raw));
        expect(issues.length).toBeGreaterThan(0);
      });
    }
  });

  describe('version 是整数但不受支持 → version-unsupported（而非 corrupt），found 等于该值', () => {
    // 不写死 2：取"支持集合里最大值 + 1"，哪怕将来 SUPPORTED_WATCHLIST_VERSIONS 扩容，
    // 这个值也始终落在集合外。0 与 -1 则是与具体支持集合无关的语义非法版本号，直接写死。
    const maxSupportedVersion = Math.max(...SUPPORTED_WATCHLIST_VERSIONS);
    const unsupportedVersions: readonly number[] = [maxSupportedVersion + 1, 0, -1];

    for (const version of unsupportedVersions) {
      it(`version=${String(version)} 应判定为 version-unsupported，found 等于 ${String(version)}`, () => {
        const found = assertVersionUnsupportedFound(parseWatchlist({ version, repos: [] }));
        expect(found).toBe(version);
      });
    }

    it('不受支持的版本不应被误判为 corrupt（退出码 5 与 3 必须分开，FR-030）', () => {
      const outcome = parseWatchlist({ version: maxSupportedVersion + 1, repos: [] });
      expect(outcome.tag).not.toBe('corrupt');
      expect(outcome.tag).toBe('version-unsupported');
    });

    it('版本闸门先于形状闸门（R-07）：version 不受支持且 repos 形状也坏掉时，仍报 version-unsupported', () => {
      const futureVersion = maxSupportedVersion + 1;
      const outcome = parseWatchlist({ version: futureVersion, repos: '不是数组' });
      const found = assertVersionUnsupportedFound(outcome);
      expect(found).toBe(futureVersion);
    });
  });

  describe('repos 缺失或非数组 → corrupt + shape-mismatch', () => {
    const cases: readonly (readonly [label: string, raw: unknown])[] = [
      ['repos 缺失', { version: CURRENT_WATCHLIST_VERSION }],
      ['repos 是字符串', { version: CURRENT_WATCHLIST_VERSION, repos: '不是数组' }],
      ['repos 是对象', { version: CURRENT_WATCHLIST_VERSION, repos: {} }],
    ];

    for (const [label, raw] of cases) {
      it(`${label} 应判定为 corrupt / shape-mismatch`, () => {
        const issues = assertShapeMismatch(parseWatchlist(raw));
        expect(issues.length).toBeGreaterThan(0);
      });
    }
  });

  describe('某条记录字段缺失或类型错 → corrupt + shape-mismatch', () => {
    it('记录只有 canonical（缺 display 与 addedAt）应判定为 corrupt / shape-mismatch', () => {
      const raw = {
        version: CURRENT_WATCHLIST_VERSION,
        repos: [{ canonical: 'vercel/next.js' }],
      };
      const issues = assertShapeMismatch(parseWatchlist(raw));
      expect(issues.length).toBeGreaterThan(0);
    });

    it('addedAt 类型错（数字而非字符串）应判定为 corrupt / shape-mismatch', () => {
      const raw = {
        version: CURRENT_WATCHLIST_VERSION,
        repos: [{ canonical: 'vercel/next.js', display: 'Vercel/Next.js', addedAt: 1733392800000 }],
      };
      const issues = assertShapeMismatch(parseWatchlist(raw));
      expect(issues.length).toBeGreaterThan(0);
    });
  });

  describe('display.toLowerCase() !== canonical → corrupt + shape-mismatch', () => {
    it('canonical 与 display 指向不同仓库应判定为 corrupt / shape-mismatch', () => {
      const raw = {
        version: CURRENT_WATCHLIST_VERSION,
        repos: [
          { canonical: 'vercel/next.js', display: 'Facebook/React', addedAt: '2026-12-05T10:00:00.000Z' },
        ],
      };
      const issues = assertShapeMismatch(parseWatchlist(raw));
      expect(issues.length).toBeGreaterThan(0);
    });
  });

  describe('addedAt 不以 Z 结尾（如 +08:00 偏移）→ corrupt + shape-mismatch', () => {
    it('addedAt 带时区偏移应判定为 corrupt / shape-mismatch', () => {
      const raw = {
        version: CURRENT_WATCHLIST_VERSION,
        repos: [
          { canonical: 'vercel/next.js', display: 'Vercel/Next.js', addedAt: '2026-12-05T10:00:00+08:00' },
        ],
      };
      const issues = assertShapeMismatch(parseWatchlist(raw));
      expect(issues.length).toBeGreaterThan(0);
    });
  });

  describe('合法清单且含未知字段，版本受支持 → ok，未知字段保留且值不变', () => {
    it('顶层与记录内的未知字段都应出现在对应的 unknownFields 里', () => {
      const raw = {
        version: CURRENT_WATCHLIST_VERSION,
        lastSyncedAt: '2027-01-01T00:00:00.000Z',
        repos: [
          {
            canonical: 'vercel/next.js',
            display: 'Vercel/Next.js',
            addedAt: '2026-12-05T10:00:00.000Z',
            stars: 128000,
          },
        ],
      };

      const watchlist = assertOk(parseWatchlist(raw));
      expect(watchlist.unknownFields['lastSyncedAt']).toBe('2027-01-01T00:00:00.000Z');

      const firstRepo = watchlist.repos[0];
      if (firstRepo === undefined) {
        expect.fail('repos 应至少有一条记录');
        return;
      }
      expect(firstRepo.unknownFields['stars']).toBe(128000);
    });
  });

  describe('repos: [] 的完整结构 → ok（这是空清单的合法表达形式）', () => {
    it('version 合法 + repos 为空数组应判定为 ok，repos 为空数组', () => {
      const watchlist = assertOk(parseWatchlist({ version: CURRENT_WATCHLIST_VERSION, repos: [] }));
      expect(watchlist.repos.length).toBe(0);
    });
  });
});

describe('parseWatchlist —— 出错下标定位（T007 第 (d) 条要求）', () => {
  // 下标 0 与 2 均合法，只有下标 1 坏掉——用来确认 issues 确实点名的是第 2 条，不是别的记录。
  const validRepoAtIndex0 = {
    canonical: 'facebook/react',
    display: 'Facebook/React',
    addedAt: '2026-01-01T00:00:00.000Z',
  };
  const validRepoAtIndex2 = {
    canonical: 'vuejs/vue',
    display: 'vuejs/vue',
    addedAt: '2026-02-02T00:00:00.000Z',
  };

  it('下标 1 的记录字段缺失（其余两条合法）→ issues 能定位到 repos[1]，不是 repos[0] 或 repos[2]', () => {
    const brokenRecord = { canonical: 'vercel/next.js' }; // 缺 display 与 addedAt
    const raw = {
      version: CURRENT_WATCHLIST_VERSION,
      repos: [validRepoAtIndex0, brokenRecord, validRepoAtIndex2],
    };

    const issues = assertShapeMismatch(parseWatchlist(raw));
    expect(issues.some((issue) => issue.includes('repos[1]'))).toBe(true);
    expect(issues.some((issue) => issue.includes('repos[0]'))).toBe(false);
    expect(issues.some((issue) => issue.includes('repos[2]'))).toBe(false);
  });

  it('下标 1 的元素根本不是对象（如 42）→ issues 能定位到 repos[1]，不是 repos[0] 或 repos[2]', () => {
    const raw = {
      version: CURRENT_WATCHLIST_VERSION,
      repos: [validRepoAtIndex0, 42, validRepoAtIndex2],
    };

    const issues = assertShapeMismatch(parseWatchlist(raw));
    expect(issues.some((issue) => issue.includes('repos[1]'))).toBe(true);
    expect(issues.some((issue) => issue.includes('repos[0]'))).toBe(false);
    expect(issues.some((issue) => issue.includes('repos[2]'))).toBe(false);
  });
});

describe('serializeWatchlist —— 未知字段往返、键序与格式（FR-016 / contracts §2-3）', () => {
  it('结果可被 JSON.parse 一次解析、不含字面键名 "unknownFields"、未知字段的值原样保留', () => {
    const raw = {
      version: CURRENT_WATCHLIST_VERSION,
      lastSyncedAt: '2027-01-01T00:00:00.000Z',
      repos: [
        {
          canonical: 'vercel/next.js',
          display: 'Vercel/Next.js',
          addedAt: '2026-12-05T10:00:00.000Z',
          stars: 128000,
        },
      ],
    };

    const watchlist = assertOk(parseWatchlist(raw));
    const serialized = serializeWatchlist(watchlist);

    // 格式：两空格缩进、末尾带换行（contracts §2）
    expect(serialized.endsWith('\n')).toBe(true);
    expect(serialized).toContain('  "version"');

    // unknownFields 本身不是磁盘字段名，它的内容应展开回同级，不能以字面键名出现
    expect(serialized).not.toContain('unknownFields');

    const parsedBack: unknown = JSON.parse(serialized);
    if (!isPlainRecord(parsedBack)) {
      expect.fail('序列化结果应能被 JSON.parse 解析为一个对象');
      return;
    }
    expect(parsedBack['lastSyncedAt']).toBe('2027-01-01T00:00:00.000Z');

    const reposValue = parsedBack['repos'];
    if (!isUnknownArray(reposValue)) {
      expect.fail('repos 应序列化为数组');
      return;
    }
    const firstRepoValue = recordAt(reposValue, 0);
    expect(firstRepoValue['stars']).toBe(128000);
  });

  it('键序：已知键按固定顺序输出（不受原始输入顺序影响），未知键之间保持读入时的相对顺序', () => {
    // 刻意打乱原始顺序：repos 排在 version 之前，顶层与记录内的未知字段也分别交错放置。
    const raw = {
      notes: 'imported from v2 beta',
      repos: [
        {
          stars: 128000,
          canonical: 'vercel/next.js',
          language: 'TypeScript',
          display: 'Vercel/Next.js',
          addedAt: '2026-12-05T10:00:00.000Z',
        },
      ],
      version: CURRENT_WATCHLIST_VERSION,
      lastSyncedAt: '2027-01-01T00:00:00.000Z',
    };

    const watchlist = assertOk(parseWatchlist(raw));
    const serialized = serializeWatchlist(watchlist);

    const parsedBack: unknown = JSON.parse(serialized);
    if (!isPlainRecord(parsedBack)) {
      expect.fail('序列化结果应能被 JSON.parse 解析为一个对象');
      return;
    }

    // 已知键固定为 version → repos，与原始输入里 repos 排在 version 之前无关；
    // 未知键 notes / lastSyncedAt 按读入时的相对顺序（notes 先于 lastSyncedAt）追加在后。
    expect(Object.keys(parsedBack)).toEqual([...KNOWN_WATCHLIST_KEYS, 'notes', 'lastSyncedAt']);

    const reposValue = parsedBack['repos'];
    if (!isUnknownArray(reposValue)) {
      expect.fail('repos 应序列化为数组');
      return;
    }
    const firstRepoValue = recordAt(reposValue, 0);

    // 记录内同理：已知键固定为 canonical → display → addedAt；
    // 未知键 stars / language 按读入时的相对顺序（stars 先于 language）追加在后。
    expect(Object.keys(firstRepoValue)).toEqual([...KNOWN_REPO_KEYS, 'stars', 'language']);
  });

  it('addedAt 原样保留：输入不带毫秒时，序列化结果里也不带毫秒（research.md R-09）', () => {
    const raw = {
      version: CURRENT_WATCHLIST_VERSION,
      repos: [
        { canonical: 'vercel/next.js', display: 'Vercel/Next.js', addedAt: '2026-12-05T10:00:00Z' },
      ],
    };

    const watchlist = assertOk(parseWatchlist(raw));
    const serialized = serializeWatchlist(watchlist);

    expect(serialized).toContain('"addedAt": "2026-12-05T10:00:00Z"');
    // 没有被 toISOString() 式的往返悄悄规范化成带毫秒的形式
    expect(serialized).not.toContain('2026-12-05T10:00:00.000Z');
  });

  it('往返稳定性：serialize(parse(serialize(parse(json)))) 与 serialize(parse(json)) 相等', () => {
    const raw = {
      version: CURRENT_WATCHLIST_VERSION,
      lastSyncedAt: '2027-01-01T00:00:00.000Z',
      repos: [
        {
          canonical: 'vercel/next.js',
          display: 'Vercel/Next.js',
          addedAt: '2026-12-05T10:00:00.000Z',
          stars: 128000,
        },
      ],
    };

    const firstPass = serializeWatchlist(assertOk(parseWatchlist(raw)));

    const reparsed: unknown = JSON.parse(firstPass);
    const secondPass = serializeWatchlist(assertOk(parseWatchlist(reparsed)));

    expect(secondPass).toBe(firstPass);
  });
});
