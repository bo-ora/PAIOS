import * as assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

export interface Pixels {
  width: number;
  height: number;
  /** `#rrggbb` */
  at: (x: number, y: number) => string;
}

/** Reads an 8-bit RGBA image, the only kind that the painter makes. */
export function readPng(png: Uint8Array): Pixels {
  const bytes = Buffer.from(png);
  assert.equal(bytes.toString("latin1", 1, 4), "PNG");
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert.deepEqual([bytes[24], bytes[25], bytes[28]], [8, 6, 0]);
  const packed: Buffer[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") {
      packed.push(bytes.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * 4;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const left = x < 4 ? 0 : pixels[y * stride + x - 4]!;
      const up = y === 0 ? 0 : pixels[(y - 1) * stride + x]!;
      const corner = x < 4 || y === 0 ? 0 : pixels[(y - 1) * stride + x - 4]!;
      const guess = left + up - corner;
      const [toLeft, toUp, toCorner] = [left, up, corner].map((one) => Math.abs(guess - one)) as [
        number,
        number,
        number,
      ];
      const nearest =
        toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
      const added = [0, left, up, (left + up) >> 1, nearest][filter ?? 0]!;
      pixels[y * stride + x] = raw[y * (stride + 1) + 1 + x]! + added;
    }
  }
  return {
    width,
    height,
    at: (x, y) => `#${pixels.toString("hex", y * stride + x * 4, y * stride + x * 4 + 3)}`,
  };
}
