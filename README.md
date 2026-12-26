# Aegeus

How much of the code written a year ago is still in your repository?

Aegeus reads Git history to show which lines survive, who wrote them and which files change together.

```sh
npm install -g aegeus@next
```

Run this in a Git repository, then open `aegeus.html` in your browser:

```sh
aegeus report .
```

For a one-off report, run `npx aegeus@next report .` without installing globally. Aegeus caches results so later runs only read new commits.

## Other commands

| Command                               | What it does                                                    |
| ------------------------------------- | --------------------------------------------------------------- |
| `aegeus serve .`                      | Open a live dashboard that updates when the repository changes. |
| `aegeus inspect hotspots .`           | List the files that change most often.                          |
| `aegeus inspect coupling README.md .` | Find files that change alongside `README.md`.                   |
| `aegeus report . --format png`        | Export charts as PNG images.                                    |

The npm launcher uses a native binary for macOS (Apple Silicon or Intel), Linux (x64 or arm64 with glibc) or Windows (x64).

## Credits

Aegeus began as a TypeScript rewrite of [Erik Bernhardsson's Git of Theseus](https://github.com/erikbern/git-of-theseus). Both projects use the [Apache 2.0 license](LICENSE).
