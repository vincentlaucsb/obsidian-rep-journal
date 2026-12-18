# Obsidian UI tests

Run the Playwright smoke test on Windows with Node 22.18+ and [Obsidian 1.15.0](https://github.com/obsidianmd/obsidian-releases/releases/tag/v1.15.0).

```powershell
npm ci
npx playwright install chromium --only-shell
npm run test:ui
```

The default executable is `%LOCALAPPDATA%\Obsidian\Obsidian.exe`. Set
`OBSIDIAN_EXECUTABLE` to the full path of a separate 1.15.0 installation if needed.

The command builds the plugin and copies it into a temporary vault with a fictional
exercise and a separate Obsidian profile. Playwright connects to that process over
loopback. The test logs a set through the workout log, checks the saved vault file,
and reopens the set after reloading Obsidian. Failures write diagnostics to
`test-results/`. GitHub Actions runs the same command on Windows for pull requests
and pushes to `master`.

## Screenshot gallery

On Windows, after installing the Playwright Chromium shell as above, run `npm run test:visual`. The [approved screenshots](../tests/visual-baselines) cover 17 views at 1280 × 900 and 390 × 844, each in light and dark mode. The standalone app renders a temporary, fictional journal with a fixed date and 60 sessions. Desktop Obsidian has its own functional tests and failure captures. The mobile viewport exercises the shared UI without emulating native Obsidian.

The visual suite compares against the committed PNGs and fails on missing or different screenshots. It uses soft assertions so one visual difference leaves the remaining comparisons running. Open the gallery with `npx playwright show-report visual-report`. The **Screenshot gallery** job links a downloadable ZIP on every run. Unzip it and open the HTML report or inspect `visual-results` for expected, actual and diff PNGs and traces. A failed installed-host job also uploads **obsidian-ui-results** with screenshots when the page is reachable, logs, a trace and the UI report. Artifact retention is 14 days. Sign in to GitHub to download them.

### Intentional changes

1. Inspect the failure and its diff. Run `npm run visual:update` to replace changed or missing baselines. To limit the update, use `node node_modules/@playwright/test/cli.js test --config tests/visual/playwright.config.ts --update-snapshots=changed --project=mobile-dark`.
2. Review `git status --short tests/visual-baselines`. Explicitly remove references for retired screens. Rerun `npm run test:visual`, then commit the intended PNGs with the UI change.
3. After **Checks** finishes, **Visual review** updates one PR comment with before and after images for every changed baseline and links to the run and available downloads. It also reports failed checks with unchanged baselines. The job runs the default branch's script with GitHub metadata only. It never executes PR code with its comment token or opens uploaded files.

To preview the comment locally, use `node scripts/visual-review.ts 123` with GitHub CLI authenticated. Add `--post` to publish or refresh your own comment. For the initial rollout, `--reference <full-commit-sha>` selects the commit containing screenshots rendered from master before the first gallery was added. Later reviews compare against the PR merge base by default.

## Persistent development vault

Open the local `dev-vault/` Git repository as a vault in Obsidian, or run `npm run standalone -- --vault dev-vault`. It contains synthetic workouts for manual testing. The vault tracks its own test data and plans. Its generated plugin files are ignored by Git.

Run `npm run dev` during active development. Successful rebuilds update `main.js`, `manifest.json`, and `styles.css` in `dev-vault/.obsidian/plugins/rep-journal/`. Stylesheet and manifest edits also trigger a rebuild. For a one-off update, run `npm run build`. Reload Rep Journal in Obsidian to activate updated JavaScript.

The copy runs when the test vault's plugin directory exists. If setting up another checkout, place a copy of the test vault at `dev-vault/`, create that plugin directory, and build once.
