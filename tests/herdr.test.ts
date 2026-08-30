import { describe, expect, it } from "bun:test";
import { isHerdrAvailable, listTabs } from "../src/herdr.js";

describe("herdr environment & integration", () => {
  it("detects when running inside Herdr environment", () => {
    // We are currently running with HERDR_ENV=1 and HERDR_WORKSPACE_ID set
    expect(isHerdrAvailable()).toBe(true);
  });

  it("lists active tabs when running in Herdr", async () => {
    const tabs = await listTabs();
    expect(Array.isArray(tabs)).toBe(true);
    expect(tabs.length).toBeGreaterThan(0);
    const currentTab = tabs.find((t) => t.tab_id === process.env.HERDR_TAB_ID);
    expect(currentTab).toBeDefined();
  });
});
