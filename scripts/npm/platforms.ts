export interface Platform {
  readonly os: "darwin" | "linux" | "win32";
  readonly cpu: "arm64" | "x64";
}

export const PLATFORMS: readonly Platform[] = [
  { os: "darwin", cpu: "arm64" },
  { os: "darwin", cpu: "x64" },
  { os: "linux", cpu: "arm64" },
  { os: "linux", cpu: "x64" },
  { os: "win32", cpu: "x64" },
];

export function platformPackageName({ os, cpu }: Platform): string {
  return `@aegeus/cli-${os}-${cpu}`;
}

export function binaryFileName({ os }: Platform): string {
  return os === "win32" ? "aegeus.exe" : "aegeus";
}
