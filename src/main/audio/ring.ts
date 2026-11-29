/**
 * Fixed-size ring buffer of PCM16 samples: keeps only the most recent `capacity` samples
 * (e.g. the last 30 s of a stream for the debug recorder).
 */
export class PcmRingBuffer {
  private readonly data: Int16Array
  private writeAt = 0
  private filled = 0

  constructor(readonly capacity: number) {
    this.data = new Int16Array(capacity)
  }

  get length(): number {
    return this.filled
  }

  push(samples: Int16Array): void {
    let input = samples
    if (input.length >= this.capacity) {
      // Only the tail fits.
      input = input.subarray(input.length - this.capacity)
      this.data.set(input)
      this.writeAt = 0
      this.filled = this.capacity
      return
    }
    const firstPart = Math.min(input.length, this.capacity - this.writeAt)
    this.data.set(input.subarray(0, firstPart), this.writeAt)
    if (firstPart < input.length) this.data.set(input.subarray(firstPart), 0)
    this.writeAt = (this.writeAt + input.length) % this.capacity
    this.filled = Math.min(this.capacity, this.filled + input.length)
  }

  /** The buffered samples, oldest first, as a new array. */
  snapshot(): Int16Array {
    const out = new Int16Array(this.filled)
    if (this.filled < this.capacity) {
      out.set(this.data.subarray(0, this.filled))
      return out
    }
    out.set(this.data.subarray(this.writeAt))
    out.set(this.data.subarray(0, this.writeAt), this.capacity - this.writeAt)
    return out
  }

  clear(): void {
    this.writeAt = 0
    this.filled = 0
  }
}
