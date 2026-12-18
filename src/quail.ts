import { createCSV, type CSV } from 'quail-csv';

// Share one lazy load (including concurrent first reads). A failed load is retryable.
// Only synchronous in-memory operations can safely share the instance.
export function csvLoader(create = createCSV) {
  let pending: Promise<Pick<CSV, 'parse' | 'unparse'>> | undefined;
  return () => pending ??= create().catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
}

export const csvEngine = csvLoader();
