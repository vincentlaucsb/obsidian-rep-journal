# Progress chart renderer

Rep Journal renders the estimated one-rep-max and weekly volume charts using svgplot. Its C++ code computes chart geometry, formats the axis labels and produces SVG. The JavaScript bindings use the module’s exported linear memory to exchange coordinates and results. The reviewed 2.0.0 candidate is included temporarily for testing grouped weekly bars with separate value axes. Switch to the public npm release before merging or publishing Rep Journal.

| Shipped component | Provenance |
| --- | --- |
| npm dependency | Temporary `vendor/svgplot-wasm-2.0.0.tgz` candidate, pinned by SHA-512 in `package-lock.json` |
| Compiler | Emscripten 6.0.0, using single-file output and Closure dead-code elimination for the embedded loader |
| WASM payload | 683,296 bytes, shared by the embedded and standalone loaders |
| WASM SHA-256 | `07cc229dcb6732bb5481b24a62becb5ca2f06d287b171a50ae5e1d8d092382ea` |

The Obsidian plugin imports `svgplot-wasm/embedded`. On the first draw it decodes the bundled bytes and instantiates the renderer. The standalone browser app uses the default package entry and loads `/svgplot/line-engine.wasm` from its loopback server.

`npm run build` checks the installed binary’s hash, finds its exact bytes in the generated plugin, and checks the JavaScript for network API references. To verify a release candidate on Windows, run `npm run test:offline-chart` after building, with Obsidian 1.15.0 installed. The test blocks HTTP(S), logs a weighted set and verifies a plotted point with zero fetch attempts. The tag workflow runs this check against the same plugin files it attests and publishes. [Obsidian fixture setup](UI-TESTING.md)
