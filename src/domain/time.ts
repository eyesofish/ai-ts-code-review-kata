import { z } from 'zod';

/**
 * 时间戳在 schema、领域模型、落盘内容里全程保持 ISO 字符串，不转换成 Date：
 * 转成 Date 以后，写回磁盘必经 toISOString()，会把 "...T10:00:00Z" 规范化成
 * "...T10:00:00.000Z"—— 这是对用户文件内容的静默改写。FR-009 要求重复添加不得
 * 修改已有记录，FR-016 的整体精神是不糟蹋用户数据，一次毫米级的格式规范化照样
 * 违背这两条（research.md R-09）。代价是领域层拿不到可直接做时间运算的类型；
 * 本轮排序按 slug 不按时间（见 research.md R-05），不需要这个能力，真要算
 * "多久没同步"时再在那一个使用点显式转换，比全程用 Date 往返更可控、更少意外改写。
 *
 * z.iso.datetime() 默认只接受 Z 结尾，拒绝 +08:00 这类带偏移量的写法。本工具是
 * 这份清单文件唯一的写入方——所有 addedAt 都由本工具用 Z 结尾的形式产出，所以
 * 收紧到只认 Z，可以让"被手工编辑过、换成了带时区偏移写法"的时间戳在这道形状
 * 闸门就被拦下、报成 watchlist-corrupt，而不是悄悄通过校验混进领域模型，
 * 在后续比较或展示时表现出一个格式不一致、却查不出来源的时间戳。
 */
export const IsoTimestampSchema = z.iso.datetime().brand<'IsoTimestamp'>();

export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;
