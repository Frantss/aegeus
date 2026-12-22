const SOURCE_EXTENSIONS = new Set(
  `
  ada adb ads asm awk bash bat c cc cfg cjs cl clj cljc cljs cljx cmake cob cpp
  cpy cr cs csx css cxx d dart di eex el elm erl ex exs f f03 f77 f90 f95 factor
  fish for forth fs fsi fsx fth gleam go gql gradle graphql groovy h hcl heex hh
  hpp hrl hs hxx i ini ino io j jl js jsx ksh kt kts less lhs lisp lsp lua m mak
  mjs mk ml mli mll mly mm move mts nb nim nims nix odin pas pde php phtml pl pm
  pod pp proto ps1 psm1 purs py pyi pyw pyx pxd r rake rb re rei res resi rkt rs
  s sass sc scala scm scss sed sh sls sol sps sql ss svelte sv svh swift t tcl tf
  tfvars thrift tk toml ts tsx v vhd vhdl vim vy wat wast wl wls zig zsh
  `.split(/\s+/),
);

const SOURCE_FILENAMES = new Set([
  "BUILD",
  "BUILD.bazel",
  "Berksfile",
  "Brewfile",
  "CMakeLists.txt",
  "Capfile",
  "Containerfile",
  "Dockerfile",
  "Fastfile",
  "GNUmakefile",
  "Gemfile",
  "Guardfile",
  "Justfile",
  "Kconfig",
  "Makefile",
  "Podfile",
  "Procfile",
  "Puppetfile",
  "Rakefile",
  "SConscript",
  "SConstruct",
  "Snakefile",
  "Thorfile",
  "Vagrantfile",
  "WORKSPACE",
  "WORKSPACE.bazel",
  "go.mod",
  "go.work",
  "justfile",
  "makefile",
  "meson.build",
  "meson_options.txt",
  "nginx.conf",
]);

const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/;

function escapeLiteral(character: string) {
  return REGEXP_SPECIAL.test(character) ? `\\${character}` : character;
}

export function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!;
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        index++;
        if (pattern[index + 1] === "/") {
          index++;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (character === "?") {
      source += "[^/]";
    } else if (character === "[") {
      const end = pattern.indexOf("]", index + 1);
      if (end < 0) {
        source += "\\[";
        continue;
      }
      let body = pattern.slice(index + 1, end);
      if (body.startsWith("!")) body = `^${body.slice(1)}`;
      source += `[${body.replace(/\\/g, "\\\\")}]`;
      index = end;
    } else {
      source += escapeLiteral(character);
    }
  }
  return new RegExp(`${source}$`);
}

const globCache = new Map<string, RegExp>();

export function matchesGlob(path: string, pattern: string): boolean {
  let regex = globCache.get(pattern);
  if (regex === undefined) {
    regex = globToRegExp(pattern);
    globCache.set(pattern, regex);
  }
  return regex.test(path);
}

export function matchesAnyGlob(
  path: string,
  patterns: readonly string[],
): boolean {
  return patterns.some(
    (pattern) => pattern !== "" && matchesGlob(path, pattern),
  );
}

export function isSourcePath(path: string, allFiles = false): boolean {
  if (allFiles) return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (SOURCE_FILENAMES.has(name)) return true;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return SOURCE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export interface PathSelection {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly allFiles: boolean;
}

const EXCLUDED_NON_SOURCE_EXTENSIONS = [
  "json",
  "lock",
  "md",
  "txt",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "otf",
  "pdf",
  "zip",
  "gz",
  "tar",
  "mp4",
  "mp3",
  "wav",
  "snap",
  "map",
  "csv",
  "tsv",
  "xml",
  "yml",
  "yaml",
  "html",
  "htm",
  "wasm",
  "bin",
  "exe",
  "dll",
  "so",
  "dylib",
  "pyc",
  "class",
  "jar",
] as const;

export function buildDiffPathspecs(selection: PathSelection): string[] {
  const excludes: string[] = [];
  if (!selection.allFiles) {
    for (const ext of EXCLUDED_NON_SOURCE_EXTENSIONS) {
      excludes.push(`:(exclude,icase)*.${ext}`);
    }
  }
  for (const pattern of selection.exclude) {
    if (
      pattern !== "" &&
      !pattern.startsWith(":") &&
      !pattern.includes("\0") &&
      !pattern.includes("!")
    ) {
      excludes.push(`:(glob,exclude)${pattern}`);
    }
  }
  return excludes.length === 0 ? [] : [".", ...excludes];
}

export function isPathSelected(
  path: string,
  selection: PathSelection,
): boolean {
  if (!isSourcePath(path, selection.allFiles)) return false;
  if (selection.include.length > 0 && !matchesAnyGlob(path, selection.include))
    return false;
  return !matchesAnyGlob(path, selection.exclude);
}
