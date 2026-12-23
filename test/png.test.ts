import { expect, test } from "vite-plus/test";
import { renderPng } from "../src/report/png";

const svg = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#336699"/></svg>`;

const readUint32 = (bytes: Uint8Array, offset: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    offset,
  );

test("renders an SVG document to a PNG image", async () => {
  const png = await renderPng(svg(10, 6));
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(readUint32(png, 16)).toBe(10);
  expect(readUint32(png, 20)).toBe(6);
});

test("scales the image to a requested width", async () => {
  const png = await renderPng(svg(10, 6), { width: 20 });
  expect(readUint32(png, 16)).toBe(20);
  expect(readUint32(png, 20)).toBe(12);
});
