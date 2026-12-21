import { base, options } from '@antoine-bouteiller/devkit'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [base],
  options,
  overrides: [
    {
      // The single audited location for test-double casts onto host interfaces.
      files: ['tests/utils/casts.ts'],
      rules: {
        'typescript/no-unnecessary-type-parameters': 'off',
        'typescript/no-unsafe-type-assertion': 'off',
      },
    },
    {
      files: ['tests/**'],
      rules: {
        'unicorn/no-null': 'off',
      },
    },
  ],
  plugins: ['typescript', 'unicorn', 'import', 'node'],
  rules: {
    'filename-case': ['error', { cases: { snakeCase: true } }],
    // TypeBox builders (`Type.Object`) and `Check` are plain functions.
    'new-cap': ['error', { capIsNewExceptionPattern: String.raw`^(Type\.|Check$)` }],
    'sort-keys': ['error', 'asc', { allowLineSeparatedGroups: true, natural: true }],
  },
})
