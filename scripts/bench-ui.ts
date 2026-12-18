import { mkdtemp, rm } from 'node:fs/promises';
import type { RequestListener, Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { chromium, type Browser } from '@playwright/test';
import { exerciseProgress } from '../src/journal-workflow.ts';
import { generate } from './bench/generate.ts';
import { startStandalone } from './standalone-server.ts';

// Serve real standalone assets. Intercept ledger reads so this measures UI,
// report generation and transport separately from storage and vault scans.
async function run(browser: Browser, server: Server, origin: string, count: number, repetitions: number) {
  const dominant = process.env.DOMINANT === '1';
  const data = generate(count, dominant);
  const today = data.workouts.at(-1)!.workout.date;
  const page = await browser.newPage({ viewport: { width: Number(process.env.WIDTH || 1280), height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); process.stderr.write(error.stack ?? error.message); });
  let requests = 0;
  // Serve the large fixture over loopback. Sending 500k sets through
  // route.fulfill as a single base64 devtools message can close Chromium.
  const [handle] = server.listeners('request') as RequestListener[];
  const serve: RequestListener = (request, response) => {
    if (request.url?.split('?')[0] !== '/api/journal') return handle.call(server, request, response);
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ ...data, today, unit: 'lb', measurementSystem: 'imperial', starters: [], vaultKey: 'bench', datedPlans: [] }));
  };
  server.off('request', handle);
  server.on('request', serve);
  await page.route('**/api/workout-files*', route => route.fulfill({ json: { cursor: 0, paths: [] } }));
  await page.route('**/api/progress*', route => {
    requests++;
    return route.fulfill({ json: exerciseProgress(data, new URL(route.request().url()).searchParams.get('exercise'), 'lb', 'imperial') });
  });
  await page.clock.setFixedTime(new Date(today + 'T12:00:00'));
  await page.goto(origin);
  await page.locator('nav').waitFor({ state: 'visible' });
  const timings = await page.evaluate(async (runs) => {
    const samples: Record<string, number[]> = {};
    const result: Record<string, number> = { startup: Math.round(performance.now()) };
    const chart = () => document.querySelector('.strength-chart-plot svg');
    const ready = () => Boolean(chart() && document.querySelector('.weekly-volume-plot svg'));
    const picker = () => Boolean(document.querySelector('.plan-option'));
    const button = (text: string) => {
      const match = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent === text || b.getAttribute('aria-label') === text || b.firstElementChild?.textContent === text);
      if (!match || match.disabled) throw new Error('Unavailable button ' + text);
      return match;
    };
    const progress = () => { button('Menu').click(); button('Progress').click(); };
    const measure = async (key: string, act: () => void, done: () => boolean) => {
      await new Promise(requestAnimationFrame);
      const start = performance.now();
      act();
      if (!done()) await new Promise<void>((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (done()) { observer.disconnect(); window.clearTimeout(timer); resolve(); }
        });
        const timer = window.setTimeout(() => reject(new Error('Timeout ' + key + ' ' + document.body.innerText.slice(0, 500))), 15000);
        observer.observe(document.body, { subtree: true, childList: true });
      });
      // Include style and layout for the finished DOM, exclude the idle wait for vsync.
      document.body.getBoundingClientRect();
      (samples[key] ??= []).push(performance.now() - start);
    };
    await measure('firstPicker', progress, picker);
    await measure('firstExercise', () => button('Bench Press').click(), ready);
    result.markers = document.querySelectorAll('.line-marker').length;
    result.sessions = document.querySelectorAll('.progress-session').length;
    for (let i = 0; i < runs; ++i) {
      button('Rep Journal, Today').click();
      await measure('open', progress, ready);
      await measure('picker', () => button('Choose exercise').click(), picker);
      await measure('exercise', () => button(i % 2 ? 'Bench Press' : 'Back Squat').click(), ready);
      await measure('max', () => button('All time').click(), ready);
      const svg = chart();
      const markers = Array.from(document.querySelectorAll('.line-marker'));
      const mid = Math.floor(markers.length / 2);
      await measure('point', () => markers[mid].dispatchEvent(new MouseEvent('click', { bubbles: true })),
        () => markers[mid].classList.contains('is-selected'));
      await measure('previous', () => button('Previous estimated 1RM').click(), () => markers[mid - 1].classList.contains('is-selected'));
      await measure('next', () => button('Next estimated 1RM').click(), () => markers[mid].classList.contains('is-selected'));
      if (svg !== chart()) throw new Error('Point selection rebuilt the chart');
      await measure('year', () => button('1 year').click(), ready);
      const summary = document.querySelector<HTMLElement>('.progress-session:not([open]) summary')!;
      await measure('history', () => summary.click(), () => Boolean(summary.parentElement!.querySelector('li')));
    }
    for (const [name, values] of Object.entries(samples)) {
      values.sort((a, b) => a - b);
      result[name] = Number(values[Math.ceil(values.length * .5) - 1].toFixed(2));
      if (values.length > 1) result[name + 'P95'] = Number(values[Math.ceil(values.length * .95) - 1].toFixed(2));
    }
    return result;
  }, repetitions);
  await page.close();
  server.off('request', serve);
  server.on('request', handle);
  if (errors.length) throw new Error(errors.join(String.fromCharCode(10)));
  return { count, dominant, repetitions, requests, ...timings };
}

const vault = await mkdtemp(join(tmpdir(), 'rep-progress-'));
const { server, origin } = await startStandalone(vault, 0);
try {
  const browser = await chromium.launch();
  try {
    const results = [];
    for (const count of (process.env.SIZES || '1000,10000,50000,100000').split(',').map(Number)) {
      results.push(await run(browser, server, origin, count, Number(process.env.RUNS || 20)));
    }
    process.stdout.write(JSON.stringify({ browser: browser.version(), results }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
} finally {
  server.close();
  await rm(vault, { recursive: true, force: true });
}
