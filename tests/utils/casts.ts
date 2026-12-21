import type { PluginApi } from '@zaly/plugin'

const requireObject = (value: unknown, expected: string): object => {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`Expected ${expected} test double to be an object`)
  }
  return value
}

// PluginApi is a broad host interface; the fake implements only the members the plugins use.
export const asPluginApi = (double: unknown): PluginApi => requireObject(double, 'PluginApi') as PluginApi

// Registered tools erase their parameter types; callers name the shape they pass or read back.
export const asResult = <Result>(value: unknown): Result => value as Result
