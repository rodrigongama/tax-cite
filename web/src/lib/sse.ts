/**
 * Reads server-sent events from chunks of text that can end anywhere,
 * including in the middle of a frame. Only `data:` lines are used; each
 * frame's data is JSON.
 */
export class SseParser<T> {
  private buffer = '';

  /** Feed the next piece of the stream; returns the events it completed. */
  push(chunk: string): T[] {
    this.buffer += chunk.replace(/\r\n/g, '\n');
    const events: T[] = [];
    let end: number;
    while ((end = this.buffer.indexOf('\n\n')) !== -1) {
      const frame = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) events.push(JSON.parse(data) as T);
    }
    return events;
  }
}
