import process from 'node:process';

export const base = process.env.SITE_BASE ?? '/obsidian-rep-journal/';
if (!/^\/(?:[\w-]+\/)*$/.test(base)) throw new Error('Use a site path such as /obsidian-rep-journal/.');
export const published = 'https://vincentlaucsb.github.io' + base;
export const repo = 'https://github.com/vincentlaucsb/obsidian-rep-journal';
