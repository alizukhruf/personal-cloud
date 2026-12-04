import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

const unusedVars = ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }];

export default [
  {
    // Generated output, vendored code and local runtime data are never linted.
    ignores: [
      'node_modules/**',
      'web/dist/**',
      'dist/**',
      'release/**',
      'data/**',
      'ui-screenshots/**',
      'logo-animation/stills/**',
      'logo-animation/tools/node_modules/**',
    ],
  },
  js.configs.recommended,
  {
    // Node side: Express API, controller, desktop shell and build scripts.
    files: [
      'server/**/*.js',
      'controller/**/*.js',
      'electron/**/*.{js,cjs}',
      'manager-desktop/**/*.js',
      'scripts/**/*.{js,mjs,cjs}',
      'logo-animation/**/*.mjs',
      'web/vite.config.js',
      'eslint.config.js',
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': unusedVars,
      'no-console': 'off',
    },
  },
  {
    // Server Manager page: plain browser script, no React.
    files: ['manager-web/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: {
      'no-unused-vars': unusedVars,
      'no-console': 'off',
    },
  },
  {
    // Browser side: the React application.
    files: ['web/src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // The two hook rules the app was written against. The plugin's own
      // "recommended" set now also enables the React Compiler rules
      // (set-state-in-effect, purity, static-components, ...), which flag
      // working patterns used throughout this codebase.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-unused-vars': unusedVars,
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // `no-useless-assignment` misfires on the "let active = true" guard that is
    // read from a promise callback and reset in the effect cleanup, which is the
    // pattern this app uses everywhere. `preserve-caught-error` would force a
    // `cause` on every wrapped error; the API returns the message only.
    rules: {
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
    },
  },
];
