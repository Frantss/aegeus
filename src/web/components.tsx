/** @jsxImportSource @solidjs/web */
import type { JSX } from "@solidjs/web";
import { For, Show, createSignal, onSettled } from "solid-js";
import { formatSigned } from "./data";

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

interface CardProps {
  id: string;
  title: string;
  subtitle?: string;
  actions?: JSX.Element;
  footer?: JSX.Element;
  children: JSX.Element;
}

export function Card(props: CardProps) {
  return (
    <section class="card" aria-labelledby={`${props.id}-title`}>
      <header class="card-head">
        <div class="card-titles">
          <h2 class="card-title" id={`${props.id}-title`}>
            {props.title}
          </h2>
          <Show when={props.subtitle}>
            {(subtitle) => <p class="card-sub">{subtitle()}</p>}
          </Show>
        </div>
        <Show when={props.actions}>
          <div class="card-actions">{props.actions}</div>
        </Show>
      </header>
      <div class="card-body">{props.children}</div>
      <Show when={props.footer}>
        <footer class="card-foot">{props.footer}</footer>
      </Show>
    </section>
  );
}

interface KpiCardProps {
  label: string;
  value: string;
  change?: number | null;
  note: string;
  children?: JSX.Element;
}

export function KpiCard(props: KpiCardProps) {
  return (
    <article class="kpi">
      <h2 class="kpi-label">{props.label}</h2>
      <p class="kpi-line">
        <span class="kpi-value">{props.value}</span>
        <Show when={props.change !== undefined && props.change !== null}>
          <Delta value={props.change ?? 0} />
        </Show>
      </p>
      <p class="kpi-note">{props.note}</p>
      <div class="kpi-visual" aria-hidden="true">
        {props.children}
      </div>
    </article>
  );
}

export function Delta(props: { value: number }) {
  const direction = () =>
    Math.abs(props.value) < 0.5 ? "flat" : props.value > 0 ? "up" : "down";
  return (
    <span class="delta" data-direction={direction()}>
      <svg class="delta-arrow" width="12" height="12" viewBox="0 0 12 12">
        <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4" />
      </svg>
      {formatSigned(props.value)}
    </span>
  );
}

const SPARK_WIDTH = 120;
const SPARK_HEIGHT = 32;

export function Sparkline(props: {
  values: readonly number[];
  area?: boolean;
}) {
  const path = () => {
    const values = props.values;
    if (values.length === 0) return "";
    const maximum = Math.max(...values);
    const minimum = Math.min(...values);
    const span = maximum - minimum || 1;
    return values
      .map((value, index) => {
        const x =
          values.length === 1
            ? SPARK_WIDTH / 2
            : (index * SPARK_WIDTH) / (values.length - 1);
        const y =
          SPARK_HEIGHT - 2 - ((value - minimum) / span) * (SPARK_HEIGHT - 4);
        return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  };
  return (
    <svg
      class="spark"
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      preserveAspectRatio="none"
    >
      <Show when={props.area !== false && path() !== ""}>
        <path
          class="spark-area"
          d={`${path()} L${SPARK_WIDTH} ${SPARK_HEIGHT} L0 ${SPARK_HEIGHT} Z`}
        />
      </Show>
      <path class="spark-line" d={path()} />
    </svg>
  );
}

export interface MenuItem {
  label: string;
  selected?: boolean;
  onSelect: () => void;
}

/** A button that discloses a short list of actions or choices. */
export function MenuButton(props: {
  id: string;
  label: string;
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
