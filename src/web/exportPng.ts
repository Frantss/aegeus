import type { Datasets } from "../analysis/datasets";
import { getTheme, renderChart, type ThemeName } from "../charts";
import type { ChartKey } from "./data";

const EXPORT_WIDTH = 1280;
const EXPORT_HEIGHT = 760;

export interface ExportChartOptions {
  data: Datasets;
  key: ChartKey;
  normalized: boolean;
  hidden: string[];
  theme: ThemeName;
}

export async function exportChartPng(
  options: ExportChartOptions,
): Promise<string> {
  const { data, key } = options;
  const svg = withXmlns(
    renderChart(data, key, {
      width: EXPORT_WIDTH,
      height: EXPORT_HEIGHT,
      normalized: key !== "survival" && options.normalized,
      hidden: key === "survival" ? [] : options.hidden,
      theme: options.theme,
    }),
  );
  const svgUrl = URL.createObjectURL(
    new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
  );
  try {
    const image = await loadImage(svgUrl);
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth || EXPORT_WIDTH;
    canvas.height = image.naturalHeight || EXPORT_HEIGHT;
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("Canvas 2D is not available in this browser.");
    }
    context.fillStyle = getTheme(options.theme).chart.surface;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas);
    const filename = `aegeus-${key}.png`;
    downloadBlob(blob, filename);
    return filename;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

function withXmlns(svg: string): string {
  const openingEnd = svg.indexOf(">");
  const opening = openingEnd >= 0 ? svg.slice(0, openingEnd + 1) : svg;
  if (/\sxmlns=/.test(opening)) return svg;
  return svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error("The chart image could not be decoded."));
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) {
        reject(new Error("The browser could not encode the PNG."));
      } else {
        resolve(blob);
      }
    }, "image/png");
  });
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
