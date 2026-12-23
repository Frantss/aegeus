import { createSignal, onCleanup } from "solid-js";

const command = "npx aegeus@next serve .";

export function QuickStart() {
  const [copied, setCopied] = createSignal<"command" | "prompt" | null>(null);
  const [manual, setManual] = createSignal("");
  let field!: HTMLInputElement;
  let reset: number;
  onCleanup(() => clearTimeout(reset));

  async function copy(kind: "command" | "prompt") {
    const value =
      kind === "command"
        ? command
        : `Analyze this repo using ${new URL("/SKILL.md", location.href)}`;
    clearTimeout(reset);
    setCopied(null);
    setManual("");
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      reset = window.setTimeout(() => setCopied(null), 2400);
    } catch {
      setManual(value);
      requestAnimationFrame(() => field.focus());
    }
  }

  return (
    <div class="quick-start" role="group" aria-label="Run Aegeus">
      <div class="agent-action">
        <button type="button" onClick={() => copy("prompt")}>
          {copied() === "prompt" ? "Prompt copied" : "Copy agent prompt"}
        </button>
        <a href="/SKILL.md">View skill</a>
      </div>
      <button
        class="command"
        hidden={!!manual()}
        type="button"
        aria-label="Copy run command"
        onClick={() => copy("command")}
      >
        <span aria-hidden="true">$</span>
        <code>{command}</code>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d={
              copied() === "command"
                ? "M4 12l5 5L20 6"
                : "M8 8h12v13H8z M4 16V3h12"
            }
          />
        </svg>
      </button>
      <span role="status">
        {copied() === "command"
          ? "Command copied"
          : copied() === "prompt"
            ? "Prompt copied"
            : ""}
      </span>
      <label class="manual-copy" hidden={!manual()}>
        Copy manually
        <input
          readonly
          ref={(element) => {
            field = element;
          }}
          value={manual()}
          onBlur={() => setManual("")}
          onFocus={(event) => event.currentTarget.select()}
          onClick={(event) => event.currentTarget.select()}
        />
      </label>
    </div>
  );
}
