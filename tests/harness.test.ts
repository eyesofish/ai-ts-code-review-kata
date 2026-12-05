import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// 本文件是「门禁自检」，不属于 ghwatch 的功能代码。
// 存在的意义：在任何 feature 代码落地之前，先确认 npm run verify 的三道闸门
// （tsc --noEmit / eslint / vitest）真的会跑起来，而不是因为没有输入文件而空转通过。
// 顺带钉死宪法原则 IV 的基本手法：外部数据必须经 zod 解析，而不是用 as 蒙过去。
describe('kata 门禁自检', () => {
  it('zod 在运行时拦住不合法的外部数据', () => {
    const RepoSchema = z.object({
      fullName: z.string(),
      stars: z.number().int().nonnegative(),
    });

    // 刻意声明为 unknown：模拟 API 响应 —— 编译期对它一无所知
    const fromNetwork: unknown = { fullName: 'vercel/next.js', stars: -1 };

    expect(RepoSchema.safeParse(fromNetwork).success).toBe(false);
  });

  it('解析成功后类型已被收窄，无需任何断言', () => {
    const RepoSchema = z.object({ fullName: z.string() });
    const fromNetwork: unknown = { fullName: 'vercel/next.js' };

    const result = RepoSchema.safeParse(fromNetwork);

    // safeParse 返回的就是可辨识联合（success: true | false）。
    // 先排除失败分支，剩下的分支里 result.data 自动有类型 —— 这是原则 III + IV 的联动效果。
    if (!result.success) {
      expect.fail('合法数据不应解析失败');
    }
    expect(result.data.fullName).toBe('vercel/next.js');
  });
});
