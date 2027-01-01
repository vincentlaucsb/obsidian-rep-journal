export type Data = string | Uint8Array;
export interface Filesystem {
  read(path: string): Promise<Uint8Array | undefined>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  create?(path: string, bytes: Uint8Array): Promise<void>;
  publishArchive?(next: string, path: string, previous: Uint8Array | undefined): Promise<void>;
  replaceWorking?(path: string, previous: Uint8Array | undefined, bytes: Uint8Array): Promise<void>;
  replace?(path: string, previous: Uint8Array | undefined, bytes: Uint8Array): Promise<void>;
  lock?<T>(path: string, fn: () => Promise<T>): Promise<T>;
}
export class ZipStorage {
  constructor(root?: string);
  path(path: string): string;
}
export function keepLast(count: number): number;
export interface Revision {
  id: number;
  time: number;
  origin: 'initial' | 'external' | 'local' | 'restore';
  size: number;
  compressed: number;
}
export interface Outcome {
  saved: boolean;
  attention?: string;
}
export interface SaveOptions {
  signal?: AbortSignal;
  protectMissing?: boolean;
}
export type Transform = (contents: string | undefined) => string | undefined;
export type BinaryTransform = (contents: Uint8Array | undefined) => Uint8Array | undefined;
export interface BoundDocument {
  save(bytes: Data, options?: SaveOptions): Promise<Outcome>;
  list(): Promise<Revision[]>;
  read(id: number): Promise<Uint8Array>;
  restore(id: number, confirmed: boolean): Promise<Outcome>;
}
export type Candidate = 'live' | 'backup' | 'staged' | 'previous';
export class HistoryContext {
  constructor(options: {
    filesystem: Filesystem;
    storage: ZipStorage;
    retention?: number;
    trackRenames?: false;
    strict?: boolean;
  });
  preview(
    path: string,
    id: number,
    source?: Candidate,
  ): Promise<{ data: Uint8Array; missing: boolean; restore(confirmed: boolean): Promise<Outcome> }>;
  open(path: string): Promise<BoundDocument>;
  save(path: string, contents: Data, options?: SaveOptions): Promise<Outcome>;
  update(path: string, fn: Transform, options?: SaveOptions): Promise<Outcome>;
  update(
    path: string,
    fn: BinaryTransform,
    options: SaveOptions & { binary: true },
  ): Promise<Outcome>;
  list(path: string, source?: Candidate): Promise<Revision[]>;
  read(path: string, id: number, source?: Candidate): Promise<Uint8Array>;
  inspect(path: string): Promise<Array<{ source: Candidate; size: number; valid: boolean }>>;
  recover(path: string, source: Candidate, confirmed: boolean): Promise<void>;
  restore(path: string, id: number, confirmed: boolean): Promise<Outcome>;
  dispose(): Promise<void>;
}
