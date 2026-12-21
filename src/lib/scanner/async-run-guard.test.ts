import { describe, expect, it, vi } from "vitest";
import { createAsyncRunGuard } from "./async-run-guard";

describe("async run guard", () => {
  it("skips a second monitor tick while the first execution is active", async () => {
    const guard = createAsyncRunGuard();
    let release!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));

    const first = guard(task);
    const second = await guard(task);

    expect(second).toBeUndefined();
    expect(task).toHaveBeenCalledTimes(1);

    release();
    await first;
  });

  it("allows a later monitor tick after the active execution finishes", async () => {
    const guard = createAsyncRunGuard();
    const task = vi.fn(async () => "processed");

    await expect(guard(task)).resolves.toBe("processed");
    await expect(guard(task)).resolves.toBe("processed");
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("releases the guard after a failed execution", async () => {
    const guard = createAsyncRunGuard();
    await expect(guard(async () => { throw new Error("monitor failed"); })).rejects.toThrow("monitor failed");
    await expect(guard(async () => "retry")).resolves.toBe("retry");
  });
});
