export interface PngOptions {
  readonly width?: number;
  readonly height?: number;
  readonly background?: string;
}

export class PngRendererUnavailableError extends Error {
  override readonly name = "PngRendererUnavailableError";
}

type ResvgModule = typeof import("@resvg/resvg-js");

async function loadRenderer(): Promise<ResvgModule> {
  try {
    return await import("@resvg/resvg-js");
  } catch (error) {
    throw new PngRendererUnavailableError(
      `PNG output requires @resvg/resvg-js: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function fitTo(options: PngOptions) {
  if (options.width !== undefined) {
    return { mode: "width", value: options.width } as const;
  }
  if (options.height !== undefined) {
    return { mode: "height", value: options.height } as const;
  }
  return { mode: "original" } as const;
}

export async function renderPng(
  svg: string,
  options: PngOptions = {},
): Promise<Uint8Array> {
  const { renderAsync } = await loadRenderer();
  const image = await renderAsync(svg, {
    background: options.background ?? "#ffffff",
    fitTo: fitTo(options),
  });
  return new Uint8Array(image.asPng());
}
