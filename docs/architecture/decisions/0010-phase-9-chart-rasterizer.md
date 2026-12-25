# ADR-0010: Chart Rasterizer and Font

Status: Accepted
Date: 2026-12-25

The owner delegated architecture decisions for Phase 9 to the unattended build
(`docs/requirements/telegram-assistant-goal.md`, "Build Method").

## Context

ADR-0009 §10 draws charts as SVG and sends them as PNG. Node cannot turn SVG into
PNG. The image must look the same on every host, must not need system software, and
must show Ukrainian labels. Labels come from chat messages, so the painter handles
untrusted text. Until now PAIOS had no runtime npm dependency.

## Decision

- Paint with `@resvg/resvg-wasm` 2.6.2. It is WebAssembly, runs inside the PAIOS
  process, has no dependencies, and is licensed under MPL-2.0 (2.4 MB).
- Letter with DejaVu Sans, regular and bold, from `dejavu-fonts-ttf` 2.37.3. It has
  no dependencies and a free license of its own, derived from Bitstream Vera (11 MB
  installed, of which two files are read).
- Pin both to exact versions as runtime dependencies in `package.json`.
- Give resvg these two fonts only. It never looks for fonts of the machine.
- Keep both behind the `ChartPainter` type in `src/paios/reports/paint-chart.ts`,
  and load them when the first chart is painted.
- Escape every text before it enters the SVG. The drawing holds no links or images.

## Alternatives Considered

- **`@resvg/resvg-js`, `sharp`, `canvas`:** native binaries per platform, some with
  system libraries behind them. More to install and to trust, for no visible gain.
- **A headless browser:** exact, but system software of hundreds of megabytes and a
  large attack surface for a picture of twelve bars.
- **Sending the SVG:** Telegram does not show it as a picture.
- **A chart service:** would send chat contents off the machine.
- **Letters drawn by hand:** ruled out by the build plan.
- **Noto Sans:** tried. The packaged files showed empty boxes for the arrow and for
  Hebrew, which DejaVu Sans has.

## Consequences

- PAIOS now needs `npm ci` to have run for charts. If the packages are missing, the
  bot says that it could not draw the chart; everything else works.
- `initWasm` works once per process. Preparation is therefore kept, and repeated only
  if it failed.
- DejaVu Sans has no emoji and no Chinese, Japanese, or Korean letters (TD-015).
- The font package was last published in 2017. A font does not age like code, and it
  runs none: neither package has an install script.
- Painting blocks the process for the time of one image, 15 to 120 ms in the trial.

## Validation

- `tests/paios/charts.test.ts` paints with the real library, decodes the PNG, measures
  the bars, and checks that letters of Ukrainian differ from the empty box.
- Samples in English and Ukrainian were rendered and looked at.
- Revisit when a needed script is missing, when resvg gets a security notice, or when
  Node can paint SVG itself.
