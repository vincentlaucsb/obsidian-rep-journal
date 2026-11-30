# Progress chart renderer

Rep Journal renders the estimated one-rep-max and weekly volume charts using svgplot. Its C++ code computes chart geometry, formats the axis labels and produces SVG. The JavaScript bindings use the module’s exported linear memory to exchange coordinates and results. The renderer sources and build recipe are available in the [svgplot 2.1.0 release source](https://github.com/vincentlaucsb/svgplot/tree/2.1.0).

| Shipped component | Provenance |
| --- | --- |
| npm dependency | [svgplot-wasm 2.1.0 on npm](https://www.npmjs.com/package/svgplot-wasm/v/2.1.0), pinned by SHA-512 in `package-lock.json` |
| Compiler | Emscripten 6.0.0, using single-file output and Closure dead-code elimination for the embedded loader |
| WASM payload | 786,604 bytes, shared by the embedded and standalone loaders |
| WASM SHA-256 | `1ede1d2d10a46f630026cb583362bf0ff28963802c73c436d689f6307a72a10c` |

The Obsidian plugin imports `svgplot-wasm/embedded`. On the first draw it decodes the bundled bytes and instantiates the renderer. The standalone browser app uses the default package entry and loads `/svgplot/line-engine.wasm` from its loopback server.

`npm run build` checks the installed binary’s hash, finds its exact bytes in the generated plugin, and checks the JavaScript for network API references. To verify a release candidate on Windows, run `npm run test:offline-chart` after building, with Obsidian 1.15.0 installed. The test blocks HTTP(S), logs a weighted set and verifies a plotted point with zero fetch attempts. The tag workflow runs this check against the same plugin files it attests and publishes. [Obsidian fixture setup](UI-TESTING.md)
