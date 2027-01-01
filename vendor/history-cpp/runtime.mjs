import { source } from './engine.mjs';
export class Engine {
  pending = new Map();
  serial = 0;
  async spawn() {
    let worker;
    const fail = (e) => this.stop(Error(e.message || 'History worker stopped'));
    const done = ({ id, value, error }) => {
      const callback = this.pending.get(id);
      this.pending.delete(id);
      if (!this.pending.size) worker.unref?.();
      if (error) callback?.reject(Error(error));
      else callback?.resolve(value);
    };
    if (typeof Worker === 'function') {
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        worker = new Worker(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      worker.onmessage = (e) => done(e.data);
      worker.onerror = fail;
      worker.onmessageerror = fail;
    } else {
      const specifier = 'node:worker_threads';
      const { Worker: Thread } = await import(specifier);
      const prefix =
        "const {parentPort}=require('node:worker_threads');globalThis.self={location:{href:'file:///'},postMessage:(...a)=>parentPort.postMessage(...a)};parentPort.on('message',data=>self.onmessage({data}));\n";
      worker = new Thread(prefix + source, { eval: true, execArgv: [] });
      worker.on('message', done);
      worker.on('error', fail);
      worker.on('exit', () => {
        if (this.worker === worker) fail({});
      });
    }
    this.worker = worker;
    return worker;
  }
  async call(op, image, extra = {}) {
    if (this.closed) throw Error('History context disposed');
    const worker = await (this.loading ??= this.spawn());
    if (this.closed) {
      worker.terminate();
      throw Error('History context disposed');
    }
    const job = { op, image: new Uint8Array(image ?? 0), ...extra };
    const transfer = [job.image.buffer];
    if (job.input) {
      job.input = new Uint8Array(job.input);
      transfer.push(job.input.buffer);
    }
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.ref?.();
      worker.postMessage({ id, job }, transfer);
    });
  }
  stop(reason = Error('History context disposed')) {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(reason);
    this.pending.clear();
    this.worker?.terminate();
  }
}
