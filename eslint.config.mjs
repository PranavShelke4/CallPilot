import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettier from 'eslint-config-prettier'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default defineConfig([
  globalIgnores(['out/**', 'dist/**', 'node_modules/**', 'coverage/**']),

  js.configs.recommended,
  ...tseslint.configs.recommended,

  // Main process, preload, shared code, and tooling configs run in Node.
  {
    files: [
      'src/main/**/*.ts',
      'src/preload/**/*.ts',
      'src/shared/**/*.ts',
      '*.config.{ts,mjs,mts}',
      'scripts/**/*.mjs',
      'e2e/**/*.ts'
    ],
    languageOptions: { globals: globals.node }
  },

  // Renderer: browser only. Node and Electron must never be imported here;
  // everything goes through the preload bridge (window.callpilot).
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['electron', 'electron/*', 'node:*', '@main/*', '**/main/**', '**/preload/**'],
              message: 'The renderer cannot use Node or Electron. Use window.callpilot instead.'
            }
          ]
        }
      ]
    }
  },

  // Shared code is imported by every process, so it must stay environment-free.
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['electron', 'electron/*', 'node:*', 'react', 'react-dom'],
              message: 'src/shared must stay free of runtime-specific imports.'
            }
          ]
        }
      ]
    }
  },

  prettier
])
