/**
 * Little-endian binary writer / reader over DataView. The writer reuses its
 * buffer (it only grows), so encoding a message allocates nothing.
 */
export class ByteWriter {
  private buf: ArrayBuffer;
  private view: DataView;
  private bytes: Uint8Array;
  pos = 0;

  constructor(capacity = 4096) {
    this.buf = new ArrayBuffer(capacity);
    this.view = new DataView(this.buf);
    this.bytes = new Uint8Array(this.buf);
  }

  reset(): this {
    this.pos = 0;
    return this;
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.pos + n) cap *= 2;
    const next = new ArrayBuffer(cap);
    new Uint8Array(next).set(this.bytes.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next);
    this.bytes = new Uint8Array(next);
  }

  u8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, v);
    this.pos += 1;
  }

  i8(v: number): void {
    this.ensure(1);
    this.view.setInt8(this.pos, v);
    this.pos += 1;
  }

  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v, true);
    this.pos += 2;
  }

  i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.pos, v, true);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  f32(v: number): void {
    this.ensure(4);
    this.view.setFloat32(this.pos, v, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  /** Appends raw bytes. */
  append(src: Uint8Array): void {
    this.ensure(src.length);
    this.bytes.set(src, this.pos);
    this.pos += src.length;
  }

  /** Written bytes (a view into the reused buffer: send or copy before the next reset). */
  view8(): Uint8Array {
    return this.bytes.subarray(0, this.pos);
  }
}

/** Reader with bounds checking: reading past the end sets `ok = false` and yields 0. */
export class ByteReader {
  private view: DataView<ArrayBufferLike> = new DataView(new ArrayBuffer(0));
  pos = 0;
  ok = true;

  reset(bytes: Uint8Array): this {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
    this.ok = true;
    return this;
  }

  get remaining(): number {
    return this.view.byteLength - this.pos;
  }

  private take(n: number): number {
    if (this.pos + n > this.view.byteLength) {
      this.ok = false;
      return -1;
    }
    const p = this.pos;
    this.pos += n;
    return p;
  }

  u8(): number {
    const p = this.take(1);
    return p < 0 ? 0 : this.view.getUint8(p);
  }

  i8(): number {
    const p = this.take(1);
    return p < 0 ? 0 : this.view.getInt8(p);
  }

  u16(): number {
    const p = this.take(2);
    return p < 0 ? 0 : this.view.getUint16(p, true);
  }

  i16(): number {
    const p = this.take(2);
    return p < 0 ? 0 : this.view.getInt16(p, true);
  }

  u32(): number {
    const p = this.take(4);
    return p < 0 ? 0 : this.view.getUint32(p, true);
  }

  f32(): number {
    const p = this.take(4);
    return p < 0 ? 0 : this.view.getFloat32(p, true);
  }

  f64(): number {
    const p = this.take(8);
    return p < 0 ? 0 : this.view.getFloat64(p, true);
  }
}
