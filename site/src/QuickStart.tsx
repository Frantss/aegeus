import { createSignal, onCleanup } from "solid-js";

const command = "npx aegeus@next serve .";

export function QuickStart() {
  const [agent, setAgent] = createSignal(false);
  const [feedback, setFeedback] = createSignal("");
  const text = () =>
    agent()
      ? `Analyze this repo using ${new URL("/SKILL.md", location.href)}`
      : command;
  let reset: number;
  let snippet!: HTMLElement;
  onCleanup(() => clearTimeout(reset));

  function choose(prompt: boolean) {
    setAgent(prompt);
    setFeedback("");
  }

  async function copy() {
    const value = text();
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(value);
      if (value !== text()) return;
      setFeedback("Copied");
    } catch {
      if (value !== text()) return;
      window.getSelection()?.selectAllChildren(snippet);
      setFeedback("Copy manually");
    }
    reset = window.setTimeout(() => setFeedback(""), 3000);
  }

  return (
    <div class="quick-start" role="group" aria-label="Run Aegeus">
      <div class="actions">
        <button
          type="button"
          aria-pressed={agent() ? "false" : "true"}
          onClick={() => choose(false)}
        >
          Terminal
        </button>
        <button
          type="button"
          aria-pressed={agent() ? "true" : "false"}
          onClick={() => choose(true)}
        >
          Agent prompt
        </button>
        <button type="button" class="copy" onClick={copy} aria-live="polite">
          {feedback() || "Copy"}
        </button>
      </div>
      <code
        ref={(element) => {
          snippet = element;
        }}
      >
        {text()}
      </code>
    </div>
  );
}
