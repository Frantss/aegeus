import { createSignal } from "solid-js";
import { snapshots } from "./snapshots";

const cohortColors: Record<string, string> = {
  2016: "#1e3a5f",
  2017: "#325179",
  2018: "#456894",
  2020: "#5980ae",
  2021: "#6c97c8",
  2022: "#80aee3",
  2023: "#93c5fd",
};
const times = snapshots.map(([date]) => Date.parse(date + "Z"));
const last = times.length - 1;
const fraction = (index: number) =>
  (times[index] - times[0]) / (times[last] - times[0]);
const dates = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const counts = new Intl.NumberFormat("en-US");
const strip = snapshots
  .map((row, index) => `${fraction(index) * 100},${20 - row[1] / 60}`)
  .join(" ");

export function HistoryChart(props: {
  chart: "cohorts" | "authors" | "dirs" | "survival";
  title: string;
  alt: string;
}) {
  const survival = props.chart === "survival";
  const [index, setIndex] = createSignal(last);
  const date = () => dates.format(times[index()]);
  const total = () => counts.format(snapshots[index()][1]);
  const keyColor = () => {
    if (props.chart === "authors") return "#a78bfa";
    if (props.chart === "dirs") return "#60a5fa";
    const year = snapshots[index()][0].slice(0, 4);
    return cohortColors[year];
  };
  const detail = () => {
    const [stamp, , recent, author, folder] = snapshots[index()];
    switch (props.chart) {
      case "authors":
        return `Erik Bernhardsson · ${author}`;
      case "dirs":
        return `git_of_theseus/ · ${folder}`;
      default:
        return `From ${stamp.slice(0, 4)} · ${recent}`;
    }
  };
  function inspect(event: PointerEvent & { currentTarget: Element }) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const next = times.findIndex(
      (_, i) => i === last || x < (fraction(i) + fraction(i + 1)) / 2,
    );
    setIndex(next);
  }
  return (
    <div class="history">
      <div class="chart-heading">
        <span>{props.title}</span>
        <a href="https://github.com/erikbern/git-of-theseus/tree/961bda027ffa9fcd8bbe99d5b8809cc0eaa86464">
          Git of Theseus ↗
        </a>
      </div>
      <div class="plot">
        {(survival
          ? ["100%", "75%", "50%", "25%", "0%"]
          : ["1.5k", "1k", "500", "0"]
        ).map((tick, i, all) => (
          <div class="tick" style={{ top: `${(100 * i) / (all.length - 1)}%` }}>
            <span>{tick}</span>
          </div>
        ))}
        <img src={`/charts/${props.chart}.svg`} alt={props.alt} />
        {survival ? (
          <span class="half-life">Half gone at 2.1 years</span>
        ) : (
          <>
            <div
              class="cursor"
              style={{ left: `${fraction(index()) * 100}%` }}
            />
            <input
              type="range"
              aria-label={`${props.title} snapshot`}
              aria-valuetext={`${date()}, ${total()} lines, ${detail()}`}
              min="0"
              max={last}
              value={index()}
              onInput={(event) => setIndex(event.currentTarget.valueAsNumber)}
              onPointerMove={inspect}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                inspect(event);
              }}
            />
          </>
        )}
      </div>
      <div class="timeline">
        {survival ? (
          ["0y", "2y", "4y", "6y", "8y"].map((label) => <span>{label}</span>)
        ) : (
          <>
            <span>2016</span>
            <svg
              onPointerMove={inspect}
              onPointerDown={inspect}
              viewBox="0 0 100 20"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polyline points={strip} />
              <line
                x1={fraction(index()) * 100}
                x2={fraction(index()) * 100}
                y1="0"
                y2="20"
              />
            </svg>
            <span>2023</span>
          </>
        )}
      </div>
      <div class="readout">
        {survival ? (
          <>
            <span>
              After 1 year <b>75%</b>
            </span>
            <span>
              After 3 years <b>40%</b>
            </span>
          </>
        ) : (
          <>
            <span>
              {date()} · <b>{total()} lines</b>
            </span>
            <span class="series-key" style={{ "--series": keyColor() }}>
              {detail()}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
