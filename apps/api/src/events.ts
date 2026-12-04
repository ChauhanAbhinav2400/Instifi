import type { ServerResponse } from "node:http";

export interface StreamFrame {
  id: string;
  event: string;
  data: Record<string, unknown>;
  occurredAt: number;
}

const RETENTION_SECONDS = 86_400;
const MAX_FRAMES = 10_000;
const MAX_QUEUE = 1_000;

interface Client {
  id: number;
  ip: string;
  res: ServerResponse;
  heartbeat: NodeJS.Timeout;
  queued: number;
  closed: boolean;
}

export class SseHub {
  private frames: StreamFrame[] = [];
  private clients = new Map<number, Client>();
  private nextClient = 1;
  private sequence = 0;
  private droppedFrames = 0;

  constructor(
    private readonly chainId: number,
    private readonly now: () => number,
  ) {}

  get clientCount(): number {
    return this.clients.size;
  }

  get dropped(): number {
    return this.droppedFrames;
  }

  clientsFor(ip: string): number {
    let count = 0;
    for (const client of this.clients.values()) if (client.ip === ip) count += 1;
    return count;
  }

  publish(
    type: string,
    data: Record<string, unknown>,
    options: { blockNumber?: string; logIndex?: number } = {},
  ): StreamFrame {
    this.sequence += 1;
    const id =
      options.blockNumber !== undefined
        ? `${this.chainId}:${options.blockNumber}:${options.logIndex ?? 0}`
        : `${this.chainId}:${this.sequence}`;
    const occurredAt = this.now();
    const frame: StreamFrame = {
      id,
      event: type,
      occurredAt,
      data: {
        type,
        seq: id,
        chainId: this.chainId,
        ...(options.blockNumber !== undefined ? { blockNumber: options.blockNumber } : {}),
        occurredAt,
        data,
      },
    };
    this.frames.push(frame);
    this.prune();
    for (const client of this.clients.values()) this.send(client, frame);
    return frame;
  }

  private prune(): void {
    const cutoff = this.now() - RETENTION_SECONDS;
    while (this.frames.length > 0 && this.frames[0]!.occurredAt < cutoff) this.frames.shift();
    while (this.frames.length > MAX_FRAMES) this.frames.shift();
  }

  private send(client: Client, frame: StreamFrame): void {
    if (client.closed) return;
    // Count the frame before the check: incrementing after it let a wedged
    // socket hold MAX_QUEUE + 1 frames, which is the slow client this limit
    // exists for.
    client.queued += 1;
    if (client.queued > MAX_QUEUE) {
      this.droppedFrames += 1;
      this.disconnect(client);
      return;
    }
    writeFrame(client.res, frame, () => {
      client.queued = Math.max(0, client.queued - 1);
    });
  }

  private disconnect(client: Client): void {
    if (client.closed) return;
    client.closed = true;
    clearInterval(client.heartbeat);
    this.clients.delete(client.id);
    try {
      client.res.end();
    } catch {
      /* already closed */
    }
  }

  /** Attach an SSE client. Resolves when the client disconnects. */
  attach(res: ServerResponse, ip: string, lastEventId: string | undefined): Promise<void> {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    const client: Client = {
      id: this.nextClient++,
      ip,
      res,
      queued: 0,
      closed: false,
      heartbeat: setInterval(() => {
        if (client.closed) return;
        try {
          res.write(`: heartbeat ${this.now()}\n\n`);
        } catch {
          this.disconnect(client);
        }
      }, 15_000),
    };
    this.clients.set(client.id, client);

    res.write("retry: 3000\n\n");

    const current = this.frames.at(-1);
    const hello = {
      type: "hello",
      seq: current?.id ?? `${this.chainId}:0`,
      chainId: this.chainId,
      asOfBlock: current && "blockNumber" in current.data ? current.data.blockNumber : "0",
      cursor: current?.id ?? `${this.chainId}:0`,
      resumed: lastEventId !== undefined,
    };
    writeRaw(res, `event: hello\ndata: ${JSON.stringify(hello)}\n\n`);

    if (lastEventId) {
      const index = this.frames.findIndex((frame) => frame.id === lastEventId);
      const oldest = this.frames[0];
      const expired = index < 0 && this.frames.length > 0;
      if (expired) {
        writeRaw(
          res,
          `event: snapshot\ndata: ${JSON.stringify({
            type: "snapshot",
            reason: "cursor_expired",
            asOfBlock: "0",
            cursor: current?.id ?? `${this.chainId}:0`,
          })}\n\n`,
        );
      } else {
        for (const frame of this.frames.slice(index + 1)) this.send(client, frame);
      }
      void oldest;
    }

    return new Promise<void>((resolve) => {
      const done = () => {
        this.disconnect(client);
        resolve();
      };
      res.on("close", done);
      res.on("error", done);
      res.on("finish", done);
    });
  }
}

function writeRaw(res: ServerResponse, chunk: string): void {
  try {
    res.write(chunk);
  } catch {
    /* disconnected */
  }
}

function writeFrame(res: ServerResponse, frame: StreamFrame, onDrain: () => void): void {
  const payload = `id: ${frame.id}\nevent: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
  try {
    const ok = res.write(payload);
    if (!ok) res.once("drain", onDrain);
    else onDrain();
  } catch {
    /* disconnected */
  }
}