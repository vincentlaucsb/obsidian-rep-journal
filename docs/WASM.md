# Chart renderer

The plugin also embeds the [Quail CSV engines](CSV.md#engine-and-offline-build). The offline test group exercises those storage bindings in addition to chart rendering.

Rep Journal renders the estimated one-rep-max line, weekly reps and weight bars, and weekly heart-rate zone donut using svgplot. Its C++ code computes chart geometry, formats the axis and donut labels, and produces SVG. The JavaScript bindings use the module’s exported linear memory to exchange coordinates and results. The renderer sources and build recipe are available in the [svgplot 2.2.0 release source](https://github.com/vincentlaucsb/svgplot/tree/2.2.0).

| Shipped component | Provenance |
| --- | --- |
| npm dependency | [svgplot-wasm 2.2.0 on npm](https://www.npmjs.com/package/svgplot-wasm/v/2.2.0), pinned by SHA-512 in `package-lock.json` |
| Compiler | Emscripten 6.0.0, using single-file output and Closure dead-code elimination for the embedded loader |
| WASM payload | 822,592 bytes, shared by the embedded and standalone loaders |
| WASM SHA-256 | `8feb4b70833f07de31c5fd91c096c9f3c0bf498703b3a90172dc3b3026c80267` |

The Obsidian plugin imports `svgplot-wasm/embedded`. On the first draw it decodes the bundled bytes and instantiates the renderer. The standalone browser app uses the default package entry and loads `/svgplot/line-engine.wasm` from its loopback server.

`npm run build` checks the installed binary’s hash, finds its exact bytes in the generated plugin, and checks the JavaScript for network API references. To verify a release candidate on Windows, run `npm run test:offline-chart` after building, with Obsidian 1.15.0 installed. The tests block HTTP(S) and verify that the plugin can render a logged strength point and the weekly heart-rate zone donut with zero network requests. The tag workflow runs this check against the same plugin files it attests and publishes. [Obsidian fixture setup](UI-TESTING.md)
