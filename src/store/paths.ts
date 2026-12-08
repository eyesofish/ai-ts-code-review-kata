import path from 'node:path';
import { z } from 'zod';
import type { AppError } from '../domain/errors.js';
import type { EnvReader } from '../ports.js';

/**
 * 覆盖存储根目录的环境变量名；完整存储路径固定拼成 <root>/.ghwatch/watchlist.json。
 * 三个常量用 as const 固定为字面量类型，避免调用方把它们当成任意 string 误用或篡改。
 */
export const STORAGE_ROOT_ENV = 'GHWATCH_ROOT' as const;
export const DATA_DIR_NAME = '.ghwatch' as const;
export const WATCHLIST_FILE_NAME = 'watchlist.json' as const;

export type StorageLayout = {
  readonly rootDir: string;
  readonly dataDir: string;
  readonly filePath: string;
};

export type StorageLayoutOutcome =
  | { readonly tag: 'ok'; readonly layout: StorageLayout }
  | { readonly tag: 'rejected'; readonly error: AppError };

/**
 * 环境变量这条外部入口的运行时校验（宪法原则 IV / FR-017）。argv、清单文件、环境变量是
 * 点名的三条外部入口，一视同仁都要过 schema——哪怕它表面上只是一个路径字符串，也不给它
 * 开"反正只是个 string，手搓一下 trim/length 判断就够了"的后门。
 *
 * 实测语义（zod 4.6.7，research.md R-14）：trim 在 min 之前生效，所以 '' 与 '   '
 * 都会落到 rejected；'  C:/tmp  ' 解出的是去掉首尾空白后的 'C:/tmp'。首尾空白选择
 * trim 而不是直接报错：那更可能是设置环境变量时的笔误而非用户有意义的路径字符——
 * Windows 上带尾随空格的路径本身就不合法，留着它只会把一次笔误换成一个更难看懂的 ENOENT。
 */
export const StorageRootSchema = z.string().trim().min(1);

/** 路径拼装只有这一处，rootDir 一旦确定，dataDir / filePath 的推导对两条调用路径完全一致 */
function buildLayout(rootDir: string): StorageLayout {
  const dataDir = path.join(rootDir, DATA_DIR_NAME);
  const filePath = path.join(dataDir, WATCHLIST_FILE_NAME);
  return { rootDir, dataDir, filePath };
}

/**
 * rootDir 的决定流程故意分成"未设置"与"已设置"两条路径，而不是把 env.get() 的结果
 * 先 `?? ''` 垂直合并后再统一丢进一次 schema 调用：
 *
 * - 未设置（env.get 返回 undefined）→ 直接取 homeDir，**不过 StorageRootSchema**。
 *   "未设置"是默认行为，不是一次失败的输入校验，不该被拒绝、也不该报错。
 * - 已设置 → 一律过 StorageRootSchema；空串或纯空白 → 拒绝并报 invalid-input，
 *   绝不静默回退到 homeDir（FR-029）——静默回退会让用户以为自己写进了隔离目录，
 *   实际却悄悄污染了真实主目录，而且这种错误完全无声，用户根本不会察觉。
 *
 * 把两种情形合并成一次 schema 调用会丢掉"未设置"与"设了空字符串"之间的区别，
 * 而这正是 FR-029 要保留的区别——合并等于替用户做了一个他没同意的选择。
 *
 * 相对路径以传入的 cwd 为基准解析（path.resolve(cwd, root)）。cwd 是调用方显式传入的
 * Ports 字段，这里不读 process.cwd()：直接读进程工作目录是端口之外的隐式输入，会让
 * "GHWATCH_ROOT 是相对路径"这条分支的行为取决于测试进程当时所在的目录，既不可控也不可断言。
 * path.resolve 对绝对路径是幂等的、对相对路径以 cwd 为基准，两种输入形态一行覆盖。
 */
export function resolveStorageLayout(
  env: EnvReader,
  homeDir: string,
  cwd: string,
): StorageLayoutOutcome {
  const envValue = env.get(STORAGE_ROOT_ENV);

  if (envValue === undefined) {
    return { tag: 'ok', layout: buildLayout(homeDir) };
  }

  const parsed = StorageRootSchema.safeParse(envValue);
  if (!parsed.success) {
    return {
      tag: 'rejected',
      error: {
        tag: 'invalid-input',
        expected: '非空、且不是纯空白的目录路径',
        received: `"${envValue}"`,
        hint: `环境变量 ${STORAGE_ROOT_ENV} 不会回退到默认主目录，请给出一个非空路径`,
      },
    };
  }

  return { tag: 'ok', layout: buildLayout(path.resolve(cwd, parsed.data)) };
}
