import { test, expect } from "@playwright/test";
import { fixtureHarness, eventually } from "./harness.ts";
import { summarizeHealth } from "../../src/runtime-health.ts";

test("local Chromium lifecycle: identity, idle stream, sends, draft safety and reconnects", async ({ page }, testInfo) => {
  const harness = await fixtureHarness(page);
  const start = Date.now();
  let expectedClicks = 0;
  try {
    console.info("[fixture] identity/reload");
    await harness.load({ ...harness.identity, buildId: "ffffffffffffffff" });
    expect(summarizeHealth(await harness.client().health(), harness.identity).action).toContain("Reload the Messenger tab");
    await harness.load();
    expect(summarizeHealth(await harness.client().health(), harness.identity).warning).toBe(false);
    console.info("[fixture] idle subscriptions");
    const closeFirst = harness.subscribe(); harness.subscribe();
    // Real idle socket > default HTTP timeout and first heartbeat. No mocked clock.
    await page.waitForTimeout(17_000);
    expect(harness.metrics.unexpectedStreamEnds).toBe(0);

    console.info("[fixture] consecutive/identical sends");
    for (const text of ["synthetic first", "intended duplicate", "intended duplicate"]) {
      expect((await harness.send(text)).status).toBe("confirmed"); expectedClicks++;
      await page.waitForTimeout(200); // temporary ID has upgraded to final ID
    }
    await eventually(() => harness.records.size === 3);
    expect(harness.metrics.newLogicalMessages).toBe(3);
    expect(await page.evaluate(() => (window as any).fixtureClicks)).toBe(expectedClicks);
    expect(await page.evaluate(() => (window as any).fixtureInputs)).toBe(expectedClicks);

    console.info("[fixture] draft and timer safety");
    await page.evaluate(() => { document.querySelector('#editor')!.textContent = "preserve synthetic draft"; });
    expect((await harness.send("must not overwrite")).status).toBe("failed");
    expect(await page.locator('#editor').textContent()).toBe("preserve synthetic draft");
    expect(await page.evaluate(() => (window as any).fixtureClicks)).toBe(expectedClicks);
    await page.evaluate(() => { document.querySelector('#editor')!.innerHTML = "<p><br></p>"; (window as any).fixtureDelay = 600; });
    expect((await harness.send("simulated background timer")).status).toBe("confirmed"); expectedClicks++;
    await page.evaluate(() => { (window as any).fixtureDelay = 0; });

    console.info("[fixture] close one subscriber");
    await closeFirst(); // another subscriber and native observation must survive
    await page.evaluate(() => { (window as any).addFixtureMessage("synthetic incoming", false, "fixture-peer-1"); });
    await eventually(async () => (await harness.client().messages("t1")).some(message => message.id.includes("fixture-peer-1")));
    const knownMessages = (await harness.client().messages("t1")).length;
    console.info("[fixture] reconnect native");
    await harness.reconnectNative();
    expect((await harness.client().messages("t1")).length).toBe(knownMessages);
    expect(await page.evaluate(() => (window as any).fixtureClicks)).toBe(expectedClicks);

    console.info("[fixture] restart daemon");
    await harness.restartDaemon();
    harness.subscribe();
    await eventually(async () => (await harness.client().messages("t1")).length === knownMessages);
    expect(await page.evaluate(() => (window as any).fixtureClicks)).toBe(expectedClicks);
    expect(await harness.client().approvals()).toEqual([]);

    const soakSeconds = Number(process.env.FBTERM_SOAK_SECONDS || 0);
    const until = Date.now() + soakSeconds * 1000;
    let round = 0;
    while (Date.now() < until) {
      expect((await harness.send(`synthetic soak ${++round}`)).status).toBe("confirmed"); expectedClicks++;
      await page.waitForTimeout(1000);
      expect(harness.metrics.unexpectedStreamEnds).toBe(0);
    }
    expect(await page.evaluate(() => (window as any).fixtureClicks)).toBe(expectedClicks);
    expect(harness.metrics.unexpectedStreamEnds).toBe(0);
    await testInfo.attach("lifecycle-metadata", { contentType: "application/json", body: Buffer.from(JSON.stringify({
      build: harness.identity, elapsedSeconds: Math.round((Date.now() - start) / 1000), requestedSoakSeconds: soakSeconds,
      expectedClicks, observedClicks: await page.evaluate(() => (window as any).fixtureClicks), ...harness.metrics,
      environment: "headless local Chromium fixture; simulated worker/native transport; real daemon and HTTP/SSE; no real account",
      simulatedTimerDelayMs: 600, realMessengerVerified: false,
    })) });
  } finally { console.info("[fixture] cleanup"); await harness.close(); console.info("[fixture] cleanup complete"); }
});
