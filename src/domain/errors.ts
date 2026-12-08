import { z } from 'zod';

/**
 * 清单文件损坏的三种具体原因拆成联合类型而不是塞进一句 message：
 * 三种原因对用户「下一步该做什么」的提示完全不同——空文件大概率是写入中断残留，
 * JSON 语法错误要看是不是被手工改坏，形状不对则需要指明具体是哪些字段/哪一条记录。
 * 把它们摊在类型上，渲染层才能针对每一种给出不同的提示文案。
 */
export type CorruptReason =
  | { readonly tag: 'empty-file' }
  | { readonly tag: 'invalid-json'; readonly message: string }
  | { readonly tag: 'shape-mismatch'; readonly issues: readonly string[] };

/**
 * 原子写入编排拆成的具体步骤名，用作 io-failure 诊断里的定位信息：
 * 同样是「IO 失败」，发生在 read 阶段意味着读不到旧文件，发生在 commit-rename 阶段
 * 则意味着新内容未能生效但旧文件仍完好——对用户是两种完全不同的处境，
 * 必须作为结构化字段带出来，而不是只留一句笼统的「写入失败」。
 */
export type IoOperation = 'read' | 'create-dir' | 'write-temp' | 'commit-rename' | 'cleanup-temp';

/**
 * 一切失败都是这个联合的成员，没有裸 Error、没有 string、没有抛到顶层的异常（FR-018）。
 * 字段设计都是为了 SC-003：用户只凭一行输出就要能定位问题，所以路径、期望、实际收到什么
 * 必须是结构化字段，而不是拼进一个 message 里。
 *
 * `watchlist-corrupt` 与 `watchlist-version-unsupported` 的 `path` 字段不是可选装饰——
 * FR-015 与 FR-030 都要求诊断里出现存储文件的完整路径，缺了它用户没法知道该去改哪个文件。
 */
export type AppError =
  | {
      readonly tag: 'invalid-input';
      readonly expected: string;
      readonly received: string;
      readonly hint: string;
    }
  | { readonly tag: 'watchlist-corrupt'; readonly path: string; readonly reason: CorruptReason }
  | {
      readonly tag: 'watchlist-version-unsupported';
      readonly path: string;
      readonly found: number;
      readonly supported: readonly number[];
    }
  | {
      readonly tag: 'io-failure';
      readonly path: string;
      readonly operation: IoOperation;
      readonly code: string;
      readonly message: string;
    }
  | { readonly tag: 'internal'; readonly detail: string };

/**
 * 收窄 catch (e) 时只认 code 与 message 两个字段：收窄的目的只是分支判断，
 * 多余键对判断没有用，没必要透传，所以用 z.object 而不是 z.looseObject。
 *
 * 用 z.object 而非只认可枚举属性的手写实现是本文件最容易被改错的一点（已实测）：
 * Error 实例的 message 是不可枚举属性（继承自 Error.prototype 的访问器默认
 * enumerable: false），若用 Object.keys() 之类先枚举再取值的写法会直接漏掉它；
 * 但 zod 的 object schema 校验走的是逐键属性读取（对每个已声明的 key 做 obj[key]），
 * 不依赖 Object.keys() 先枚举出键名，所以即使 message 不可枚举也能读到。
 * 这也是下面 narrowThrown 能把真实的 Node errno 错误（如 Object.assign(new Error(...），
 * { code: 'EACCES' })）正确收进 errno 分支、而不是全部跌进 opaque 分支的前提。
 */
const ErrnoLikeSchema = z.object({ code: z.string(), message: z.string() });

/**
 * catch (e) 里的 e 是 unknown，宪法禁止直取 e.message，必须先收窄成这个联合才能使用。
 * errno 分支覆盖 Node 系统调用抛出的错误（fs / util 等都以 { code, message } 形状抛出）；
 * opaque 分支兜底一切收不出该形状的值，只承诺「有可读文本、不丢信息」，不承诺具体语义——
 * 调用方不应该再对 opaque.text 的内容做任何结构化假设。
 */
export type NarrowedThrown =
  | { readonly tag: 'errno'; readonly code: string; readonly message: string }
  | { readonly tag: 'opaque'; readonly text: string };

/**
 * 全仓库所有 catch 块的唯一出口（research.md R-06）：parseArgv、store/read、store/write
 * 等每一处 try/catch 都只应调用这一个函数做收窄，不得各自写 instanceof 收窄链——
 * 这样「异常是怎么被收窄的」在 review 时只需要看这一个函数。
 */
export function narrowThrown(e: unknown): NarrowedThrown {
  const parsed = ErrnoLikeSchema.safeParse(e);
  if (parsed.success) {
    return { tag: 'errno', code: parsed.data.code, message: parsed.data.message };
  }
  // 收不出 errno 形状时落到兜底分支：不直取 e.message（宪法禁止），
  // 改用 String() 的通用字符串转换拿可读文本——对字符串、数字等原样转换，
  // 对 Error 实例命中其覆写过的 toString()（返回"名称: 消息"），绝不丢弃信息、绝不空 catch。
  return { tag: 'opaque', text: String(e) };
}
