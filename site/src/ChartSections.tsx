import { HistoryChart } from "./HistoryChart";

export function ChartSections() {
  return (
    <>
      <section id="origin" data-label="See contributions">
        <div>
          <h2>
            When was <br />
            it <em>written?</em>
          </h2>
          <p>Each band tracks a year’s code. Lighter bands show newer lines.</p>
          <HistoryChart
            chart="cohorts"
            title="Lines by year added"
            alt="Lines of code from 2016 to 2023, stacked from the oldest year in dark blue to the newest in light blue."
          />
        </div>
      </section>
      <section id="attribution" data-label="See directories">
        <div>
          <h2>
            Whose work <br />
            <em>remains?</em>
          </h2>
          <p>Erik Bernhardsson last edited 675 of the 1,049 lines.</p>
          <HistoryChart
            chart="authors"
            title="Lines by author"
            alt="Lines of code by author from 2016 to 2023. Erik Bernhardsson’s work accounts for 675 of the final 1,049 lines."
          />
        </div>
      </section>
      <section id="directories" data-label="See code survival">
        <div>
          <h2>
            Where did <br />
            it <em>grow?</em>
          </h2>
          <p>
            The Python package grew to 989 lines. Just 60 lines sit outside it.
          </p>
          <HistoryChart
            chart="dirs"
            title="Lines by directory"
            alt="The git_of_theseus directory accounts for 989 lines, the repository root for 42 and container for 18."
          />
        </div>
      </section>
      <section id="growth" data-label="Run Aegeus">
        <div>
          <h2>
            How long do <br />
            <em>lines last?</em>
          </h2>
          <p>
            About 75% of lines survived a year. After just over two years, half
            were gone.
          </p>
          <HistoryChart
            chart="survival"
            title="Line survival"
            alt="The estimated share of lines remaining falls from 100% to 24% over 7.2 years."
          />
        </div>
      </section>
    </>
  );
}
