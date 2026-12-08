import { describe, expect, it } from 'vitest';
import { exitCodeOf } from '../../src/cli/exit-code.js';
import type { ExitCode } from '../../src/cli/exit-code.js';
import type { CliResult, CommandPayload } from '../../src/cli/run.js';
import type { AppError } from '../../src/domain/errors.js';
import type { TrackedRepo } from '../../src/domain/tracked-repo.js';
import { CanonicalSlugSchema } from '../../src/domain/slug.js';
import { IsoTimestampSchema } from '../../src/domain/time.js';

/**
 * T020：exitCodeOf 的退出码映射（FR-027，data-model.md §5 末 / contracts/cli-contract.md §2）。
 *
 * 断言粒度：本文件全是结构化数值，一律断确切值（toBe），不涉及任何文案断言。
 *
 * 覆盖范围：
 *   - 成功路径的三个 CommandPayload 分支（added / already-tracked / listed）都映射到 0——
 *     「已在追踪中」的幂等成功也是 0（contracts §2 第一行），这是六条里最容易被实现
 *     写成非 0 的一处，单独列一条用例钉住它。
 *   - AppError 五个分支逐一映射到 1/2/3/4/5。
 *   - 防回归：退出码 3 与 5 互不相等（见文末用例，钉的是 FR-030）。
 *
 * 不用 it.each：改用手写 for...of 循环逐条调用 it()，把 tag 原样拼进用例名里，
 * 失败时一眼就能看出是哪个分支挂的，且不依赖 it.each 的占位符格式（与 slug.test.ts 同一约定）。
 */

/**
 * 构造一条 TrackedRepo：canonical 是 branded CanonicalSlug、addedAt 是 branded IsoTimestamp，
 * 两者都只能从 schema 的 parse() 返回值拿到——宪法原则 I 禁止用 `as` 手造 branded 类型，
 * 这正是用 .brand() 而非手写品牌接口的理由（data-model.md §2 的「零断言要点」）。
 */
function makeTrackedRepo(canonical: string, addedAt: string): TrackedRepo {
  return {
    canonical: CanonicalSlugSchema.parse(canonical),
    display: canonical,
    addedAt: IsoTimestampSchema.parse(addedAt),
  };
}

const SAMPLE_REPO = makeTrackedRepo('vercel/next.js', '2026-12-05T10:00:00.000Z');

function ok(payload: CommandPayload): CliResult {
  return { tag: 'ok', payload };
}

function failed(error: AppError): CliResult {
  return { tag: 'failed', error };
}

/** 表驱动用例的形状：label 把 tag 放进用例名，失败时一眼看出是哪个分支挂的。 */
type ExitCodeCase = {
  readonly label: string;
  readonly result: CliResult;
  readonly expected: ExitCode;
};

const SUCCESS_CASES: readonly ExitCodeCase[] = [
  {
    label: "CommandPayload.tag === 'added' → 退出码 0",
    result: ok({ tag: 'added', repo: SAMPLE_REPO }),
    expected: 0,
  },
  {
    // 「已在追踪中」的幂等成功也是 0（FR-027 / contracts §2 第一行）——
    // 这是最容易被实现写成非 0 的一处，单独列一条用例钉住它。
    label: "CommandPayload.tag === 'already-tracked' → 退出码 0（幂等成功）",
    result: ok({ tag: 'already-tracked', repo: SAMPLE_REPO }),
    expected: 0,
  },
  {
    label: "CommandPayload.tag === 'listed' → 退出码 0",
    result: ok({ tag: 'listed', repos: [SAMPLE_REPO] }),
    expected: 0,
  },
];

const FAILURE_CASES: readonly ExitCodeCase[] = [
  {
    label: "AppError.tag === 'internal' → 退出码 1",
    result: failed({ tag: 'internal', detail: '示例内部错误' }),
    expected: 1,
  },
  {
    label: "AppError.tag === 'invalid-input' → 退出码 2",
    result: failed({
      tag: 'invalid-input',
      expected: 'owner/repo（或 https://github.com/owner/repo）',
      received: '"vercel"',
      hint: '需要恰好两段，用一个 / 分隔 owner 与 repo，且两段都不能为空',
    }),
    expected: 2,
  },
  {
    label: "AppError.tag === 'watchlist-corrupt' → 退出码 3",
    result: failed({
      tag: 'watchlist-corrupt',
      path: 'D:/Users/kata/.ghwatch/watchlist.json',
      reason: { tag: 'empty-file' },
    }),
    expected: 3,
  },
  {
    label: "AppError.tag === 'io-failure' → 退出码 4",
    result: failed({
      tag: 'io-failure',
      path: 'D:/Users/kata/.ghwatch/watchlist.json',
      operation: 'read',
      code: 'EACCES',
      message: '权限不足',
    }),
    expected: 4,
  },
  {
    label: "AppError.tag === 'watchlist-version-unsupported' → 退出码 5",
    result: failed({
      tag: 'watchlist-version-unsupported',
      path: 'D:/Users/kata/.ghwatch/watchlist.json',
      found: 2,
      supported: [1],
    }),
    expected: 5,
  },
];

describe('exitCodeOf', () => {
  describe("成功路径：CliResult.tag === 'ok' 的三个 CommandPayload 分支，全部映射到 0（FR-027）", () => {
    for (const { label, result, expected } of SUCCESS_CASES) {
      it(label, () => {
        expect(exitCodeOf(result)).toBe(expected);
      });
    }
  });

  describe('失败路径：AppError 五个分支逐一映射到各自的退出码（FR-027 / contracts §2）', () => {
    for (const { label, result, expected } of FAILURE_CASES) {
      it(label, () => {
        expect(exitCodeOf(result)).toBe(expected);
      });
    }
  });

  it('防回归：退出码 3（watchlist-corrupt）与 5（watchlist-version-unsupported）互不相等', () => {
    // 这条钉的是 FR-030 的硬要求：version-unsupported 情形下文件本身完好，只是版本比
    // 当前工具新；如果把它报成和「清单损坏」同一个退出码，会诱导用户删掉本来没问题的数据。
    // 上面两组表驱动用例已经各自验证了映射到 3 与映射到 5，这里额外验证两者不会被
    // 实现悄悄改成同一个值——纯粹的"验映射"测不出这种回归，必须单独断言不等。
    const corrupt = failed({
      tag: 'watchlist-corrupt',
      path: 'D:/Users/kata/.ghwatch/watchlist.json',
      reason: { tag: 'empty-file' },
    });
    const versionUnsupported = failed({
      tag: 'watchlist-version-unsupported',
      path: 'D:/Users/kata/.ghwatch/watchlist.json',
      found: 2,
      supported: [1],
    });

    expect(exitCodeOf(corrupt)).not.toBe(exitCodeOf(versionUnsupported));
  });
});
