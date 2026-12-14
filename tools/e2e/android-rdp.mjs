// Zero-dependency Firefox remote-debugging-protocol (RDP) client for rosebutton's
// Android lane. android-fenix.mjs uses it to read the real Fenix tab list and to
// evaluate scripts in a tab's content process.
//
// Firefox replies with `from` set to the actor that was addressed, so replies are
// matched to in-flight requests by target actor (the rule web-ext's
// firefox/rdp-client.js uses), not by arrival order. Requests addressed to the
// same actor are therefore queued: two evaluations on one console actor must not
// race for the single `from` slot. The server also sends an unsolicited greeting
// when the connection opens, and frame targets emit `frameUpdate` events; both
// are routed separately. Evaluations answer twice: a resultID packet for the
// request, then an `evaluationResult` event carrying the value, possibly in the
// same TCP chunk.
//
// Packets are `<byte length>:<UTF-8 JSON>`. The length is bytes, not characters,
// so the parser buffers Buffers: a value containing a non-ASCII font name or page
// text would otherwise be mis-framed.

import net from "node:net";

const UNSOLICITED_EVENTS = new Set([
  "frameUpdate",
  "watchTargets",
  "target-available-form",
  "tabListChanged",
  "addonListChanged",
]);

export class Rdp {
  constructor(port, host = "127.0.0.1") {
    this.socket = net.connect(port, host);
    this.buffer = Buffer.alloc(0);
    this.active = new Map();
    this.queues = new Map();
    this.evaluations = new Map();
    this.evaluationResults = new Map();
    this.events = [];
    this.failure = null;
    this.ready = new Promise((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
      this.socket.once("close", () => reject(new Error("the RDP connection closed")));
    });
    // A caller may only await requests, or close before the socket connects;
    // keep a rejected `ready` from becoming an unhandled rejection.
    this.ready.catch(() => {});
    this.socket.on("data", (chunk) => this.onData(chunk));
    this.socket.on("error", (error) => this.fail(error));
    this.socket.on("close", () => this.fail(new Error("the RDP connection closed")));
  }

  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      const colon = this.buffer.indexOf(0x3a);
      if (colon < 1) return;
      const header = this.buffer.subarray(0, colon).toString("ascii");
      if (!/^\d+$/.test(header)) return;
      const length = Number(header);
      if (!Number.isSafeInteger(length)) return;
      const start = colon + 1;
      if (this.buffer.length - start < length) return;
      const raw = this.buffer.subarray(start, start + length);
      this.buffer = this.buffer.subarray(start + length);
      let reply;
      try {
        reply = JSON.parse(raw.toString("utf8"));
      } catch {
        continue;
      }
      this.deliver(reply);
    }
  }

  deliver(reply) {
    if (reply.type === "evaluationResult") {
      const waiter = this.evaluations.get(reply.resultID);
      if (waiter) {
        this.evaluations.delete(reply.resultID);
        waiter.settle(reply);
      } else {
        this.evaluationResults.set(reply.resultID, reply);
        if (this.evaluationResults.size > 32) {
          this.evaluationResults.delete(this.evaluationResults.keys().next().value);
        }
      }
      return;
    }
    if (UNSOLICITED_EVENTS.has(reply.type)) {
      this.events.push(reply);
      return;
    }
    if (reply.testConnectionPrefix !== undefined) {
      this.greeting = reply;
      return;
    }
    if (reply.from === undefined) return;
    const waiter = this.active.get(reply.from);
    if (!waiter) return;
    this.active.delete(reply.from);
    waiter.reply(reply);
  }

  fail(error) {
    if (this.failure) return;
    this.failure = error instanceof Error ? error : new Error(String(error));
    for (const [target, waiter] of this.active) {
      this.active.delete(target);
      waiter.fail(this.failure);
    }
    for (const [resultID, waiter] of this.evaluations) {
      this.evaluations.delete(resultID);
      waiter.fail(this.failure);
    }
  }

  request(target, type, extra = {}, timeout = 20_000) {
    const previous = this.queues.get(target) ?? Promise.resolve();
    const run = previous.then(() => {
      if (this.failure) {
        throw new Error(`RDP connection unavailable: ${type} -> ${target} (${this.failure.message})`);
      }
      const message = { to: target, type, ...extra };
      const body = Buffer.from(JSON.stringify(message));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.active.delete(target);
          reject(new Error(`RDP timeout: ${type} -> ${target}`));
        }, timeout);
        this.active.set(target, {
          reply: (reply) => {
            clearTimeout(timer);
            if (reply.error) reject(new Error(`${type}: ${reply.message ?? reply.error}`));
            else resolve(reply);
          },
          fail: (error) => {
            clearTimeout(timer);
            reject(new Error(`${type} -> ${target}: ${error.message}`));
          },
        });
        try {
          this.socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
        } catch (error) {
          clearTimeout(timer);
          this.active.delete(target);
          reject(error);
        }
      });
    });
    const tail = run.then(
      () => {},
      () => {},
    );
    this.queues.set(target, tail);
    tail.then(() => {
      if (this.queues.get(target) === tail) this.queues.delete(target);
    });
    return run;
  }

  async root() {
    const reply = await this.request("root", "getRoot");
    if (!reply.addonsActor) await this.request("root", "listTabs");
    return reply;
  }

  async listTabs() {
    return (await this.request("root", "listTabs")).tabs ?? [];
  }

  async addons(timeout = 20_000) {
    return (await this.request("root", "listAddons", {}, timeout)).addons ?? [];
  }

  async targetFor(tabActor) {
    const reply = await this.request(tabActor, "getTarget");
    return reply.frame ?? null;
  }

  async navigate(tabActor, url, waitForLoad = true) {
    await this.request(tabActor, "navigateTo", { url, waitForLoad }, 30_000);
  }

  /** Evaluates `script` in the tab's content console and returns its value. */
  async evaluate(tabActor, script, timeout = 20_000) {
    const target = await this.targetFor(tabActor);
    if (!target?.consoleActor) throw new Error("the tab has no console actor");
    const reply = await this.request(target.consoleActor, "evaluateJSAsync", { text: script }, timeout);
    if (reply.resultID === undefined) throw new Error("evaluateJSAsync returned no resultID");
    const settle = (message) => {
      if (message.exception) {
        throw new Error(`evaluation failed: ${message.exceptionMessage ?? JSON.stringify(message.exception)}`);
      }
      if (message.timeout) throw new Error(`evaluation timed out: ${script.slice(0, 80)}`);
      return message.result;
    };
    const early = this.evaluationResults.get(reply.resultID);
    if (early) {
      this.evaluationResults.delete(reply.resultID);
      return settle(early);
    }
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.evaluations.delete(reply.resultID);
        reject(new Error(`evaluation timed out: ${script.slice(0, 80)}`));
      }, timeout);
      this.evaluations.set(reply.resultID, {
        settle: (message) => {
          clearTimeout(timer);
          try {
            resolve(settle(message));
          } catch (error) {
            reject(error);
          }
        },
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  /** Evaluates a script that returns a JSON string and parses it. */
  async evaluateJson(tabActor, script, timeout) {
    const raw = await this.evaluate(tabActor, script, timeout);
    if (typeof raw !== "string") throw new Error(`expected a JSON string, got ${typeof raw}`);
    return JSON.parse(raw);
  }

  close() {
    this.fail(this.failure ?? new Error("the RDP connection was closed"));
    this.socket.destroy();
  }
}
