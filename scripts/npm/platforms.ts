export interface Platform {
  readonly os: "darwin" | "linux" | "win32";
  readonly cpu: "arm64" | "x64";
  /** The `@resvg/resvg-js` native addon package that this platform loads. */
  readonly resvgPackage: string;
}

export const PLATFORMS: readonly Platform[] = [
  { os: "darwin", cpu: "arm64", resvgPackage: "@resvg/resvg-js-darwin-arm64" },
  { os: "darwin", cpu: "x64", resvgPackage: "@resvg/resvg-js-darwin-x64" },
  {
    os: "linux",
    cpu: "arm64",
    resvgPackage: "@resvg/resvg-js-linux-arm64-gnu",
  },
  { os: "linux", cpu: "x64", resvgPackage: "@resvg/resvg-js-linux-x64-gnu" },
  { os: "win32", cpu: "x64", resvgPackage: "@resvg/resvg-js-win32-x64-msvc" },
];

export function platformKey({ os, cpu }: Pick<Platform, "os" | "cpu">): string {
  return `${os}-${cpu}`;
}

export const HOST_KEY = platformKey({
  os: process.platform as Platform["os"],
  cpu: process.arch as Platform["cpu"],
});

export function findPlatform(key: string): Platform {
  const platform = PLATFORMS.find(
    (candidate) => platformKey(candidate) === key,
  );
  if (platform === undefined) {
    throw new Error(
      `No npm package is defined for ${key}. Known: ${PLATFORMS.map(platformKey).join(", ")}.`,
    );
  }
  return platform;
}

export function platformPackageName(platform: Platform): string {
  return `@aegeus/cli-${platformKey(platform)}`;
}

export function binaryFileName({ os }: Platform): string {
  return os === "win32" ? "aegeus.exe" : "aegeus";
}
