# Aegeus

How much of the code written a year ago is still in your repository?

Aegeus reads a Git repository's history and shows how its code ages, who wrote what survives, and which files change together.

## Install

```sh
npm i -g aegeus@next      # or: npx aegeus@next
```

Prebuilt for macOS (Apple Silicon, Intel), Linux (x64, arm64, glibc) and Windows (x64). No Bun or Node runtime is needed besides the one npm uses to start it.

## Use

```sh
aegeus serve [repo]                      # live dashboard, re-analyzes on change
aegeus report [repo]                     # self-contained aegeus.html
aegeus report [repo] --format png        # charts as PNG files
aegeus inspect hotspots [repo]           # most-changed files
aegeus inspect coupling <file> [repo]    # files that change with <file>
```

Results are cached, so later runs only read new commits.

## Insights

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

## Performance

Apple M2 Pro, macOS build, default 2 workers:

| Repository                 | First run | Cached run | HTML report |
| -------------------------- | --------- | ---------- | ----------- |
| 2,600 commits, 2,300 files | 1.1 s     | 0.19 s     | –           |
| 7,200 commits, 4,200 files | 2.7 s     | 0.45 s     | 0.54 s      |

Startup takes 9 ms for the binary, or 41 ms through the npm launcher.

## Credits

Aegeus started as a TypeScript rewrite of [Erik Bernhardsson's Git of Theseus](https://github.com/erikbern/git-of-theseus), and like it is licensed under [Apache 2.0](LICENSE).
