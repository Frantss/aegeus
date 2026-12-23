import { createFileRoute } from "@tanstack/solid-router";
import { onSettled } from "solid-js";
import { mountVoyage } from "../voyage";
import { QuickStart } from "../QuickStart";
import { HistoryChart } from "../HistoryChart";
export const Route = createFileRoute("/")({ component: Landing });

function GitHubLink() {
  return (
    <a
      class="github"
      href="https://github.com/Frantss/aegeus"
      aria-label="View Aegeus on GitHub"
      title="View Aegeus on GitHub"
    >
      <svg
        viewBox="0 0 24 24"
        width="26"
        height="26"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
      </svg>
    </a>
  );
}

function Landing() {
  let root!: HTMLDivElement;
  onSettled(() => mountVoyage(root));
  return (
    <div
      ref={(element) => {
        root = element;
      }}
    >
      <header>
        <a href="#ship">Aegeus</a>
        <GitHubLink />
      </header>
      <main>
        <figure>
          <canvas
            width="1700"
            height="1460"
            role="img"
            aria-label="An exploded drawing of a ship. Sail panels, mast, crossbeam, railings, deck and hull separate in stages. Teal marks the replacements."
          ></canvas>
        </figure>
        <div id="text">
          <section id="ship" data-label="See code age">
            <div>
              <h1>
                How much <br />
                of your code <br />
                <em>survives?</em>
              </h1>
              <p>
                Run Aegeus in your Git repository to see which lines survive
                each rewrite and who wrote them.
              </p>
              <QuickStart id="intro" />
            </div>
          </section>
          <section id="origin" data-label="See contributions">
            <div>
              <h2>
                When was <br />
                it <em>written?</em>
              </h2>
              <p>
                Each band tracks one year’s code. By late 2023, 398 lines from
                2022 remained.
              </p>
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
              <p>
                Erik Bernhardsson last edited 64% of the surviving lines.
                Northbadge edited 22%.
              </p>
              <HistoryChart
                chart="authors"
                title="Share by author"
                alt="Share of lines by author from 2016 to 2023. Erik Bernhardsson’s share falls as other authors contribute."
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
                The Python package grew to 989 lines. Just 60 lines sit outside
                it.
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
                About 75% of lines survived a year. After just over two years,
                half were gone.
              </p>
              <HistoryChart
                chart="survival"
                title="Line survival"
                alt="The estimated share of lines remaining falls from 100% to 24% over 7.2 years."
              />
            </div>
          </section>
          <section id="rebuilt" data-label="Back to the start">
            <div>
              <small>Dashboard and reports</small>
              <h2>
                Try it on <br />
                <em>your repo.</em>
              </h2>
              <p>
                Run this command in your Git repository to open the local
                dashboard.
              </p>
              <QuickStart id="outro" />
            </div>
          </section>
        </div>
      </main>
      <footer>
        <div id="meter">
          <div id="track">
            <div id="fill"></div>
          </div>
          <output>01 / 06</output>
        </div>
        <a href="#origin" id="next" aria-label="See code age">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 9l7 7 7-7" />
          </svg>
        </a>
      </footer>
    </div>
  );
}
