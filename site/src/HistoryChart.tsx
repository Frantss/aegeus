const legends = {
  cohorts: [
    ["#325179", "Older"],
    ["#93c5fd", "Newer"],
  ],
  authors: [
    ["#60a5fa", "Erik Bernhardsson"],
    ["#2dd4bf", "Northbadge"],
  ],
  dirs: [
    ["#60a5fa", "git_of_theseus/"],
    ["#2dd4bf", "Root"],
    ["#fb923c", "container/"],
  ],
  survival: [["#60a5fa", "Lines remaining"]],
};

export function HistoryChart(props: {
  chart: keyof typeof legends;
  title: string;
  alt: string;
}) {
  return (
    <div class="history">
      <div class="chart-heading">
        <strong>{props.title}</strong>
        <a href="https://github.com/erikbern/git-of-theseus/tree/961bda027ffa9fcd8bbe99d5b8809cc0eaa86464">
          Git of Theseus ↗
        </a>
      </div>
      <img
        src={`/charts/${props.chart}.svg`}
        width="380"
        height="220"
        alt={props.alt}
      />
      <div class="chart-key">
        {legends[props.chart].map(([color, label]) => (
          <span>
            <i style={{ background: color }} />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
