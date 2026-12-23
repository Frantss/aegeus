import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("signal failures preserve reports and emit only a sanitized warning", async () => {
  const path = await mkdtemp(join(tmpdir(), "aegeus-signal-failure-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: path, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
    };
    git("init", "-b", "main");
    git("config", "user.name", "Test User");
    git("config", "user.email", "test@example.org");
    await writeFile(join(path, "a.py"), "a\n");
    git("add", "a.py");
    git("commit", "-m", "initial", "--no-gpg-sign");

    const script = `
      import { mock } from "bun:test";
      mock.module(${JSON.stringify(join(root, "src/insights/dashboard.ts"))}, () => ({ collectDashboardSignals: async () => { throw new Error("PRIVATE_SECRET /private/path"); } }));
      const { main } = await import(${JSON.stringify(join(root, "src/cli/main.ts"))});
      const output = ${JSON.stringify(join(path, "report.html"))};
      let warning = "";
      const write = process.stderr.write;
      process.stderr.write = (chunk) => { warning += String(chunk); return true; };
      const code = await main(["report", ${JSON.stringify(path)}, "--no-cache", "--output", output]);
      const firstWarning = warning;
      warning = "";
      const quietCode = await main(["report", ${JSON.stringify(path)}, "--no-cache", "--quiet", "--output", output]);
      process.stderr.write = write;
      const html = await Bun.file(output).text();
      const payload = JSON.parse(html.match(/<script type="application\\/json" id="aegeus-data">([\\s\\S]*?)<\\/script>/)[1]);
      const { serve } = await import(${JSON.stringify(join(root, "src/server/index.ts"))});
      const server = await serve({ path: ${JSON.stringify(path)}, ref: "HEAD", interval: 0, include: [], exclude: [], allFiles: false, workers: 1, ignoreWhitespace: false, port: 0, watch: false, open: false, quiet: true, noCache: true });
      let combined;
      try {
        const response = await fetch(new URL("/events", server.url));
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        while (!text.includes("event: ready")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("events closed");
          text += decoder.decode(chunk.value);
        }
        await reader.cancel();
        combined = await (await fetch(new URL("/dashboard.json", server.url))).json();
      } finally { await server.stop(); }
      console.log(JSON.stringify({ code, quietCode, firstWarning, quietWarning: warning, payload, combined }));
    `;
    const result = spawnSync(process.execPath, ["-e", script], {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    });
    expect(result.status).toBe(0);
    const line = result.stdout.trim().split("\n").at(-1)!;
    const parsed = JSON.parse(line) as {
      code: number;
      quietCode: number;
      firstWarning: string;
      quietWarning: string;
      payload: Record<string, unknown>;
      combined: Record<string, unknown>;
    };
    expect(parsed.code).toBe(0);
    expect(parsed.quietCode).toBe(0);
    expect(parsed.firstWarning).toContain(
      "Repository signals could not be collected",
    );
    expect(parsed.firstWarning).not.toContain("PRIVATE_SECRET");
    expect(parsed.firstWarning).not.toContain("/private/path");
    expect(parsed.quietWarning).toBe("");
    for (const payload of [parsed.payload, parsed.combined]) {
      expect(payload["data"]).toBeTruthy();
      expect(payload["signals"]).toBeUndefined();
      expect(payload["signalsUnavailable"]).toBe(true);
      expect(JSON.stringify(payload)).not.toContain("PRIVATE_SECRET");
    }
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
