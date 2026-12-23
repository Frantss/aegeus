import { createFileRoute } from "@tanstack/solid-router";
import { Hydration, NoHydration } from "solid-js";
import { QuickStart } from "../QuickStart";
import { ChartSections } from "../ChartSections";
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

function RunPanel(props: { id: string }) {
  return (
    <div id={props.id}>
      <Hydration id={props.id}>
        <QuickStart id={props.id} />
      </Hydration>
    </div>
  );
}

function Landing() {
  return (
    <NoHydration>
      <div id="voyage">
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
                <RunPanel id="intro" />
              </div>
            </section>
            <div id="charts">
              <Hydration id="charts">
                <ChartSections />
              </Hydration>
            </div>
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
                <RunPanel id="outro" />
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
    </NoHydration>
  );
}
