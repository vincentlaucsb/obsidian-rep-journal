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

## Portable month history

The vendored offline history.cpp package comes from revision `a83291123a8b44005d9e005d4def9a8ae2d8281c`. Its package.json records the pin and SHA-256. The build checks the embedded 103,968-byte WASM against `354047f68f04c8c783420a4d831a67465b045fb413393c69db79fb1835a09bf6`. The plugin bundles the license texts for history.cpp, Microsoft cpp-async, xxHash and miniz. The worker uses embedded code and requires neither an Internet connection nor IndexedDB.

With Emscripten 6.0.0 active, run the following in a clean matching history-cpp checkout. Copy the contents of build-zip/package to vendor/history-cpp. Recheck the hash in esbuild.config.mjs and run npm run build and npm test in this project.

```sh
emcmake cmake -S . -B build-zip -G Ninja -DHISTORY_ZIP=ON -DHISTORY_TESTS=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build build-zip
node package/build.mjs build-zip
```

Desktop coordinates with the existing per-month lock. Creation requires hard links on that volume. A verified temporary sibling is conditionally renamed after byte comparison. The archive is separately staged, so working-file replacement and history publication can fail independently. On mobile the host strictly decodes UTF-8, compares inside the synchronous process callback and uses binary reads and writes for ZIP images. Without a cooperating lock, a remote writer may still win a race. Archive publication uses a verified predecessor and a recoverable rename sequence. No power-loss or Sync guarantee is implied. Extending retention increases memory, storage and verification costs.

The installed Windows test selects the Android storage adapter inside desktop Obsidian. The standalone server and import tools use the same Node month writer. To benchmark that writer in fresh temporary vaults run `node scripts/bench-history.ts off` and `node scripts/bench-history.ts`. The second run includes a restore after rollover. It leaves the fixture available for independent extraction.
