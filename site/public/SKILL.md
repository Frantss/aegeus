---
name: aegeus
description: Analyze a local Git repository with Aegeus to explain how old its surviving code is and which files change most often.
---

# Analyze code survival

Use the repository the user named, or the current Git working tree. Check
`git rev-parse --show-toplevel` and `git rev-parse --verify HEAD`. If either
fails, ask for a repository with at least one commit. Flag shallow history
(`git rev-parse --is-shallow-repository`) because it limits age estimates.

Run from the repository root. Use Git and npx. The first run downloads the
Aegeus preview from npm. Respect the user's package execution permissions.
Keep results local. Create a fresh temporary directory outside the repository
and substitute its absolute path for OUTPUT below.

```sh
npx aegeus@next analyze . --no-cache -o "OUTPUT"
npx aegeus@next inspect hotspots . --limit 5 --json
```

Read `cohorts.json` in the output directory. Each entry in `labels` names
the corresponding series in `y`. Use the last value of each series at the
latest timestamp in `ts`. Sum those counts and divide each count by the
total to get each year's share of surviving lines. If there are no samples
or the total is zero, say so and skip percentages.

Report the revision, sample date, total lines, and largest year groups with
counts and shares. Name the most frequently changed files and their change
counts. A year's share of current lines does not tell you what fraction of
that year's original work survived. Avoid inferring quality from change counts.
For an interactive view, offer `npx aegeus@next serve .`.
