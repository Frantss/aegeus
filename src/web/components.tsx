/** @jsxImportSource @solidjs/web */
import { For, createSignal, onSettled } from "solid-js";

/** The element's width, kept current with a ResizeObserver. */
export function useElementWidth(
  fallback: number,
): [width: () => number, ref: (element: HTMLElement) => void] {
  const [width, setWidth] = createSignal(fallback);
  let element: HTMLElement | undefined;
  onSettled(() => {
    if (element === undefined) return;
    const target = element;
    const measure = () => {
      const measured = Math.round(target.clientWidth);
      if (measured > 0) setWidth(measured);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  });
  return [width, (next) => (element = next)];
}

export interface MenuItem {
  label: string;
  selected?: boolean;
  onSelect: () => void;
}

const MENU_ICONS = {
  calendar: "M3.5 4.5h9v8h-9zM3.5 7h9M6 3v3M10 3v3",
  download: "M8 3v7M5 7.5 8 10.5l3-3M3.5 12.5h9",
  system: "M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3",
  light:
    "M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 2v1.2M8 12.8V14M2 8h1.2M12.8 8H14M3.8 3.8l.85.85M11.35 11.35l.85.85M3.8 12.2l.85-.85M11.35 4.65l.85-.85",
  dark: "M12.5 9.5A5 5 0 0 1 6.5 3.5a5 5 0 1 0 6 6z",
} as const;

/** A button that discloses a short list of actions or choices. */

export function MenuButton(props: {
  id: string;
  label: string;
  icon?: keyof typeof MENU_ICONS;
  items: readonly MenuItem[];
}) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  let button: HTMLButtonElement | undefined;

  onSettled(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (open() && root !== undefined && !root.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  });

  function choose(item: MenuItem) {
    setOpen(false);
    button?.focus();
    item.onSelect();
  }

  return (
    <div
      class="menu"
      ref={(element) => (root = element)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open()) {
          event.preventDefault();
          setOpen(false);
          button?.focus();
        }
      }}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && root?.contains(next)) return;
        if (next !== null) setOpen(false);
      }}
    >
      <button
        type="button"
        class="button button-quiet"
        ref={(element) => (button = element)}
        aria-expanded={open() ? "true" : "false"}
        aria-controls={`${props.id}-list`}
        onClick={() => setOpen(!open())}
      >
        {props.icon !== undefined && (
          <svg
            class="menu-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <path d={MENU_ICONS[props.icon]} />
          </svg>
        )}
        {props.label}
        <svg
          class="menu-caret"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          aria-hidden="true"
        >
          <path d="M3 4.5 6 7.5 9 4.5" />
        </svg>
      </button>
      <ul class="menu-list" id={`${props.id}-list`} hidden={!open()}>
        <For each={props.items}>
          {(item) => (
            <li>
              <button
                type="button"
                class="menu-item"
                aria-pressed={
                  item.selected === undefined
                    ? undefined
                    : item.selected
                      ? "true"
                      : "false"
                }
                onClick={() => choose(item)}
              >
                {item.label}
              </button>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
