/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { DashboardSignals } from "../insights/dashboard-types";
import { formatCount } from "./data";
import {
  rankedRelatedPairs,
  relatedDirections,
  relatedNodesMatching,
  relatedPairsMatching,
} from "./signal-queries";
import "./related-changes.css";

type RelatedKind = "files" | "modules";
type NodeId = string | null;
export function RelatedChanges(props: { signals: DashboardSignals }) {
  const [kind, setKind] = createSignal<RelatedKind>("files");
  const [search, setSearch] = createSignal("");
  const [includeGenerated, setIncludeGenerated] = createSignal(false);
  const [history, setHistory] = createSignal<NodeId[]>([]);
  const [limit, setLimit] = createSignal(8);
  const [browse, setBrowse] = createSignal(false);
  const [nodeLimit, setNodeLimit] = createSignal(20);
  const graph = () => props.signals.related[kind()];
  const selectedId = () => history().at(-1);
  const selected = createMemo(() =>
    history().length === 0
      ? undefined
      : graph().nodes.find((node) => node.id === selectedId()),
  );
  const pairs = createMemo(() =>
    rankedRelatedPairs(graph(), kind() === "files" && !includeGenerated()),
  );
  const visiblePairs = createMemo(() =>
    relatedPairsMatching(pairs(), selected(), search()),
  );
  const matchingNodes = createMemo(() =>
    relatedNodesMatching(
      graph(),
      kind() === "files" && !includeGenerated(),
      search(),
    ),
  );
  function select(id: NodeId) {
    setHistory((items) => [...items, id]);
    setSearch("");
    setBrowse(false);
    setLimit(8);
  }
  function reset() {
    setHistory([]);
    setSearch("");
    setBrowse(false);
    setLimit(8);
    setNodeLimit(20);
  }
  function chooseKind(next: RelatedKind) {
    setKind(next);
    reset();
  }

  return (
    <section
      class="signals-panel signals-related related-changes"
      aria-labelledby="related-title"
    >
      <h3 id="related-title">What changes together?</h3>
      <p class="related-intro">
        Repeated co-changes can help you find files to check together. They do
        not prove a dependency.
      </p>
      <div class="related-toolbar">
        <div class="related-switch" role="group" aria-label="Related item type">
          <button
            type="button"
            aria-pressed={kind() === "files" ? "true" : "false"}
            onClick={() => chooseKind("files")}
          >
            Files
          </button>
          <button
            type="button"
            aria-pressed={kind() === "modules" ? "true" : "false"}
            onClick={() => chooseKind("modules")}
          >
            Modules
          </button>
        </div>
        <label class="related-search">
          Search {kind()}
          <input
            type="search"
            value={search()}
            placeholder={`Search ${kind()} by name`}
            onInput={(event) => {
              setSearch(event.currentTarget.value);
              setLimit(8);
              setNodeLimit(20);
            }}
          />
        </label>
        <Show when={kind() === "files"}>
          <label class="related-check">
            <input
              type="checkbox"
              checked={includeGenerated()}
              onChange={(event) => {
                setIncludeGenerated(event.currentTarget.checked);
                setLimit(8);
              }}
            />{" "}
            Include generated paths
          </label>
        </Show>
      </div>
      <div class="related-navigation">
        <Show when={history().length > 0}>
          <button
            type="button"
            onClick={() => {
              setHistory((items) => items.slice(0, -1));
              setSearch("");
              setLimit(8);
            }}
          >
            Back
          </button>
          <button type="button" onClick={reset}>
            All pairs
          </button>
        </Show>
        <button
          type="button"
          onClick={() => {
            setBrowse(!browse());
            setNodeLimit(20);
          }}
          aria-expanded={browse() ? "true" : "false"}
        >
          {browse() ? "Hide browser" : `Browse ${kind()}`}
        </button>
      </div>
      <Show when={browse() || search().trim() !== ""}>
        <div class="related-browser" aria-label={`Browse ${kind()}`}>
          <p>
            {formatCount(matchingNodes().length)} matching {kind()}
          </p>
          <ul>
            <For
              each={matchingNodes().slice(0, nodeLimit())}
              fallback={<li>No matching {kind()}. Try a different search.</li>}
            >
              {(node) => (
                <li>
                  <button
                    type="button"
                    class="related-name"
                    onClick={() => select(node.id)}
                  >
                    {node.name}
                  </button>
                  <span>{formatCount(node.touches)} eligible touches</span>
                </li>
              )}
            </For>
          </ul>
          <Show when={matchingNodes().length > nodeLimit()}>
            <button
              type="button"
              onClick={() => setNodeLimit(nodeLimit() + 20)}
            >
              Show more {kind()}
            </button>
          </Show>
        </div>
      </Show>
      <div class="related-results" aria-live="polite">
        <h4>
          {selected()
            ? `Companions for ${selected()!.name}`
            : `Repeated ${kind()} pairs`}
        </h4>
        <p>
          {formatCount(visiblePairs().length)} pairs
          {search().trim() ? " matching your search" : ""}. Select either name
          to inspect its companions.
        </p>
        <For
          each={visiblePairs().slice(0, limit())}
          fallback={
            <p class="related-empty">
              {selected()
                ? "No companions meet the support threshold. Go back or choose another item."
                : "No pairs meet the support threshold for this view. Try another search or include generated paths."}
            </p>
          }
        >
          {(pair) => (
            <article class="related-pair">
              <div class="related-pair-names">
                <button
                  type="button"
                  class="related-name"
                  onClick={() => select(pair.first.id)}
                >
                  {pair.first.name}
                </button>
                <span aria-hidden="true">+</span>
                <button
                  type="button"
                  class="related-name"
                  onClick={() => select(pair.second.id)}
                >
                  {pair.second.name}
                </button>
              </div>
              <p class="related-joint">
                <strong>{formatCount(pair.joint)}</strong> commits together
              </p>
              <div class="related-directions">
                <For each={relatedDirections(pair)}>
                  {(direction) => (
                    <div>
                      <span>
                        When <strong>{direction.source.name}</strong> changes
                      </span>
                      <strong>{direction.percent}%</strong>
                      <span>
                        {formatCount(direction.joint)} of{" "}
                        {formatCount(direction.source.touches)} eligible commits
                        touching this also changed the other
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </article>
          )}
        </For>
        <Show when={visiblePairs().length > limit()}>
          <button type="button" onClick={() => setLimit(limit() + 8)}>
            Show more pairs ({formatCount(visiblePairs().length - limit())}{" "}
            remaining)
          </button>
        </Show>
      </div>
      <p class="related-method">
        Ranked by joint commits, then by the smaller directional share. At least{" "}
        {formatCount(props.signals.minimumJoint)} joint commits are required.
        First-parent history only; merges and commits changing more than{" "}
        {formatCount(props.signals.maxCommitFiles)} selected files are excluded.
        Single-item commits count in each denominator. Generated paths are
        identified by name and hidden by default in the file view.
      </p>
    </section>
  );
}
