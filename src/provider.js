// Content providers. A provider exposes ranged reads so that the query engine
// pays only for the bytes it actually needs.

import fs from 'node:fs';
import path from 'node:path';

export class LocalProvider {
  constructor(rootDir) {
    this.root = rootDir;
    this.bytesRead = 0;
    this.reads = 0;
  }
  _resolve(uri) {
    return path.isAbsolute(uri) ? uri : path.join(this.root, uri);
  }
  size(uri) {
    return fs.statSync(this._resolve(uri)).size;
  }
  read(uri, start = 0, end = null) {
    const file = this._resolve(uri);
    const size = fs.statSync(file).size;
    const stop = end === null ? size : Math.min(end, size);
    const length = Math.max(0, stop - start);
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    this.bytesRead += length;
    this.reads += 1;
    return buf;
  }
  reset() {
    this.bytesRead = 0;
    this.reads = 0;
  }
}

export class MemoryProvider {
  constructor(files) {
    this.files = files; // Map<uri, Buffer>
    this.bytesRead = 0;
    this.reads = 0;
  }
  size(uri) {
    return this.files.get(uri).length;
  }
  read(uri, start = 0, end = null) {
    const buf = this.files.get(uri);
    if (!buf) throw new Error(`missing content ${uri}`);
    const stop = end === null ? buf.length : Math.min(end, buf.length);
    const out = buf.subarray(start, stop);
    this.bytesRead += out.length;
    this.reads += 1;
    return Buffer.from(out);
  }
  reset() {
    this.bytesRead = 0;
    this.reads = 0;
  }
}
