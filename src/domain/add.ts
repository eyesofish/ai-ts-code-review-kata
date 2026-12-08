import { findByCanonical } from './tracked-repo.js';
import type { TrackedRepo } from './tracked-repo.js';
import type { RepoIdentity } from './slug.js';
import type { IsoTimestamp } from './time.js';

/**
 * 幂等添加的两种结果必须是两个分支，而不是一个布尔字段：调用方需要区分
 * "这次真的新增了一条记录" 与 "这个仓库早就在追踪中、什么都没发生"，
 * 不能都笼统报一个 success: true（FR-011）。布尔值只能表达"成功与否"，
 * 会把这两种完全不同的业务含义压扁成同一个字段，调用方（CLI 的渲染层）
 * 没法据此决定该说"已添加"还是"早已在追踪中"。
 */
export type AddDecision =
  | { readonly tag: 'insert'; readonly repo: TrackedRepo }
  | { readonly tag: 'already-tracked'; readonly existing: TrackedRepo };

/**
 * 纯函数、无 IO、不取时钟：now 由调用方一次性传入（FR-010），这样 addedAt
 * 在测试里完全可断言，本函数本身也是完全确定的——同样的三个入参永远
 * 产出同样的结果，不会因为"什么时候被调用"而改变行为。
 *
 * ⚠ 已裁决保留的张力点：now 与 already-tracked 分支同处一个函数签名内，
 * 而 now 实际只流向 insert 分支——这是仓库所有者 review 后明确保留的设计
 * （plan.md「所有者 review 后的契约变更」表第 1 行），不是疏漏。实现与后续
 * 重构不得以"收紧签名"为由把 now 拆成独立参数、改成惰性回调
 * `() => IsoTimestamp`，或拆成两个函数：现状让签名保持简单、调用方只需
 * 取一次时钟；惰性回调反而会把"什么时候真正取时钟"变成一个隐藏的时序
 * 问题，对 review 更不友好。
 *
 * 命中已有记录时必须返回数组里那条记录的原件（引用相同），绝不能用 now
 * 重建一个新的 TrackedRepo：FR-009 要求重复添加不得刷新已有记录的添加
 * 时间，SC-007 要求重复添加任意次数后 addedAt 始终是首次添加的时刻。
 * 判重只看规范形式——大小写差异视为同一仓库（FR-004）——这条规则已经
 * 实现在 findByCanonical 里，这里直接复用，不再重写一遍查找逻辑。
 */
export function decideAdd(
  existing: readonly TrackedRepo[],
  candidate: RepoIdentity,
  now: IsoTimestamp,
): AddDecision {
  const found = findByCanonical(existing, candidate.canonical);
  if (found !== undefined) {
    return { tag: 'already-tracked', existing: found };
  }
  return {
    tag: 'insert',
    repo: { canonical: candidate.canonical, display: candidate.display, addedAt: now },
  };
}
