import { describe, expect, it } from 'vitest';
import { parseRepoInput } from '../../src/domain/slug.js';
import type { RepoInputOutcome } from '../../src/domain/slug.js';

/**
 * 覆盖 data-model.md §3 输入对照表的全部 11 行，外加 research.md R-13 的同形字回归测试。
 *
 * 断言粒度（FR-031 / clarify 第 5 问）：
 *   - ok 分支：断言 canonical / display 的确切值 —— 这两个是结构化数据，不是文案。
 *   - rejected 分支：只断言 error.tag、expected/received/hint 三字段非空、
 *     以及 received 能看出原始输入；不断言 zod 的 issue message
 *     （research.md R-12：这条路径本就不转发 zod 文案，断言它等于把实现细节钉死）。
 *
 * 不用 it.each：改用手写 for...of 循环逐条调用 it()，把输入值原样拼进用例名里，
 * 失败时一眼就能看出是表里哪一行输入挂的，且不依赖 it.each 的 printf 占位符格式。
 */

/** ok 分支的断言：先排除 rejected 分支，再比对 canonical / display 的确切值。 */
function assertAccepted(
  outcome: RepoInputOutcome,
  expectedCanonical: string,
  expectedDisplay: string,
): void {
  if (outcome.tag !== 'ok') {
    expect.fail(`期望被接受，但实际被拒绝：${JSON.stringify(outcome)}`);
    return;
  }
  expect(outcome.identity.canonical).toBe(expectedCanonical);
  expect(outcome.identity.display).toBe(expectedDisplay);
}

/**
 * rejected 分支的断言：先排除 ok 分支，再确认错误是 invalid-input
 * （parseRepoInput 目前只产生这一种错误 tag；若将来漏出别的 tag，这里会显式报错，
 * 而不是悄悄访问一个不存在的字段）。
 *
 * rawInput 是调用 parseRepoInput 时传入的原始字符串（未 trim）：received 字段
 * 必须原样回显它，这样才能验证"看得出首尾空白"这条要求，而不只是"非空"。
 * expectedHintSubstring 可选：只在需要钉住某条具体提示文案关键词时才传。
 */
function assertRejected(
  outcome: RepoInputOutcome,
  rawInput: string,
  expectedHintSubstring?: string,
): void {
  if (outcome.tag !== 'rejected') {
    expect.fail(`期望被拒绝，但实际被接受：${JSON.stringify(outcome)}`);
    return;
  }
  const { error } = outcome;
  if (error.tag !== 'invalid-input') {
    expect.fail(`期望 invalid-input 错误，但实际 tag 为 "${error.tag}"`);
    return;
  }
  expect(error.expected.length).toBeGreaterThan(0);
  expect(error.hint.length).toBeGreaterThan(0);
  expect(error.received).toContain(rawInput);
  if (expectedHintSubstring !== undefined) {
    expect(error.hint).toContain(expectedHintSubstring);
  }
}

describe('parseRepoInput —— data-model.md §3 输入对照表', () => {
  describe('对照表第 1-4 行：合法 owner/repo、大小写、首尾空白、GitHub URL 三种写法', () => {
    type OkCase = readonly [input: string, canonical: string, display: string];

    const cases: readonly OkCase[] = [
      ['vercel/next.js', 'vercel/next.js', 'vercel/next.js'],
      // display 保留原始大小写，canonical 统一小写——同一仓库的两种写法（FR-004/FR-005）
      ['Vercel/Next.js', 'vercel/next.js', 'Vercel/Next.js'],
      // 去两端空白（FR-002）
      ['  vercel/next.js  ', 'vercel/next.js', 'vercel/next.js'],
      ['https://github.com/vercel/next.js', 'vercel/next.js', 'vercel/next.js'],
      // 带尾部 / 的变体（FR-003）
      ['https://github.com/vercel/next.js/', 'vercel/next.js', 'vercel/next.js'],
      // 带 .git 后缀的变体（FR-003）
      ['https://github.com/vercel/next.js.git', 'vercel/next.js', 'vercel/next.js'],
    ];

    for (const [input, canonical, display] of cases) {
      it(`${JSON.stringify(input)} 应被接受，canonical=${canonical} display=${display}`, () => {
        assertAccepted(parseRepoInput(input), canonical, display);
      });
    }
  });

  describe('对照表第 5 行：非 github.com 主机一律拒绝（FR-003）', () => {
    it('https://gitlab.com/a/b 被拒绝，提示里点名 github.com', () => {
      assertRejected(
        parseRepoInput('https://gitlab.com/a/b'),
        'https://gitlab.com/a/b',
        'github.com',
      );
    });
  });

  describe('对照表第 6 行：元组长度不对或某段为空（FR-001）', () => {
    const cases: readonly string[] = ['vercel', 'vercel/', '/next.js', 'a/b/c'];

    for (const input of cases) {
      it(`${JSON.stringify(input)} 被拒绝`, () => {
        assertRejected(parseRepoInput(input), input);
      });
    }
  });

  describe('对照表第 7 行：空输入 / 纯空白输入被拒绝', () => {
    const cases: readonly string[] = ['', '   '];

    for (const input of cases) {
      it(`${JSON.stringify(input)} 被拒绝，received 能看出原始输入（含空白）`, () => {
        assertRejected(parseRepoInput(input), input);
      });
    }
  });

  describe('对照表第 8 行：段内含空格 / ~ / : / ? 被拒绝（FR-006 段内正则）', () => {
    // 非法字符放在 repo 段中间而非整条输入的首尾，避免被前置的 trim() 顺手去掉，
    // 真正测的是"段内字符集"这条规则，不是"首尾空白"那条（已在第 7 行覆盖过）。
    const cases: readonly string[] = ['owner/re po', 'owner/re~po', 'owner/re:po', 'owner/re?po'];

    for (const input of cases) {
      it(`${JSON.stringify(input)} 被拒绝`, () => {
        assertRejected(parseRepoInput(input), input);
      });
    }
  });

  describe('对照表第 9 行：owner > 39 或 repo > 100 字符被拒绝，边界值放行（FR-006）', () => {
    const ownerAtLimit = 'a'.repeat(39);
    const ownerOverLimit = 'a'.repeat(40);
    const repoAtLimit = 'a'.repeat(100);
    const repoOverLimit = 'a'.repeat(101);

    it('owner 恰好 39 字符（上限内）应被接受', () => {
      const input = `${ownerAtLimit}/x`;
      assertAccepted(parseRepoInput(input), input, input);
    });

    it('owner 40 字符（超过上限）应被拒绝', () => {
      const input = `${ownerOverLimit}/x`;
      assertRejected(parseRepoInput(input), input);
    });

    it('repo 恰好 100 字符（上限内）应被接受', () => {
      const input = `x/${repoAtLimit}`;
      assertAccepted(parseRepoInput(input), input, input);
    });

    it('repo 101 字符（超过上限）应被拒绝', () => {
      const input = `x/${repoOverLimit}`;
      assertRejected(parseRepoInput(input), input);
    });
  });

  describe('对照表第 10 行：owner 段连字符规则 —— 不得首尾、不得连续（FR-006）', () => {
    const cases: readonly string[] = ['-bad/x', 'bad-/x', 'a--b/x'];

    for (const input of cases) {
      it(`${JSON.stringify(input)} 被拒绝`, () => {
        assertRejected(parseRepoInput(input), input);
      });
    }
  });

  describe('对照表第 11 行：repo 段不得以 . 开头（FR-006）', () => {
    it('owner/.github 被拒绝 —— 已裁决的已知偏差，不是 bug', () => {
      // owner/.github 在真实 GitHub 上是合法仓库（用于仓库级配置文件），
      // 但 FR-006 要求所有 repo 段一律不得以 . 开头，所有者已裁决维持拒绝
      // （见 spec.md Assumptions、plan.md 风险 1）。这里断言拒绝是在钉住这条裁决，
      // 不是实现有 bug —— 这条测试将来不应被"修好"。
      assertRejected(parseRepoInput('owner/.github'), 'owner/.github');
    });

    it('owner/. 被拒绝', () => {
      assertRejected(parseRepoInput('owner/.'), 'owner/.');
    });

    it('owner/.. 被拒绝', () => {
      assertRejected(parseRepoInput('owner/..'), 'owner/..');
    });
  });

  describe('R-13 回归：display 必须独立校验，不能靠"小写形式合法"推断', () => {
    // 开尔文符号 U+212A 是大写 K 的同形字：它的 toLowerCase() 是 ASCII 的 'k'，
    // 但它本身不是 ASCII 字符。若 DisplaySlugSchema 曾经退化成
    // `CanonicalSlugSchema.safeParse(s.toLowerCase())` 这种推断式写法
    // （research.md R-13 记录的初稿错误做法，已被所有者 review 打回），
    // 这个输入会被错误地当作"小写后合法，原始形式也合法"而放行 ——
    // 且跨字段比对 display.toLowerCase() === canonical 还会一路通过、缺口完全无声。
    // 这里钉的就是这条回归：display 必须有自己独立的一次 parse，而不是从别处推断出来。
    // 若有人把 DisplaySlugSchema 改回委托 CanonicalSlugSchema 的推断式写法，
    // 这条用例会变红。
    // 用 String.fromCodePoint 构造而不是在源码里直接字面写这个字符（哪怕用转义），
    // 是为了避免源码本身也变成一处容易被看错的同形字现场——0x212a 这个十六进制数字
    // 本身没有歧义，review 时不需要靠字体/编辑器才能分辨这是哪个字符。
    const KELVIN_SIGN = String.fromCodePoint(0x212a);

    it('以 U+212A 开头的展示名必须被拒绝', () => {
      const input = `${KELVIN_SIGN}/x`;
      assertRejected(parseRepoInput(input), input);
    });

    it('U+212A 出现在 repo 段同样必须被拒绝（同一回归的另一侧）', () => {
      const input = `owner/${KELVIN_SIGN}`;
      assertRejected(parseRepoInput(input), input);
    });
  });
});
