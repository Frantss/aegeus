const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character]!);
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatValue(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e9) return `${trim(value / 1e9)}B`;
  if (magnitude >= 1e6) return `${trim(value / 1e6)}M`;
  if (magnitude >= 1e3) return `${trim(value / 1e3)}k`;
  if (magnitude >= 10 || Number.isInteger(value))
    return String(Math.round(value));
  return trim(value);
}

export function formatPercent(value: number): string {
  return `${trim(value)}%`;
}

export function niceTicks(maximum: number, target: number): number[] {
  if (!Number.isFinite(maximum) || maximum <= 0) return [0, 1];
  const rough = maximum / Math.max(1, target);
  const power = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / power;
  const step =
    (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) *
    power;
  const ticks: number[] = [];
  for (let value = 0; value < maximum + step * 0.999; value += step) {
    ticks.push(value);
  }
  if (ticks.length < 2) ticks.push(step);
  return ticks;
}

export function parseTimestamp(timestamp: string): number {
  const normalized = /[zZ]$|[+-]\d\d:?\d\d$/.test(timestamp)
    ? timestamp
    : `${timestamp}Z`;
  const milliseconds = Date.parse(normalized);
  return Number.isFinite(milliseconds) ? milliseconds : Number.NaN;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatDateTick(milliseconds: number, span: number): string {
  if (!Number.isFinite(milliseconds)) return "";
  const date = new Date(milliseconds);
  const month = MONTHS[date.getUTCMonth()]!;
  if (span >= 2 * 365.25 * 24 * 60 * 60 * 1000) {
    return String(date.getUTCFullYear());
  }
  if (span >= 60 * 24 * 60 * 60 * 1000) {
    return `${month} ${date.getUTCFullYear()}`;
  }
  return `${month} ${date.getUTCDate()}`;
}

export function formatMonthYear(milliseconds: number): string {
  if (!Number.isFinite(milliseconds)) return "";
  const date = new Date(milliseconds);
  return `${MONTHS[date.getUTCMonth()]!} ${date.getUTCFullYear()}`;
}

export function formatYearTick(value: number): string {
  return Number.isInteger(value) ? String(value) : trim(value);
}

export function truncateLabel(
  label: string,
  maxWidth: number,
  fontSize: number,
): string {
  if (measureLabel(label, fontSize) <= maxWidth) return label;
  const characters = Array.from(label);
  const ellipsis = "\u2026";
  let width = measureLabel(ellipsis, fontSize);
  let end = 0;
  while (end < characters.length) {
    const next = measureLabel(characters[end]!, fontSize);
    if (width + next > maxWidth) break;
    width += next;
    end++;
  }
  return characters.slice(0, end).join("") + ellipsis;
}

export function measureLabel(label: string, fontSize: number): number {
  let width = 0;
  for (const character of label) {
    const code = character.codePointAt(0)!;
    if (code === 32) width += fontSize * 0.3;
    else if (code >= 0x2e80) width += fontSize;
    else if (code >= 0x41 && code <= 0x5a) width += fontSize * 0.62;
    else if (code >= 0x61 && code <= 0x7a) width += fontSize * 0.53;
    else width += fontSize * 0.48;
  }
  return width;
}

export function pathFromPoints(
  points: readonly { x: number; y: number }[],
): string {
  if (points.length === 0) return "";
  const commands: string[] = [];
  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;
    commands.push(
      `${index === 0 ? "M" : "L"}${round2(point.x)} ${round2(point.y)}`,
    );
  }
  return commands.join(" ");
}

function trim(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
