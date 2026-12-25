import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { chartFont } from "./chart.js";

/** Turns a drawing into the bytes of a PNG image. */
export type ChartPainter = (svg: string) => Promise<Uint8Array>;

const drawing = "@resvg/resvg-wasm/index_bg.wasm";
const fonts = ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map(
  (name) => `dejavu-fonts-ttf/ttf/${name}`,
);

const load = (module: string): Promise<Uint8Array> =>
  readFile(fileURLToPath(import.meta.resolve(module)));

async function preparePainter(): Promise<(svg: string) => Uint8Array> {
  const [{ initWasm, Resvg }, code, ...fontBuffers] = await Promise.all([
    import("@resvg/resvg-wasm"),
    load(drawing),
    ...fonts.map(load),
  ]);
  await initWasm(code);
  return (svg) => {
    const image = new Resvg(svg, {
      font: { fontBuffers, defaultFontFamily: chartFont },
    });
    try {
      const rendered = image.render();
      try {
        return rendered.asPng();
      } finally {
        rendered.free();
      }
    } finally {
      image.free();
    }
  };
}

let prepared: ReturnType<typeof preparePainter> | undefined;

/**
 * Paints with resvg and the DejaVu fonts (ADR-0010), inside this process and
 * without the fonts of the machine. Both are loaded for the first chart.
 */
export const paintChart: ChartPainter = async (svg) => {
  prepared ??= preparePainter().catch((error: unknown) => {
    // Files that could not be read now may be there next time.
    prepared = undefined;
    throw error;
  });
  return (await prepared)(svg);
};
