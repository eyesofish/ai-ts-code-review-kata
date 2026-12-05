import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// 这份配置的职责：把宪法里「能被机器拦住」的条款全部机械化，
// 让人类 review 的注意力只花在机器拦不住的地方（主要是 `as` 和语义/边界判断）。
//
// 用 ESLint 核心的 defineConfig 而非 tseslint.config()：后者在 ESLint 10 下已废弃。
export default defineConfig([
  globalIgnores(['dist/**', 'coverage/**', '.kata/**', '.specify/**']),

  eslint.configs.recommended,

  // strictTypeChecked 带来 no-unsafe-* 系列（unsafe-assignment / member-access /
  // argument / call / return）。这是唯一能机械抓住「未经 zod 解析的外部 JSON
  // 直接当成领域模型使用」的规则组 —— 对应宪法原则 IV，比任何人工 review 都可靠。
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // 本配置文件自身不在 tsconfig 的 include 里，单独放行
          allowDefaultProject: ['*.js', '*.mjs', '*.cjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },

    linterOptions: {
      // 宪法「质量门禁」：禁止用 eslint-disable 注释绕过规则。
      // 这里是机械执行点 —— 内联注释被整体忽略，所以写了也不生效，底层规则照样报错。
      noInlineConfig: true,
    },

    rules: {
      // ── 原则 I：类型逃生舱禁令 ──
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-expect-error': true,
          'ts-nocheck': true,
          'ts-check': false,
        },
      ],
      // `as` 的机械锁：assertionStyle: 'never' 禁止一切类型断言，
      // 包括 `x as T`、`<T>x` 和能绕开"两类型不相关"检查的 `x as unknown as T`。
      // no-unnecessary-type-assertion 只删"多余的"断言，补不上这个洞 —— 两条都要。
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],

      // ── 原则 II：显式导出签名（该原则唯一的机械执行点）──
      '@typescript-eslint/explicit-module-boundary-types': 'error',

      // ── 原则 III：联合类型必须穷尽分支 ──
      '@typescript-eslint/switch-exhaustiveness-check': 'error',

      // ── 原则 VI：异常分支显式建模 ──
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',

      // ── 以下两条是对预设的覆盖：预设默认值与宪法直接冲突 ──

      // stylisticTypeChecked 默认要求对象类型用 interface。但可辨识联合只能用 type，
      // 于是会逼出「联合体用 type、它的成员用 interface」的割裂写法。
      // 本项目 zod 推导（z.infer）产出的也全是 type 别名 —— 统一到 type 更一致。
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],

      // stylisticTypeChecked 的 non-nullable-type-assertion-style 会建议把
      // `x as NonNullable<T>` 改写成 `x!` —— 而 `!` 是宪法原则 I 明令禁止的。
      // 这条规则会主动把人引向逃生舱，必须关掉。正解是显式分支处理，两者都不用。
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
    },
  },

  {
    // 测试文件放行非空断言：断言失败就是测试失败，不构成运行时隐患
    files: ['tests/**/*.ts', '**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
]);
