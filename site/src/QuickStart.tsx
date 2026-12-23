import { createSignal, onCleanup } from "solid-js";

const command = "npx aegeus@next serve .";
const tabs = ["Command", "Agent prompt", "Skill"];

export function QuickStart() {
  const [active, setActive] = createSignal(0);
  const [copied, setCopied] = createSignal(false);
  const text = () => {
    if (active() === 0) return command;
    const url = new URL("/SKILL.md", location.href).href;
    return active() === 1 ? `Analyze this repo using ${url}` : url;
  };
  const [manual, setManual] = createSignal("");
  let field!: HTMLInputElement;
  let reset: number;
  onCleanup(() => clearTimeout(reset));

  function select(index: number) {
    setActive(index);
    setCopied(false);
    setManual("");
  }

  function navigate(event: KeyboardEvent) {
    let index = active();
    switch (event.key) {
      case "ArrowRight":
        index = (index + 1) % tabs.length;
        break;
      case "ArrowLeft":
        index = (index + tabs.length - 1) % tabs.length;
        break;
      case "Home":
        index = 0;
        break;
      case "End":
        index = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    select(index);
    document.getElementById(`run-tab-${index}`)?.focus();
  }

  async function copy() {
    const value = text();
    clearTimeout(reset);
    setCopied(false);
    setManual("");
    try {
      await navigator.clipboard.writeText(value);
      if (value !== text()) return;
      setCopied(true);
      reset = window.setTimeout(() => setCopied(false), 2400);
    } catch {
      if (value !== text()) return;
      setManual(value);
      requestAnimationFrame(() => field.focus());
    }
  }

  return (
    <div class="quick-start" role="group" aria-label="Run Aegeus">
      <div
        class="run-tabs"
        role="tablist"
        aria-label="Run options"
        onKeyDown={navigate}
      >
        {tabs.map((label, index) => (
          <button
            type="button"
            role="tab"
            id={`run-tab-${index}`}
            aria-selected={active() === index ? "true" : "false"}
            tabindex={active() === index ? 0 : -1}
            aria-controls="run-panel"
            onClick={() => select(index)}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="run-panel"
        aria-labelledby={`run-tab-${active()}`}
      >
        <div class="command" hidden={!!manual()}>
          <span aria-hidden="true" hidden={active() !== 0}>
            $
          </span>
          <code hidden={active() === 2}>{text()}</code>
          <a href="/SKILL.md" hidden={active() !== 2}>
            {active() === 2 ? text() : ""}
          </a>
          <button
            type="button"
            aria-label={
              ["Copy run command", "Copy agent prompt", "Copy skill URL"][
                active()
              ]
            }
            onClick={copy}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d={copied() ? "M4 12l5 5L20 6" : "M8 8h12v13H8z M4 16V3h12"}
              />
            </svg>
          </button>
        </div>
        <span role="status">{copied() ? tabs[active()] + " copied" : ""}</span>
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
    </div>
  );
}
