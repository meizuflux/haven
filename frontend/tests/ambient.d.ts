declare module 'node:assert/strict' {
  const assert: {
    equal(actual: unknown, expected: unknown, message?: string): void
    deepEqual(actual: unknown, expected: unknown, message?: string): void
    ok(value: unknown, message?: string): asserts value
    doesNotMatch(string: string, regexp: RegExp, message?: string): void
    match(string: string, regexp: RegExp, message?: string): void
    rejects(promise: Promise<unknown> | (() => Promise<unknown>), error?: RegExp | Error | ((error: unknown) => boolean), message?: string): Promise<void>
  }
  export default assert
}

declare module 'node:test' {
  type Test = (name: string, fn: () => void | Promise<void>) => void
  const test: Test
  export default test
}
