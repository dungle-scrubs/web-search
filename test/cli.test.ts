import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { run } from "../src/cli.js";
import { page, token } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function cli(args: string[], entry = resolve("dist/cli.js")) {
  return spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf8",
    env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "web-search-cli-")) },
  });
}
it("runs built help through a symlink", () => {
  const link = join(mkdtempSync(join(tmpdir(), "web-search-bin-")), "web-search");
  symlinkSync(resolve("dist/cli.js"), link);
  const processResult = cli(["--help"], link);
  expect(processResult.status).toBe(0);
  expect(processResult.stdout).toContain("Exit codes:");
});
it.each([
  [],
  ["-f", "bad"],
  ["--unknown"],
  ["--query"],
  ["--count", "2x", "query"],
  ["usage", "extra"],
  ["-q", "a", "b"],
])("rejects malformed arguments %j", (...args) => {
  const result = cli(args);
  expect(result.status).toBe(2);
  expect(result.stderr).not.toBe("");
  expect(result.stdout).toBe("");
});
it("prints the version and both usage formats", () => {
  expect(cli(["--version"])).toMatchObject({
    status: 0,
    stdout: expect.stringMatching(/^\d+\./),
  });
  expect(cli(["usage"]).stdout).toContain("Remaining");
  expect(JSON.parse(cli(["usage", "--json"]).stdout).providers).toHaveLength(6);
});
it.each([
  ["node", "lts"],
  ["-q", "node lts"],
])("prints only JSON for %s", async (...args) => {
  vi.stubEnv("XDG_STATE_HOME", mkdtempSync(join(tmpdir(), "web-search-test-")));
  vi.stubEnv("KEENABLE_API_KEY", token);
  const fetch = vi.fn(async () => Response.json({ results: [page] }));
  vi.stubGlobal("fetch", fetch);
  const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  expect(await run(args)).toBe(0);
  expect(String(out.mock.calls[0]?.[0])).toContain('"provider": "keenable"');
  expect(String(out.mock.calls[0]?.[0])).not.toContain(token);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.keenable.ai/v1/search",
    expect.objectContaining({ body: expect.stringContaining("node lts") }),
  );
});
it("returns 1 without exposing network errors", async () => {
  vi.stubEnv("XDG_STATE_HOME", mkdtempSync(join(tmpdir(), "web-search-test-")));
  vi.stubEnv("KEENABLE_API_KEY", token);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(token)));
  const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  expect(await run(["node"])).toBe(1);
  expect(err.mock.calls[0]?.[0]).toMatch(/^Search unavailable/);
  expect(err.mock.calls[0]?.[0]).not.toContain(token);
});
