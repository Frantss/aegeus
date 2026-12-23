/** @jsxImportSource @solidjs/web */
import { For, Show, createSignal, onSettled } from "solid-js";
import {
  readoutPlacement,
  readoutText,
  type ReadoutContent,
} from "./chart-readout";

export type { ReadoutContent, ReadoutRow } from "./chart-readout";

/**
 * The floating readout every chart uses. It is absolutely placed, so showing it
 * never moves the page, and it announces only readings chosen by keyboard.
 */
export function ChartReadout(props: {
  content: ReadoutContent | null;
  width: number;
  height: number;
  announce: boolean;
}) {
  const style = () => {
    const content = props.content;
    if (content === null) return {};
    const place = readoutPlacement(content, props.width, props.height);
    return {
      left: `${place.left}px`,
      width: `${place.width}px`,
      top: place.top === undefined ? undefined : `${place.top}px`,
      bottom: place.bottom === undefined ? undefined : `${place.bottom}px`,
    };
  };
  return (
    <>
      <Show when={props.content}>
        {(content) => (
          <div class="readout" style={style()} aria-hidden="true">
            <p class="readout-date">{content().title}</p>
            <For each={content().rows}>
              {(row) => (
                <p
                  class={
                    row.total === true
                      ? "readout-row readout-total"
                      : "readout-row"
                  }
                >
                  <Show when={row.color}>
                    {(color) => (
                      <span class="swatch" style={{ background: color() }} />
                    )}
                  </Show>
                  <span class="readout-label">{row.label}</span>
                  <span class="readout-value">{row.value}</span>
                </p>
              )}
            </For>
          </div>
        )}
      </Show>
      <p class="sr-only" aria-live="polite">
        {props.announce && props.content !== null
          ? readoutText(props.content)
          : ""}
      </p>
    </>
  );
}

/** The vertical hover line through a reading, in host pixels. */
export function ChartCursor(props: { x: number; top: number; bottom: number }) {
  return (
    <span
      class="marker marker-hover"
      style={{
        left: `${props.x}px`,
        top: `${props.top}px`,
        height: `${Math.max(0, props.bottom - props.top)}px`,
      }}
      aria-hidden="true"
    />
  );
}

/** A ring on the plotted point being read, in host pixels. */
export function ChartDot(props: { x: number; y: number; color?: string }) {
  return (
    <span
      class="cursor-dot"
      style={{
        left: `${props.x}px`,
        top: `${props.y}px`,
        "--dot-color": props.color,
      }}
      aria-hidden="true"
    />
  );
}

/** Only one chart shows a readout at a time, so a tap elsewhere never leaves a stale one. */
const [readoutOwner, setReadoutOwner] = createSignal<symbol | null>(null);

export interface ChartHover<T> {
  /** The reading on show, or null. */
  active: () => T | null;
  /** Whether the reading came from the keyboard, so it is announced. */
  fromKeyboard: () => boolean;
  show: (value: T | null, fromKeyboard?: boolean) => void;
  /** The positioned host: pointer positions are measured from it. */
  host: (element: HTMLElement) => void;
  handlers: {
    onPointerMove: (event: PointerEvent) => void;
    onPointerDown: (event: PointerEvent) => void;
    onPointerLeave: (event: PointerEvent) => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onFocusIn: (event: FocusEvent) => void;
    onFocusOut: (event: FocusEvent) => void;
  };
}

/**
 * Hover, tap and keyboard reading for one chart. `pick` maps a point in the
 * host to the nearest reading; `step` moves a reading for a key, returning
 * undefined for keys it ignores; `start` is the reading keyboard focus shows.
 */
export function useChartHover<T>(options: {
  pick: (x: number, y: number) => T | null;
  step?: (current: T | null, key: string) => T | null | undefined;
  start?: () => T | null;
}): ChartHover<T> {
  const id = Symbol("readout");
  const [value, setValue] = createSignal<{ value: T | null }>({ value: null });
  const [keyboard, setKeyboard] = createSignal(false);
  let element: HTMLElement | undefined;

  const active = () => (readoutOwner() === id ? value().value : null);

  function show(next: T | null, fromKeyboard = false) {
    setValue({ value: next });
    setKeyboard(fromKeyboard && next !== null);
    if (next !== null) setReadoutOwner(id);
    else if (readoutOwner() === id) setReadoutOwner(null);
  }

  function pickAt(event: PointerEvent): T | null {
    if (element === undefined) return null;
    const rect = element.getBoundingClientRect();
    return options.pick(event.clientX - rect.left, event.clientY - rect.top);
  }

  onSettled(() => {
    const outside = (event: PointerEvent) => {
      if (
        readoutOwner() === id &&
        element !== undefined &&
        !element.contains(event.target as Node)
      )
        show(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      if (readoutOwner() === id) setReadoutOwner(null);
    };
  });

  return {
    active,
    fromKeyboard: () => readoutOwner() === id && keyboard(),
    show,
    host: (next) => (element = next),
    handlers: {
      onPointerMove: (event) => show(pickAt(event)),
      onPointerDown: (event) => show(pickAt(event)),
      onPointerLeave: (event) => {
        if (event.pointerType !== "touch") show(null);
      },
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          if (active() !== null) {
            event.preventDefault();
            show(null);
          }
          return;
        }
        const next = options.step?.(active(), event.key);
        if (next === undefined) return;
        event.preventDefault();
        show(next, true);
      },
      onFocusIn: (event) => {
        const target = event.target as HTMLElement;
        if (options.start && target.matches(":focus-visible"))
          show(options.start(), true);
      },
      onFocusOut: (event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && element?.contains(next)) return;
        if (keyboard()) show(null);
      },
    },
  };
}
