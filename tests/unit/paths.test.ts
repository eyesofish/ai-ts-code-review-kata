import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DATA_DIR_NAME,
  resolveStorageLayout,
  STORAGE_ROOT_ENV,
  WATCHLIST_FILE_NAME,
} from '../../src/store/paths.js';
import type { EnvReader } from '../../src/ports.js';

/**
 * T019：resolveStorageLayout 的五种边界情形（环境变量未设置 / 空串 / 纯空白 /
 * 相对路径配不同 cwd / 首尾带空白的绝对路径）。
 *
 * 本文件全程不读、不改真实 process.env：EnvReader 这个端口存在的意义就是让
 * "环境变量从哪里读"可以被显式替换掉（research.md R-14）。真去读 process.env
 * 会让"未设置 / 设为某个值"这两种状态依赖测试进程当时的真实环境变量表——
 * 既不可控，也可能被同机其他进程或 CI 配置意外污染，等于在端口之外又开了一个
 * 副作用口子。下面两个工厂函数专门用来顶替它。
 */

/** 只认 STORAGE_ROOT_ENV 这一个变量名，返回给定值；查询其他名字时返回 undefined。 */
function makeEnvWithRoot(value: string): EnvReader {
  return {
    get: (name: string): string | undefined => (name === STORAGE_ROOT_ENV ? value : undefined),
  };
}

/** 模拟"环境变量完全未设置"：任何变量名一律返回 undefined。 */
function makeUnsetEnv(): EnvReader {
  return {
    get: (): string | undefined => undefined,
  };
}

describe('resolveStorageLayout', () => {
  it('环境变量未设置时走 homeDir，且不报错', () => {
    const env = makeUnsetEnv();
    const homeDir = 'D:/Users/kata-home';
    const cwd = 'D:/Users/kata-home/irrelevant-cwd';

    const outcome = resolveStorageLayout(env, homeDir, cwd);

    if (outcome.tag !== 'ok') {
      expect.fail(`期望 tag === 'ok'，实际是 '${outcome.tag}'`);
      return;
    }

    // 未设置时这条路径不过 StorageRootSchema，rootDir 必须是原样传入的 homeDir，不带任何变形。
    expect(outcome.layout.rootDir).toBe(homeDir);

    // dataDir / filePath 用同一套 path.join 在测试里算一遍作为期望值，
    // 两边走相同的平台路径分隔符规范化，断言才稳（不猜测具体是 / 还是 \）。
    const expectedDataDir = path.join(homeDir, DATA_DIR_NAME);
    const expectedFilePath = path.join(expectedDataDir, WATCHLIST_FILE_NAME);
    expect(outcome.layout.dataDir).toBe(expectedDataDir);
    expect(outcome.layout.filePath).toBe(expectedFilePath);
  });

  it('空串被拒绝，且不回退到传入的 homeDir', () => {
    const env = makeEnvWithRoot('');
    // 用一个真实文件系统里不存在、但字符上好认的 homeDir：
    // 如果实现悄悄回退到它，下面对 error 内容的 not.toContain 断言会当场抓到。
    const homeDir = '/home/kata-should-not-be-used';
    const cwd = '/workspace/irrelevant-cwd';

    const outcome = resolveStorageLayout(env, homeDir, cwd);

    if (outcome.tag !== 'rejected') {
      expect.fail(`期望 tag === 'rejected'，实际是 '${outcome.tag}'`);
      return;
    }
    // 判别字段已经保证了结构上不存在 layout；这里再加一条运行时断言兜底（FR-029）。
    expect(outcome).not.toHaveProperty('layout');

    if (outcome.error.tag !== 'invalid-input') {
      expect.fail(`期望 error.tag === 'invalid-input'，实际是 '${outcome.error.tag}'`);
      return;
    }

    expect(outcome.error.expected.length).toBeGreaterThan(0);
    expect(outcome.error.received.length).toBeGreaterThan(0);
    expect(outcome.error.hint.length).toBeGreaterThan(0);

    // 空串场景：received 里不应出现任何空白字符——这是与下面"纯空白"场景的区分点。
    expect(outcome.error.received).not.toMatch(/\s/);

    // 关键断言：错误信息里完全不出现传入的 homeDir —— 证明没有静默回退（FR-029）。
    expect(JSON.stringify(outcome.error)).not.toContain(homeDir);
  });

  it('纯空白被拒绝，且不回退到传入的 homeDir', () => {
    const env = makeEnvWithRoot('   ');
    const homeDir = '/home/kata-should-not-be-used';
    const cwd = '/workspace/irrelevant-cwd';

    const outcome = resolveStorageLayout(env, homeDir, cwd);

    if (outcome.tag !== 'rejected') {
      expect.fail(`期望 tag === 'rejected'，实际是 '${outcome.tag}'`);
      return;
    }
    expect(outcome).not.toHaveProperty('layout');

    if (outcome.error.tag !== 'invalid-input') {
      expect.fail(`期望 error.tag === 'invalid-input'，实际是 '${outcome.error.tag}'`);
      return;
    }

    expect(outcome.error.expected.length).toBeGreaterThan(0);
    expect(outcome.error.received.length).toBeGreaterThan(0);
    expect(outcome.error.hint.length).toBeGreaterThan(0);

    // 纯空白场景：received 里必须能看到空白字符，与上面"空串"场景区分开。
    expect(outcome.error.received).toMatch(/\s/);

    expect(JSON.stringify(outcome.error)).not.toContain(homeDir);
  });

  it('相对路径：同一个相对路径配两个不同的 cwd，解出两个不同的 filePath', () => {
    // 不调用 process.chdir()、不读 process.cwd() —— 两个 cwd 直接用字面量传入。
    // 这条钉的是"解析基准来自参数而不是 process.cwd()"（research.md R-14）。
    const env = makeEnvWithRoot('./rel');
    const homeDir = '/home/irrelevant-for-this-case';
    const cwdA = '/workspace/project-a';
    const cwdB = '/workspace/project-b';

    const outcomeA = resolveStorageLayout(env, homeDir, cwdA);
    const outcomeB = resolveStorageLayout(env, homeDir, cwdB);

    if (outcomeA.tag !== 'ok') {
      expect.fail(`期望 outcomeA.tag === 'ok'，实际是 '${outcomeA.tag}'`);
      return;
    }
    if (outcomeB.tag !== 'ok') {
      expect.fail(`期望 outcomeB.tag === 'ok'，实际是 '${outcomeB.tag}'`);
      return;
    }

    // 期望值同样用 path.resolve 在测试里算一遍，两边走相同的平台规范化。
    const expectedRootA = path.resolve(cwdA, './rel');
    const expectedRootB = path.resolve(cwdB, './rel');

    expect(outcomeA.layout.rootDir).toBe(expectedRootA);
    expect(outcomeB.layout.rootDir).toBe(expectedRootB);

    // 核心断言：两个不同 cwd 解出两个不同的 filePath，且各自以对应的根为前缀。
    // 不去猜具体的分隔符形态，只断言"互不相等"与"各自以对应前缀开头"这两个实质。
    expect(outcomeA.layout.filePath).not.toBe(outcomeB.layout.filePath);
    expect(outcomeA.layout.filePath.startsWith(expectedRootA)).toBe(true);
    expect(outcomeB.layout.filePath.startsWith(expectedRootB)).toBe(true);
  });

  it('首尾带空白的绝对路径：空白被 trim 掉，不残留在解出的路径里', () => {
    const env = makeEnvWithRoot('  C:/tmp  ');
    const homeDir = '/home/irrelevant-for-this-case';
    const cwd = '/workspace/irrelevant-cwd';

    const outcome = resolveStorageLayout(env, homeDir, cwd);

    if (outcome.tag !== 'ok') {
      expect.fail(`期望 tag === 'ok'，实际是 '${outcome.tag}'`);
      return;
    }

    // 开发机是 Windows：path.resolve 会把 / 规范成 \，对 filePath 做跨平台逐字相等断言
    // 会很脆弱。这里断言的是"trim 已经生效"这一实质——trim 在 min 之前生效（research.md R-14），
    // 所以解出的路径里不应残留首尾空白，也不应出现"写进路径中间的双空格"这种残留片段。
    // （若实现忘了 trim，直接把带空白的原串交给 path.resolve，解出的路径会带着这段空白一起
    // 拼进去，下面几条断言会直接抓到——不是恒真的空话断言。）
    expect(outcome.layout.rootDir).toBe(outcome.layout.rootDir.trim());
    expect(outcome.layout.rootDir).not.toContain('  ');
    expect(outcome.layout.dataDir).toBe(outcome.layout.dataDir.trim());
    expect(outcome.layout.filePath).toBe(outcome.layout.filePath.trim());
  });
});
