// Minimal Source RCON client (what the vanilla server speaks).
import { Socket } from "node:net";

export class Rcon {
  private sock = new Socket();
  private buf = Buffer.alloc(0);
  private nextId = 1;
  private waiting = new Map<number, (s: string) => void>();
  private queue: Promise<unknown> = Promise.resolve();

  static async connect(port: number, password: string, host = "127.0.0.1"): Promise<Rcon> {
    const r = new Rcon();
    await new Promise<void>((ok, fail) => {
      r.sock.once("error", fail);
      r.sock.connect(port, host, () => ok());
    });
    r.sock.on("data", (d) => r.onData(d));
    const id = r.nextId++;
    const auth = new Promise<string>((ok) => r.waiting.set(id, ok));
    r.send(id, 3, password);
    await auth;
    return r;
  }

  private send(id: number, type: number, body: string) {
    const b = Buffer.from(body, "utf8");
    const p = Buffer.alloc(14 + b.length);
    p.writeInt32LE(10 + b.length, 0);
    p.writeInt32LE(id, 4);
    p.writeInt32LE(type, 8);
    b.copy(p, 12);
    this.sock.write(p);
  }

  private onData(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0);
      if (this.buf.length < 4 + len) return;
      const id = this.buf.readInt32LE(4);
      const body = this.buf.subarray(12, 4 + len - 2).toString("utf8");
      this.buf = this.buf.subarray(4 + len);
      if (id === -1) throw new Error("RCON auth failed");
      this.waiting.get(id)?.(body);
      this.waiting.delete(id);
    }
  }

  /** Runs one command; commands are serialized. */
  cmd(command: string): Promise<string> {
    const run = () => {
      const id = this.nextId++;
      const p = new Promise<string>((ok) => this.waiting.set(id, ok));
      this.send(id, 2, command);
      return p;
    };
    const p = this.queue.then(run, run);
    this.queue = p;
    return p;
  }

  close() { this.sock.destroy(); }
}
