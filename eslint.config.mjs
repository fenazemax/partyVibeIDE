// Type-aware ESLint for correctness bug classes TypeScript alone cannot catch:
// unhandled promises, hook dependency mistakes and cross-layer imports.
// Run: pnpm lint:ts  (or `pnpm lint:ts -- --fix` for safe autofixes)
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import boundaries from 'eslint-plugin-boundaries';

const TYPESCRIPT_FILES = [
  'apps/desktop/src/**/*.{ts,tsx}',
  'apps/server/src/**/*.ts',
  'packages/*/src/**/*.ts',
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/.turbo/**',
      '**/coverage/**',
      'reports/**',
      '.stryker-tmp/**',
      '.spannercg/**',
    ],
    linterOptions: {
      // Existing files carry disable comments for rules outside this focused set.
      reportUnusedDisableDirectives: 'off',
    },
  },
  {
    files: TYPESCRIPT_FILES,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: [
          './apps/desktop/tsconfig.node.json',
          './apps/desktop/tsconfig.web.json',
          './apps/server/tsconfig.json',
          './packages/*/tsconfig.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
      boundaries,
    },
    settings: {
      'boundaries/include': ['apps/**/*', 'packages/**/*'],
      'boundaries/ignore': ['apps/desktop/tests/**', 'apps/server/tests/**'],
      'boundaries/elements': [
        { type: 'renderer', pattern: 'apps/desktop/src/renderer/**' },
        { type: 'main', pattern: 'apps/desktop/src/main/**' },
        { type: 'preload', pattern: 'apps/desktop/src/preload/**' },
        { type: 'daemon', pattern: 'apps/desktop/src/daemon/**' },
        { type: 'server', pattern: 'apps/server/src/**' },
        { type: 'shared', pattern: 'packages/shared/src/**' },
        { type: 'agent-adapters', pattern: 'packages/agent-adapters/src/**' },
      ],
    },
    rules: {
      // Async correctness: ignored promises, promises in void contexts, stray await.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            { from: { element: { type: 'renderer' } }, allow: { to: { element: { types: ['renderer', 'shared', 'agent-adapters'] } } } },
            { from: { element: { type: 'main' } }, allow: { to: { element: { types: ['main', 'preload', 'daemon', 'shared', 'agent-adapters'] } } } },
            { from: { element: { type: 'preload' } }, allow: { to: { element: { types: ['preload', 'shared'] } } } },
            { from: { element: { type: 'daemon' } }, allow: { to: { element: { types: ['daemon', 'shared', 'agent-adapters'] } } } },
            { from: { element: { type: 'server' } }, allow: { to: { element: { types: ['server', 'shared'] } } } },
            { from: { element: { type: 'shared' } }, allow: { to: { element: { types: ['shared'] } } } },
            { from: { element: { type: 'agent-adapters' } }, allow: { to: { element: { types: ['agent-adapters', 'shared'] } } } },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/renderer/src/**/*.{ts,tsx}'],
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
