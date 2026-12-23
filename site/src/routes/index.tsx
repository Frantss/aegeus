import { createFileRoute } from "@tanstack/solid-router";
import { onSettled } from "solid-js";
import { mountVoyage } from "../voyage";
import { QuickStart } from "../QuickStart";
export const Route = createFileRoute("/")({ component: Landing });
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
        <a href="https://github.com/Frantss/aegeus">GitHub ↗</a>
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
          <section id="ship" data-label="Scroll to explore Aegeus">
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
              <QuickStart />
            </div>
          </section>
          <section id="origin" data-label="See contributions">
            <div>
              <small>Code age</small>
              <h2>
                When was <br />
                it <em>written?</em>
              </h2>
              <p>
                Aegeus groups lines by the date of their last change. Follow
                each group over time to see how much of last year’s work is
                still in the repository.
              </p>
            </div>
          </section>
          <section id="attribution" data-label="Find related files">
            <div>
              <small>Contributions</small>
              <h2>
                Whose work <br />
                <em>remains?</em>
              </h2>
              <p>
                Group lines by the author Git credits for their last edit. See
                how each person’s contribution changes as the team rewrites
                code.
              </p>
            </div>
          </section>
          <section id="coupling" data-label="See a real example">
            <div>
              <small>File changes</small>
              <h2>
                Which files <br />
                <em>change together?</em>
              </h2>
              <p>
                Find the files you edit most often. Pick one and Aegeus shows
                which other files tend to appear in the same commits.
              </p>
            </div>
          </section>
          <section id="growth" data-label="Explore your repository">
            <div>
              <small>Code survival · src/analysis</small>
              <h2>
                What survived <br />
                <em>the rewrite?</em>
              </h2>
              <p>
                When we rewrote Aegeus’s analysis engine, 550 of its original
                628 lines survived. The other 1,234 lines in the new version
                were added or edited.
              </p>
              <div class="comparison" aria-label="Line counts in src/analysis">
                <div>
                  <code>e8aa816</code>628 lines
                </div>
                <i></i>
                <div>
                  <code>316f8c6</code>1,784 lines
                </div>
                <i></i>
              </div>
            </div>
          </section>
          <section id="rebuilt" data-label="Back to the start">
            <div>
              <small>Dashboard and reports</small>
              <h2>
                Explore <br />
                <em>your history.</em>
              </h2>
              <p>
                Run Aegeus on a local Git repository. Browse the dashboard, save
                an HTML report, or export a chart as a PNG.
              </p>
              <a href="https://github.com/Frantss/aegeus">
                View Aegeus on GitHub ↗
              </a>
            </div>
          </section>
        </div>
      </main>
      <footer>
        <a href="#origin" id="next">
          <svg viewBox="0 0 20 36" aria-hidden="true">
            <path d="M10 1V34M2 25L10 34L18 25" />
          </svg>
          <span>Scroll to explore Aegeus</span>
        </a>
        <div id="meter">
          <div id="track">
            <div id="fill"></div>
          </div>
          <output>01 / 06</output>
        </div>
      </footer>
    </div>
  );
}
