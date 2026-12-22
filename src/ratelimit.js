export class TokenBucket {
  constructor(cap = 5, perSec = 1) {
    this.cap = cap;
    this.perSec = perSec;
    this.tokens = cap;
    this.updated = Date.now();
  }

  tryTake(now = Date.now()) {
    const elapsed = Math.max(0, now - this.updated) / 1000;
    this.tokens = Math.min(this.cap, this.tokens + elapsed * this.perSec);
    this.updated = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return { ok: true };
    }
    const need = (1 - this.tokens) / this.perSec;
    return { ok: false, waitMs: Math.ceil(need * 1000) + 50 };
  }

  async take() {
    for (;;) {
      const result = this.tryTake();
      if (result.ok) return;
      await new Promise((resolve) => setTimeout(resolve, result.waitMs));
    }
  }
}
