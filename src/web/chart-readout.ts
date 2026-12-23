/** One line of a chart readout: a label, its exact value and an optional series color. */
export interface ReadoutRow {
  label: string;
  value: string;
  color?: string;
  /** A summary row, such as a total, set apart by a rule. */
  total?: boolean;
}

/**
 * What a readout shows and where it points: `x` and `y` are pixels inside the
 * chart's positioned host, at the plotted data being read.
 */
export interface ReadoutContent {
  title: string;
  rows: readonly ReadoutRow[];
  x: number;
  y: number;
  /** "above" keeps a short host, such as the time strip, uncovered. */
  placement?: "beside" | "above";
}

const READOUT_GAP = 12;
const MIN_WIDTH = 160;
const MAX_WIDTH = 320;

/** A width that fits the readout's longest line at its 12px type, without measuring the DOM. */
export function readoutWidth(
  content: Pick<ReadoutContent, "title" | "rows">,
): number {
  const title = content.title.length * 7.2;
  const rows = content.rows.map(
    (row) => (row.label.length + row.value.length) * 6.6 + 34,
  );
  const widest = Math.max(title, ...rows) + 26;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(widest)));
}

/** Where a readout box sits so it stays inside its host and clear of the point it reads. */
export function readoutPlacement(
  content: ReadoutContent,
  hostWidth: number,
  hostHeight: number,
): {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
} {
  const width = Math.max(120, Math.min(readoutWidth(content), hostWidth - 8));
  let left = content.x + READOUT_GAP;
  if (left + width > hostWidth) left = content.x - READOUT_GAP - width;
  left = Math.min(Math.max(0, left), Math.max(0, hostWidth - width));
  if (content.placement === "above")
    return { left, width, bottom: hostHeight - content.y + READOUT_GAP };
  return content.y < hostHeight * 0.55
    ? { left, width, top: Math.max(0, content.y - 14) }
    : { left, width, bottom: Math.max(0, hostHeight - content.y - 14) };
}

/** The readout as one sentence, for the polite live region. */
export function readoutText(content: ReadoutContent): string {
  return [
    content.title,
    ...content.rows.map((row) => `${row.label}: ${row.value}`),
  ].join(". ");
}
