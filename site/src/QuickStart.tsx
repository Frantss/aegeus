import { createSignal, onCleanup } from "solid-js";

const command = "npx aegeus@next serve .";
const tabs = ["Command", "Agent prompt"];
const prompt = "Analyze this repo using";
const skill = "/SKILL.md";

export function QuickStart(props: { id: string }) {
  const tabId = (index: number) => `${props.id}-tab-${index}`;
  const panelId = `${props.id}-panel`;
  const [active, setActive] = createSignal(0);
  const [copied, setCopied] = createSignal(false);
  const text = () => {
    if (active() === 0) return command;
    return `${prompt} [Aegeus](${new URL(skill, location.href)})`;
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
    document.getElementById(tabId(index))?.focus();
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
            id={tabId(index)}
            aria-selected={active() === index ? "true" : "false"}
            tabindex={active() === index ? 0 : -1}
            aria-controls={panelId}
            onClick={() => select(index)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(active())}>
        <div class="command" hidden={!!manual()}>
          <span aria-hidden="true" hidden={active() !== 0}>
            $
          </span>
          <code hidden={active() !== 0}>{command}</code>
          <span class="prompt" hidden={active() !== 1}>
            {prompt} <a href={skill}>Aegeus</a>
          </span>
          <button
            type="button"
            aria-label={
              active() === 0 ? "Copy run command" : "Copy agent prompt"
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
