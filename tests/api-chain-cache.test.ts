import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedChain, type ChainReads } from "../apps/api/src/chain.ts";

function counter() {
  let balance = 0n;
  let reads = 0;
  const inner = {
    available: true,
    async balanceOf() {
      reads += 1;
      return balance.toString();
    },
    async getLoan() {
      reads += 1;
      return { paidCount: Number(balance) };
    },
  } as unknown as ChainReads;
  return { inner, set: (value: bigint) => (balance = value), reads: () => reads };
}

test("an expired balance read waits for the chain instead of answering stale", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const fake = counter();
  const chain = cachedChain(fake.inner, 10_000);
  assert.equal(await chain.balanceOf("0x1" as never, "0x2" as never), "0");
  fake.set(10_000n);
  // Inside the 3 s window the cached value is fine.
  assert.equal(await chain.balanceOf("0x1" as never, "0x2" as never), "0");
  t.mock.timers.tick(3_001);
  // After it, the faucet's post-write refetch must see the new balance.
  assert.equal(await chain.balanceOf("0x1" as never, "0x2" as never), "10000");
});

test("slow-moving reads keep stale-while-revalidate", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const fake = counter();
  const chain = cachedChain(fake.inner, 10_000);
  assert.deepEqual(await chain.getLoan("1"), { paidCount: 0 });
  fake.set(1n);
  t.mock.timers.tick(10_001);
  assert.deepEqual(await chain.getLoan("1"), { paidCount: 0 }, "answered from the last good value");
  assert.equal(chain.uncached, fake.inner);
});
