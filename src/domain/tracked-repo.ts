import type { CanonicalSlug } from './slug.js';
import type { IsoTimestamp } from './time.js';

/** 清单里的一条记录（领域视角）。本轮不含任何来自 GitHub 的字段 —— 本轮不联网 */
export type TrackedRepo = {
  readonly canonical: CanonicalSlug;
  readonly display: string;
  readonly addedAt: IsoTimestamp;
};

/**
 * 确定顺序：按规范标识（canonical）升序。用 `<` / `>` 直接比较而不用
 * `String.prototype.localeCompare` —— 后者依赖 ICU 与当前运行环境的 locale，
 * 同一份清单在 zh-CN 与 en-US 机器上可能排出不同顺序，正是 FR-023 要防的事。
 * `<` / `>` 比较的是确定性的 UTF-16 码元值，不受运行环境影响。
 *
 * 「码元 vs 码位」前提：JS 的 `<` / `>` 比较的是 UTF-16 **码元**，严格说与 Unicode
 * **码位**顺序在 BMP 之外（代理对）会分叉。但 FR-006 把仓库名限制在 `A-Za-z0-9._-`
 * 范围内，`canonical` 全部落在 ASCII，两种顺序在本项目的取值域上完全等价 ——
 * 这不是侥幸，是 FR-006 带来的真实保证。将来若放宽字符集允许非 ASCII 字符，
 * 这条「码元序 == 码位序」的前提要重新审（research.md R-05）。
 *
 * 入参是 `readonly` 数组：先 `[...repos]` 复制一份再 `sort`——
 * `Array.prototype.sort` 原地排序，直接对入参排序会悄悄改变调用方持有的数组。
 */
export function sortByCanonical(repos: readonly TrackedRepo[]): readonly TrackedRepo[] {
  return [...repos].sort((a, b) => (a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0));
}

/**
 * 判重只看规范形式，大小写差异视为同一仓库（FR-004）。命中返回该元素原件，
 * 未命中返回 `undefined`。不对 `canonical` 做 `toLowerCase()`：
 * `CanonicalSlug` 的不变量之一就是「已经小写」，再小写一次是冗余检查，
 * 在本仓库里会变成误导性信号。
 */
export function findByCanonical(
  repos: readonly TrackedRepo[],
  canonical: CanonicalSlug,
): TrackedRepo | undefined {
  return repos.find((repo) => repo.canonical === canonical);
}
