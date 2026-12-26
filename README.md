# Aegeus

How much of the code written a year ago is still in your repository?

Aegeus reads Git history to show which lines survive, who wrote them and which files change together.

```sh
npm install -g aegeus@next
```

The npm launcher uses a native binary for macOS (Apple Silicon or Intel), Linux (x64 or arm64 with glibc) or Windows (x64). For a one-off report, run `npx aegeus@next report .` instead of installing globally.

## Explore a repository

Run these commands from a Git repository with some history:

```sh
aegeus report . --extended
aegeus inspect hotspots . --limit 10
```

Open `aegeus.html` in your browser. The cohorts chart shows how much code from each year remains today. The extended report also shows monthly churn and survival by category.

The second command lists the ten files that changed most often. Pick one of those paths and substitute it for `README.md` below to see which other files usually change with it:

```sh
aegeus inspect coupling README.md .
```

To explore the history as you work, start the live dashboard:

```sh
aegeus serve .
```

The dashboard updates when the repository changes. Press Ctrl+C to stop it. Aegeus caches results so later runs only read new commits.

## Reading the charts

| Insight         | Question it answers                                     |
| --------------- | ------------------------------------------------------- |
| Survival        | What share of lines are still present after n years?    |
| Cohorts         | How much of today's code was written in each year?      |
| Authors         | Whose lines are still in the code, over time?           |
| Email domains   | Which organizations wrote the surviving code?           |
| Directories     | Where does the code live, and how did that shift?       |
| File extensions | Which languages make up the code over time?             |
| Hotspots        | Which files change most often?                          |
| Coupling        | Which files change in the same commits as a given file? |

## Share a report

The HTML report is self-contained. To share a single chart, export it as a PNG:

```sh
aegeus report . --format png --chart survival -o survival.png
```

Run `aegeus report --help` for chart names, path filters and comparison options. Use `--ref` to analyze a branch or tag instead of `HEAD`.

## Credits

Aegeus began as a TypeScript rewrite of [Erik Bernhardsson's Git of Theseus](https://github.com/erikbern/git-of-theseus). Both projects use the [Apache 2.0 license](LICENSE).
