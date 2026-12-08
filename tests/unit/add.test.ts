import { describe, expect, it } from 'vitest';
import { decideAdd } from '../../src/domain/add.js';
import { CanonicalSlugSchema } from '../../src/domain/slug.js';
import type { RepoIdentity } from '../../src/domain/slug.js';
import { IsoTimestampSchema } from '../../src/domain/time.js';
import type { IsoTimestamp } from '../../src/domain/time.js';
import type { TrackedRepo } from '../../src/domain/tracked-repo.js';

/**
 * T023：decideAdd 的两个分支（data-model.md §3「添加决策」，依赖 T021）。
 *
 * 断言粒度：本文件测的全是结构化数据（tag 判别字段、字段值、引用同一性），
 * 一律断确切值；decideAdd 本身不产生任何人类可读文案，不需要 toContain。
 *
 * 重点在 already-tracked 分支：FR-009 要求重复添加不得刷新已有记录的添加时间，
 * SC-007 要求重复添加任意次数后 addedAt 始终是首次添加的时刻。这两条合起来逼出一个
 * 比"字段值相等"更强的要求——命中时必须返回数组里那条记录的**原件**，而不是用 now
 * 重建一个字段值凑巧相同的新对象。toBe（引用比较）才能钉住这一点，toEqual（结构比较）
 * 对"命中分支偷偷重建对象"这类回归完全失明，详见下方具体用例旁的注释。
 */

/**
 * 构造一条 TrackedRepo：canonical 是 branded CanonicalSlug、addedAt 是 branded IsoTimestamp，
 * 两者都只能从 schema 的 parse() 返回值拿到——宪法原则 I 禁止用 `as` 手造 branded 类型
 * （data-model.md §2「零断言要点」）。display 作为独立参数而不是直接复用 canonical 字符串，
 * 因为本文件需要构造"display 与 canonical 大小写不同"的记录。
 */
function makeTrackedRepo(canonical: string, display: string, addedAt: string): TrackedRepo {
  return {
    canonical: CanonicalSlugSchema.parse(canonical),
    display,
    addedAt: IsoTimestampSchema.parse(addedAt),
  };
}

/** 构造一个 branded IsoTimestamp，用作传给 decideAdd 的 now 参数。 */
function makeNow(iso: string): IsoTimestamp {
  return IsoTimestampSchema.parse(iso);
}

/**
 * 构造一个候选 RepoIdentity。直接过 CanonicalSlugSchema 而不是经 parseRepoInput，
 * 是因为本文件测的是 decideAdd 本身（判重与是否刷新 addedAt），不是输入规范化
 * （trim / URL 提取那些属于 slug.test.ts 的职责）——直接构造能让每条用例只聚焦
 * decideAdd 真正要测的行为，且 canonical 同样只能从 schema 的 parse() 拿到，零断言。
 */
function makeCandidate(canonical: string, display: string): RepoIdentity {
  return {
    canonical: CanonicalSlugSchema.parse(canonical),
    display,
  };
}

describe('decideAdd —— data-model.md §3 添加决策', () => {
  describe('insert 分支：候选不在清单中', () => {
    it('空清单 + 一个候选 → insert，repo 字段取自候选，addedAt 等于传入的 now', () => {
      const now = makeNow('2026-12-06T08:00:00.000Z');
      const candidate = makeCandidate('vercel/next.js', 'vercel/next.js');

      const decision = decideAdd([], candidate, now);

      if (decision.tag !== 'insert') {
        expect.fail(`期望 tag === 'insert'，实际是 '${decision.tag}'`);
        return;
      }
      expect(decision.repo.canonical).toBe(candidate.canonical);
      expect(decision.repo.display).toBe(candidate.display);
      expect(decision.repo.addedAt).toBe(now);
    });

    it('非空清单但候选不在其中 → 同样 insert', () => {
      const existingList: readonly TrackedRepo[] = [
        makeTrackedRepo('microsoft/typescript', 'microsoft/TypeScript', '2026-11-01T00:00:00.000Z'),
      ];
      const now = makeNow('2026-12-06T08:00:00.000Z');
      const candidate = makeCandidate('vercel/next.js', 'vercel/next.js');

      const decision = decideAdd(existingList, candidate, now);

      if (decision.tag !== 'insert') {
        expect.fail(`期望 tag === 'insert'，实际是 '${decision.tag}'`);
        return;
      }
      expect(decision.repo.canonical).toBe(candidate.canonical);
      expect(decision.repo.display).toBe(candidate.display);
      expect(decision.repo.addedAt).toBe(now);
    });

    it('display 保留候选的原始大小写，不被小写化（FR-005）', () => {
      const now = makeNow('2026-12-06T08:00:00.000Z');
      const candidate = makeCandidate('vercel/next.js', 'Vercel/Next.js');

      const decision = decideAdd([], candidate, now);

      if (decision.tag !== 'insert') {
        expect.fail(`期望 tag === 'insert'，实际是 '${decision.tag}'`);
        return;
      }
      // 显式断言字面量而不只是"等于 candidate.display"：确保产出的 repo.display
      // 真的是候选的原始大小写形式，不是被 decideAdd 悄悄小写化成了 canonical 的样子。
      expect(decision.repo.display).toBe('Vercel/Next.js');
      expect(decision.repo.canonical).toBe('vercel/next.js');
    });
  });

  describe('already-tracked 分支：候选已在清单中（本文件的重点）', () => {
    it('命中时返回 existing 原件，addedAt 等于清单里的原值、绝不等于 now（FR-009 / SC-007）', () => {
      const existingRepo = makeTrackedRepo(
        'vercel/next.js',
        'vercel/next.js',
        '2026-12-01T00:00:00.000Z',
      );
      const existingList: readonly TrackedRepo[] = [existingRepo];
      // now 与清单里的原值明显不同：万一哪天两者凑巧相等，"等于原值"这一条断言
      // 会失去区分力——同时断言"等于原值"与"不等于 now"两条，才能真正钉住
      // "没有被刷新成 now"，而不是"凑巧还是这个值"。
      const now = makeNow('2026-12-31T23:59:59.000Z');
      const candidate = makeCandidate('vercel/next.js', 'vercel/next.js');

      const decision = decideAdd(existingList, candidate, now);

      if (decision.tag !== 'already-tracked') {
        expect.fail(`期望 tag === 'already-tracked'，实际是 '${decision.tag}'`);
        return;
      }
      expect(decision.existing.addedAt).toBe('2026-12-01T00:00:00.000Z');
      expect(decision.existing.addedAt).not.toBe(now);

      // ★ 引用相等断言（本文件最关键的一条，防的是什么必须写清楚）：
      // decision.existing 必须是 existingList 里那个对象本身，不是字段值相同的另一个对象。
      // toBe 是引用/同一性比较——这条钉的是"命中时绝不能用 now 重建一个 TrackedRepo"。
      // 如果实现从 `return { tag: 'already-tracked', existing: found }` 改成
      // `return { tag: 'already-tracked', existing: { ...found } }` 或者
      // `return { tag: 'already-tracked', existing: { canonical: found.canonical,
      // display: found.display, addedAt: found.addedAt } }`，字段值会全部一样，
      // 上面几条若改用 toEqual 的话照样能过，但只有这里的 toBe（引用比较）能抓到这种回归。
      // 如果将来有人觉得 toBe 太严格、想放宽成 toEqual，请先重读这段注释——
      // 放宽后这条用例就不再防得住"命中分支偷偷重建对象"这个真实缺陷类别了。
      expect(decision.existing).toBe(existingRepo);
    });

    it('仅大小写不同也视为同一仓库，返回的 display 是清单里原有的那个（FR-004 / US1 场景 3）', () => {
      const existingRepo = makeTrackedRepo(
        'vercel/next.js',
        'vercel/next.js',
        '2026-12-01T00:00:00.000Z',
      );
      const existingList: readonly TrackedRepo[] = [existingRepo];
      const now = makeNow('2026-12-31T23:59:59.000Z');
      // 候选的 canonical 与清单里的记录相同（判重只看 canonical，FR-004），
      // 但 display 大小写不同——这条用例钉的是"大小写差异不影响命中结果"。
      const candidate = makeCandidate('vercel/next.js', 'Vercel/Next.js');

      const decision = decideAdd(existingList, candidate, now);

      if (decision.tag !== 'already-tracked') {
        expect.fail(`期望 tag === 'already-tracked'，实际是 '${decision.tag}'`);
        return;
      }
      expect(decision.existing).toBe(existingRepo);
      // 返回的 display 是清单里原有的 'vercel/next.js'，不是候选本次传入的 'Vercel/Next.js'——
      // 命中分支完全不采纳候选的任何字段，只回放 existing 原件。
      expect(decision.existing.display).toBe('vercel/next.js');
      expect(decision.existing.display).not.toBe(candidate.display);
    });

    it('幂等性：连续调用三次都命中，addedAt 三次均等于首次值，且不修改原数组（SC-007）', () => {
      const existingRepo = makeTrackedRepo(
        'vercel/next.js',
        'vercel/next.js',
        '2026-12-01T00:00:00.000Z',
      );
      const existingList: readonly TrackedRepo[] = [existingRepo];
      const now = makeNow('2026-12-31T23:59:59.000Z');
      const candidate = makeCandidate('vercel/next.js', 'vercel/next.js');

      const decisions = [
        decideAdd(existingList, candidate, now),
        decideAdd(existingList, candidate, now),
        decideAdd(existingList, candidate, now),
      ];

      for (const decision of decisions) {
        if (decision.tag !== 'already-tracked') {
          expect.fail(`期望三次调用均 tag === 'already-tracked'，实际是 '${decision.tag}'`);
          return;
        }
        expect(decision.existing.addedAt).toBe('2026-12-01T00:00:00.000Z');
        expect(decision.existing).toBe(existingRepo);
      }

      // decideAdd 是纯函数、不改入参：三次调用后原数组的 length 与内容都不应变化——
      // 这顺带验证了它没有副作用（不会在"发现已存在"时偷偷 push/替换入参数组里的元素）。
      expect(existingList.length).toBe(1);
      expect(existingList[0]).toBe(existingRepo);
    });
  });
});
