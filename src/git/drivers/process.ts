export class GitError extends Error {
  constructor(
    public readonly exitCode: number,
    public readonly stderr: string,
  ) {
    super(
      `git failed with exit code ${exitCode}` +
        (stderr.trim() ? `:\n${stderr.trim()}` : ""),
    );
    this.name = "GitError";
  }
}

export async function* gitRecords(
  cwd: string,
  args: string[],
  separator: string,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  signal?.throwIfAborted();

  const child = Bun.spawn(
    ["git", "--no-pager", "--literal-pathspecs", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );

  const stdout = child.stdout.getReader();
  const stderrReader = child.stderr.getReader();
  const abort = () => {
    child.kill("SIGKILL");
    stdout.cancel().catch(() => {});
    stderrReader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });

  const stderr = drain(stderrReader);
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      signal?.throwIfAborted();
      let chunk: Awaited<ReturnType<typeof stdout.read>>;
      try {
        chunk = await stdout.read();
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const fields = buffer.split(separator);
      buffer = fields.pop()!;
      for (const field of fields) {
        signal?.throwIfAborted();
        yield field;
      }
    }
    buffer += decoder.decode();
    signal?.throwIfAborted();
    if (buffer.length > 0) yield buffer;

    const exitCode = (await child.exited) ?? 1;
    signal?.throwIfAborted();
    if (exitCode !== 0) throw new GitError(exitCode, await stderr);
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!child.killed) child.kill("SIGKILL");
    try {
      await stdout.cancel();
    } catch {
      // The reader is already closed or errored; nothing left to release.
    }
    await child.exited;
    try {
      await stderrReader.cancel();
    } catch {
      // The reader is already closed or errored; nothing left to release.
    }
    await stderr;
  }
}

async function drain(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return text;
  }
}
