import type { Commit } from "../git";
import type {
  CategoryKind,
  CategoryOrigins,
  OriginHistory,
} from "./dashboard-contracts";
import { languageForExtension } from "./language-families";

const EMAIL =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi;
const normalize = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

interface Origin {
  count: number;
  recorded: number;
  history: [number, number][];
}

export class CategoryOriginCollector {
  private readonly authors = new Map<string, string>();
  private readonly categories = new Map<
    CategoryKind,
    Map<string, Map<string, Origin>>
  >();
  private readonly dirty = new Set<Origin>();
  private lastTime: number | undefined;

  constructor(commits: Map<string, Commit>) {
    const identities = new Map<
      string,
      { names: Map<string, number>; oids: string[] }
    >();
    for (const [oid, commit] of commits) {
      const name = commit.author.name.trim();
      const email = commit.author.email.trim().toLowerCase();
      const identity = email ? `email\0${email}` : `name\0${normalize(name)}`;
      let group = identities.get(identity);
      if (group === undefined)
        identities.set(identity, (group = { names: new Map(), oids: [] }));
      group.names.set(name, (group.names.get(name) ?? 0) + 1);
      group.oids.push(oid);
    }
    const groups = [...identities]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, group]) => {
        const name = [...group.names].sort(
          ([a, ac], [b, bc]) => bc - ac || (a < b ? -1 : a > b ? 1 : 0),
        )[0]![0];
        return {
          ...group,
          label: name.replace(EMAIL, "[redacted]").trim() || "Unknown",
        };
      });
    const counts = new Map<string, number>();
    for (const group of groups) {
      const key = normalize(group.label);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const used = new Set([...counts.keys(), "unknown"]);
    for (const group of groups) {
      let label = group.label;
      const key = normalize(label);
      if (counts.get(key)! > 1 || key === "unknown") {
        let index = 1;
        while (used.has(normalize(`${label} (${index})`))) index++;
        label = `${label} (${index})`;
        used.add(normalize(label));
      }
      for (const oid of group.oids) this.authors.set(oid, label);
    }
  }

  adjust(
    extension: string,
    directory: string,
    counts: Map<string, number>,
    sign: number,
  ): void {
    for (const [oid, count] of counts) {
      const labels: [CategoryKind, string][] = [
        ["extension", extension],
        ["directory", directory],
        ["language", languageForExtension(extension)],
        ["author", this.authors.get(oid) ?? "Unknown"],
      ];
      for (const [kind, label] of labels) {
        let categories = this.categories.get(kind);
        if (categories === undefined)
          this.categories.set(kind, (categories = new Map()));
        let origins = categories.get(label);
        if (origins === undefined) categories.set(label, (origins = new Map()));
        let origin = origins.get(oid);
        if (origin === undefined)
          origins.set(oid, (origin = { count: 0, recorded: 0, history: [] }));
        origin.count += count * sign;
        this.dirty.add(origin);
      }
    }
  }

  snapshot(time: number): void {
    this.lastTime = time;
    for (const origin of this.dirty) {
      if (origin.count !== origin.recorded) {
        origin.history.push([time, origin.count]);
        origin.recorded = origin.count;
      }
    }
    this.dirty.clear();
  }

  finish(): readonly CategoryOrigins[] {
    return (["extension", "directory", "language", "author"] as const).map(
      (kind) => ({
        kind,
        categories: [...(this.categories.get(kind) ?? new Map())]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([label, origins]) => {
            const entries: [string, [number, number][]][] = [];
            for (const [oid, origin] of [...origins].sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            )) {
              if (origin.history.length === 0) continue;
              const last = origin.history[origin.history.length - 1]!;
              if (this.lastTime !== undefined && last[0] !== this.lastTime)
                origin.history.push([this.lastTime, origin.count]);
              entries.push([oid, origin.history]);
            }
            return {
              label,
              histories: Object.fromEntries(entries) as OriginHistory,
            };
          })
          .filter(({ histories }) => Object.keys(histories).length > 0),
      }),
    );
  }
}
