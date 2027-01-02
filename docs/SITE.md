# Rep Journal on GitHub Pages

Use Node 22.18 or later from the checkout root.

```sh
npm ci
npx playwright install chromium --only-shell
npm run site:dev
```

Open http://127.0.0.1:4328/obsidian-rep-journal/. The development command builds once and starts the preview server. Rebuild in a second terminal with `npm run site:build` after editing, then reload. Use `npm run site:preview` to serve an existing build. Set SITE_BASE to a slash-delimited path for both commands to test another prefix. The build replaces dist/. The server resolves real files and directory indexes with no API or fallback.

Stop preview before running `npm run site:check`. It tests the existing build on its own server. The kit test compares the ZIP to its allowlist and published files, extracts it into an empty temporary directory and runs the documented examples with Node. Playwright checks desktop and phone sizes, network requests, downloads, direct loads, fragments, error paths, reloads and reset. To refresh the fictional screenshots, set UPDATE_SITE_IMAGES=1 for `npx playwright test -c tests/site/playwright.config.ts screenshots --project=desktop`, rebuild and repeat once for the landing page. Unset the variable before testing.

## Boundaries

- The plugin mounts the shared journal with Obsidian vault operations. The standalone bootstrap uses the local server, Node filesystem and watchers. The demo supplies the same JournalAdapter over virtual Markdown and monthly CSV files. Navigation, plan positions, Svelte plan view and progress rendering stay in the shared UI. Quail and svgplot load embedded WASM in the demo bundle.
- The demo is for short experiments in one tab. It snapshots its files, settings and plan positions under the single browser key `rep-journal:pages-demo:v1`. Browser quotas apply. A failed save leaves the old snapshot in place. Settings and saved edits last until reset or browser data removal. Unsaved forms are temporary. A session-only demo is lost on reload. There is no sync, login or remote assistant. Pages projects under the same origin share browser storage, so keep sensitive journals in the local app.
- The [authoring source](../authoring/README.md) supplies the examples, prompts, offline validator and guide. The AI page copies text only. The plan dialog uses the app parser and displays Markdown as plain text. Review links and embeds before putting a note in Obsidian.

## Release checklist

1. In Settings → Pages choose GitHub Actions. Allow the github-pages environment to deploy from master. No CNAME or redirect configuration belongs here.
2. Run lint, unit tests, plugin build, UI and visual tests. Build and check the site. Verify the plugin release workflow still ships only main.js, manifest.json and styles.css. Inspect the fictional screenshots and download the kit.
3. Review PR checks. PR builds have read-only repository permissions. After merge, Checks uploads the tested dist/ on a master push or manual dispatch from master. Only the deployment job gets Pages and OIDC write permissions. It waits for the existing checks, gallery and installed-host suite. To retry, dispatch Checks from master.
4. After deployment, the smoke job runs `npm run site:smoke`. Inspect the first status and Location plus final status and URL for https://vincentlaucsb.github.io/obsidian-rep-journal/ and https://vincela.com/rep-journal/ with and without trailing slash. Also verify demo/, ai/?source=smoke, docs/ and authoring/README.md under both. Retry after propagation if needed. Confirm the query survives the redirect.
5. From a fresh browser, log a new bench PR and check Progress. Copy the first prompt, use the sample, download and start it. Check reset on a phone. Record live results separately from local checks. No plugin tag is required.
