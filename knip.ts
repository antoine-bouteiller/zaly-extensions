import { defineKnipConfig } from '@antoine-bouteiller/devkit'

export default defineKnipConfig({
  entry: ['plugins/*/index.ts!', 'tests/**/*.spec.ts'],
  project: ['plugins/**/*.ts!', 'tests/**/*.ts'],
})
