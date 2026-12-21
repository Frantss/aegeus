declare module "@solidjs/babel-plugin" {
  const solidBabelPlugin: (
    api: unknown,
    options?: Record<string, unknown>,
  ) => unknown;
  export default solidBabelPlugin;
}
