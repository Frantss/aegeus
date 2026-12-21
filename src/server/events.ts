type EventName = "status" | "ready" | "failure";

const encoder = new TextEncoder();

function frame(event: EventName, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class EventBroadcaster {
  private readonly clients = new Set<
    ReadableStreamDefaultController<Uint8Array>
  >();
  private status: string | undefined;
  private ready = false;
  private failure: string | undefined;
  private closed = false;

  setStatus(message: string): void {
    if (this.closed || message === this.status) return;
    this.status = message;
    this.ready = false;
    this.failure = undefined;
    this.broadcast("status", { message });
  }

  setReady(): void {
    if (this.closed) return;
    this.setStatus("Ready");
    this.ready = true;
    this.failure = undefined;
    this.broadcast("ready", {});
  }

  fail(message: string): void {
    if (this.closed || message === this.status) return;
    this.status = message;
    this.ready = false;
    this.failure = message;
    this.broadcast("failure", { message });
  }

  stream(): ReadableStream<Uint8Array> {
    let client: ReadableStreamDefaultController<Uint8Array> | undefined;
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        client = controller;
        if (this.closed) {
          controller.close();
          return;
        }
        this.clients.add(controller);
        if (this.status !== undefined)
          this.write(controller, "status", { message: this.status });
        if (this.failure !== undefined)
          this.write(controller, "failure", { message: this.failure });
        else if (this.ready) this.write(controller, "ready", {});
      },
      cancel: () => {
        if (client !== undefined) this.clients.delete(client);
      },
    });
  }

  close(): void {
    this.closed = true;
    for (const client of this.clients) {
      try {
        client.close();
      } catch {
        // The stream already closed.
      }
    }
    this.clients.clear();
  }

  private broadcast(event: EventName, data: unknown): void {
    for (const client of this.clients) this.write(client, event, data);
  }

  private write(
    client: ReadableStreamDefaultController<Uint8Array>,
    event: EventName,
    data: unknown,
  ): void {
    try {
      client.enqueue(frame(event, data));
    } catch {
      this.clients.delete(client);
    }
  }
}
