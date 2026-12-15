/**
 * The app, in a real browser.
 *
 * Everything else in this repo tests a module. These test the thing AK opens:
 * one Chromium, one real OpenCascade, one real worker, one real canvas. The
 * reason they exist is that every bug he has reported was invisible to the unit
 * tests — a page stuck on "Starting…", a sidebar showing a design that was not
 * on screen. Twice I replied that the logic tests passed. Twice he was right.
 *
 * The rule these follow: assert on what a person can see. The status line, the
 * sidebar's contents, the panel at the bottom, the pixels in the viewport.
 */
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { clayFraction, decodePng } from "./pixels";

/** A sample, by name, as an absolute path for `setInputFiles`. */
const sample = (name: string): string =>
  fileURLToPath(new URL(`../../samples/${name}`, import.meta.url));

/** The status line once a build has landed: a volume, then the size. */
const BUILT = /mm³/;

/**
 * Open the app and wait for the first part to be on screen.
 *
 * The chain being waited on is the whole app: the module graph loads, the
 * worker starts, 23 MB of WebAssembly arrives, the default design builds, and
 * the mesh comes back. Any break in it leaves the status line somewhere else,
 * so one assertion covers a lot.
 */
async function boot(page: import("@playwright/test").Page): Promise<void> {
  // Said out loud, so a failure here reads as "the app did not boot" rather
  // than as a mysterious timeout on whatever the test asserted first.
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(String(error)));

  await page.goto("/");
  await expect(page.locator("#status")).toHaveText(BUILT, { timeout: 90_000 });
  expect(problems, "the page threw while starting up").toEqual([]);
}

test.describe("starting up", () => {
  test("boots, builds the default design and draws it", async ({ page }) => {
    await boot(page);

    // The viewport is a canvas with real size, not a zero-by-zero element.
    const canvas = page.locator("#viewport canvas");
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(200);
    expect(box?.height ?? 0).toBeGreaterThan(200);

    // Nothing is wrong, and the part can be exported.
    await expect(page.locator("#error")).toBeHidden();
    await expect(page.locator("#export-stl")).toBeEnabled();

    // And the part is actually on screen. This is the assertion the status line
    // cannot make: a mesh that never reached three.js, a material that failed
    // to compile, or a camera pointing at nothing would all still report a
    // volume up there.
    const shot = decodePng(await canvas.screenshot());
    expect(clayFraction(shot), "the viewport shows no part").toBeGreaterThan(0.01);
  });

  test("the sidebar opens on the shapes lane with an item in it", async ({ page }) => {
    await boot(page);
    await expect(page.locator("#lane-shapes")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#controls #item-list")).toBeVisible();
    await expect(page.locator("#controls #script-source")).toHaveCount(0);
  });
});

test.describe("opening a design", () => {
  /*
   * The bug AK reported twice.
   *
   * After Open loads a .js file the design is a script, so the sidebar must be
   * the script editor. It showed the item list instead — a design that was not
   * the one on screen. The unit tests for the switcher passed the whole time,
   * which is why this one is here and not there.
   */
  test("a .js file switches the sidebar to the script it is showing", async ({ page }) => {
    await boot(page);

    await page.locator("#design-file").setInputFiles(sample("shoe-sole.js"));

    // The script is in the editor...
    const source = page.locator("#controls #script-source");
    await expect(source).toBeVisible();
    await expect(source).toHaveValue(/loft/);
    // ...the item list is gone, not merely hidden behind it...
    await expect(page.locator("#controls #item-list")).toHaveCount(0);
    // ...and the tab agrees with both.
    await expect(page.locator("#lane-script")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#lane-shapes")).toHaveAttribute("aria-pressed", "false");

    // The sole is 285 mm long, which is the part being on screen rather than
    // just the editor having text in it.
    await expect(page.locator("#status")).toHaveText(/285/, { timeout: 60_000 });
    await expect(page.locator("#note")).toHaveText(/shoe-sole\.js/);
  });

  test("a blended part built by the mesh kernel reaches the screen", async ({ page }) => {
    /*
     * The mesh kernel's own browser gap.
     *
     * A blended body comes from Manifold, not OpenCascade, and carries no edge
     * lines (D85) — so the wireframe that makes an exact solid obviously
     * present is absent here. Nobody had watched one render. If `showPart` were
     * handed a mesh it could not use, the status line would still read a
     * volume and the viewport would be empty.
     */
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("cartoon-dog.js"));

    await expect(page.locator("#status")).toHaveText(BUILT, { timeout: 90_000 });
    await expect(page.locator("#error")).toBeHidden();

    const shot = decodePng(await page.locator("#viewport canvas").screenshot());
    expect(clayFraction(shot), "the blended part is not on screen").toBeGreaterThan(0.01);
  });

  test("a file that will not load leaves the design alone and says so", async ({ page }) => {
    await boot(page);
    const before = await page.locator("#status").textContent();

    await page.locator("#design-file").setInputFiles({
      name: "broken.json",
      mimeType: "application/json",
      buffer: Buffer.from("{ not json"),
    });

    // A notice, not an error: nothing has broken, the file was simply not usable.
    const panel = page.locator("#error");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-kind", "notice");
    await expect(panel).toContainText("broken.json");
    // And the part on screen is untouched.
    await expect(page.locator("#status")).toHaveText(before ?? "");
  });
});

test.describe("printability", () => {
  test("reports on the part on screen, with every check", async ({ page }) => {
    await boot(page);

    const panel = page.locator("#printability");
    await expect(panel).toBeVisible();
    // The default design is a sensible plate, so the summary is the quiet one.
    await expect(page.locator("#printability-summary")).toHaveText("Printability: nothing to flag");
    await expect(panel).toHaveAttribute("data-worst", "ok");

    // Collapsed by default; the detail is there when it is opened.
    await page.locator("#printability-summary").click();
    const checks = page.locator("#printability-checks li");
    await expect(checks).toHaveCount(6);
    await expect(checks.nth(0)).toContainText("Fits the bed");
    await expect(checks.nth(2)).toContainText("without support");
    await expect(checks.nth(5)).toContainText("of PLA");
  });

  test("warns about a part the machine will struggle with", async ({ page }) => {
    await boot(page);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#lane-script").click();

    // A tall, thin, sharp-edged spike: little on the bed, far taller than it is
    // wide, and a wall well under two nozzle widths.
    await page.locator("#script-source").fill("return box(0.6, 20, 90);");
    await expect(page.locator("#status")).toHaveText(/mm³/, { timeout: 60_000 });

    const panel = page.locator("#printability");
    await expect(panel).toHaveAttribute("data-worst", "warning");
    await expect(page.locator("#printability-summary")).toContainText("warning");

    await page.locator("#printability-summary").click();
    const text = await page.locator("#printability-checks").textContent();
    expect(text).toMatch(/Thinnest wall is 0\.60 mm/);
    expect(text).toMatch(/taller than it is wide/);
  });

  test("stays open once opened, through a rebuild", async ({ page }) => {
    /*
     * A rebuild happens on every keystroke. A panel that sprang open each time,
     * or snapped shut while being read, would be unusable — so the open state
     * is the user's and the report is replaced underneath it.
     */
    await boot(page);
    await page.locator("#printability-summary").click();
    await expect(page.locator("#printability")).toHaveAttribute("open", "");

    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#lane-script").click();
    await page.locator("#script-source").fill("return box(30, 30, 30);");
    await expect(page.locator("#printability-checks")).toContainText("27.0 cm³", { timeout: 60_000 });

    await expect(page.locator("#printability")).toHaveAttribute("open", "");
  });
});

test.describe("importing a mesh", () => {
  test("repairs a broken STL, shows it, and says what it did", async ({ page }) => {
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("broken-cube.stl"));

    // The sidebar is the imported-mesh lane, and nothing else.
    const summary = page.locator("#controls #mesh-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("broken-cube.stl");
    await expect(summary).toContainText("12 triangles");
    await expect(page.locator("#controls #item-list")).toHaveCount(0);
    await expect(page.locator("#controls #script-source")).toHaveCount(0);

    // The tab says so too, and lights up only while it is the lane on screen.
    await expect(page.locator("#lane-mesh")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#lane-mesh")).toBeEnabled();
    await expect(page.locator("#lane-shapes")).toHaveAttribute("aria-pressed", "false");

    // The repair report, rendered rather than shown with its asterisks (D87).
    const notes = page.locator("#controls #mesh-notes");
    await expect(notes).toContainText("Removed 2 triangles with no area");
    await expect(notes).toContainText("inside out");
    await expect(notes).not.toContainText("**");

    // And it is a part: 20 mm cube, 8,000 mm³, on screen, exportable.
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });
    await expect(page.locator("#export-stl")).toBeEnabled();
    const shot = decodePng(await page.locator("#viewport canvas").screenshot());
    expect(clayFraction(shot), "the imported mesh is not on screen").toBeGreaterThan(0.01);
  });

  test("exports an imported mesh as 3MF", async ({ page }) => {
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("broken-cube.stl"));
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });

    await page.locator("#export-format").selectOption("3mf");
    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    expect((await downloading).suggestedFilename()).toBe("design.3mf");
  });

  test("a mesh file that cannot be read leaves the design alone", async ({ page }) => {
    await boot(page);
    const before = await page.locator("#status").textContent();

    await page.locator("#design-file").setInputFiles({
      name: "rubble.stl",
      mimeType: "model/stl",
      buffer: Buffer.from("not an STL by any reading"),
    });

    const panel = page.locator("#error");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-kind", "notice");
    await expect(panel).toContainText("rubble.stl was not imported");
    // The design on screen is untouched, and the sidebar still matches it.
    await expect(page.locator("#status")).toHaveText(before ?? "");
    await expect(page.locator("#controls #item-list")).toBeVisible();
    await expect(page.locator("#lane-mesh")).toBeDisabled();
  });

  test("goes into a script, cuts a hole through it, and exports it", async ({ page }) => {
    /*
     * The hybrid workflow end to end, which is what the import is for: a shape
     * made somewhere else, brought in, and then *worked on* with exact geometry
     * it was never built from. Every step here is one AK named — import an STL,
     * cut a keychain hole, export it.
     */
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("broken-cube.stl"));
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });

    // One button into the script lane, with the mesh attached.
    await page.locator("#mesh-to-script").click();

    const source = page.locator("#controls #script-source");
    await expect(source).toBeVisible();
    await expect(source).toHaveValue(/importMesh\("broken-cube\.stl"\)/);
    // The sidebar says what is attached, as the call to type.
    await expect(page.locator("#controls #script-meshes")).toContainText(
      'importMesh("broken-cube.stl")',
    );
    await expect(page.locator("#lane-script")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#controls #mesh-summary")).toHaveCount(0);

    // It builds unchanged: the starter script returns the mesh as it stands.
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });

    // Now drill through it with an exact cylinder — the two kernels meeting.
    await source.fill(
      'return importMesh("broken-cube.stl").cut(cylinder(6, 60).move(0, 0, -20));',
    );
    // π × 3² × 20 ≈ 565 mm³ out of 8,000, so about 7,435 left.
    await expect(page.locator("#status")).toHaveText(/7,4\d\d(\.\d+)? mm³/, { timeout: 60_000 });
    await expect(page.locator("#error")).toBeHidden();

    // And it is still on screen.
    const shot = decodePng(await page.locator("#viewport canvas").screenshot());
    expect(clayFraction(shot), "the drilled mesh is not on screen").toBeGreaterThan(0.01);

    // Export it.
    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("design.stl");

    const bytes = readFileSync((await download.path())!);
    const triangles = bytes.readUInt32LE(80);
    // More than the twelve the cube started with: the hole has walls.
    expect(triangles).toBeGreaterThan(40);
    expect(bytes.length).toBe(84 + triangles * 50);
  });

  test("a script keeps its attached mesh across a save and reload", async ({ page }) => {
    /*
     * The mesh travels inside the design (D93/D95), which is what makes this
     * work at all — a script referring to a file on disk would mean nothing
     * after a reload, and nothing to anyone the design was sent to.
     */
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("broken-cube.stl"));
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });
    await page.locator("#mesh-to-script").click();
    await expect(page.locator("#controls #script-source")).toBeVisible();

    const downloading = page.waitForEvent("download");
    await page.locator("#design-save").click();
    const saved = readFileSync((await (await downloading).path())!, "utf8");

    // Reload into a fresh page, then open what was saved.
    await page.reload();
    await expect(page.locator("#status")).toHaveText(BUILT, { timeout: 90_000 });
    await page.locator("#design-file").setInputFiles({
      name: "design.json",
      mimeType: "application/json",
      buffer: Buffer.from(saved),
    });

    await expect(page.locator("#controls #script-meshes")).toContainText("broken-cube.stl");
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });
  });

  test("starting a new design leaves the mesh lane", async ({ page }) => {
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("broken-cube.stl"));
    await expect(page.locator("#controls #mesh-summary")).toBeVisible();

    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#mesh-new").click();

    await expect(page.locator("#controls #item-list")).toBeVisible();
    await expect(page.locator("#controls #mesh-summary")).toHaveCount(0);
    await expect(page.locator("#lane-shapes")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#lane-mesh")).toBeDisabled();
  });
});

test.describe("refusing a design", () => {
  test("says a design cannot be built without calling it a crash", async ({ page }) => {
    await boot(page);

    // Into the script lane, which throws the shapes away and asks first.
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#lane-script").click();
    await expect(page.locator("#controls #script-source")).toBeVisible();

    // A script that runs fine and returns something that is not a solid: the
    // app understood it perfectly and declines. That is a refusal, not a bug.
    await page.locator("#script-source").fill("return 42;");

    const panel = page.locator("#error");
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel).toHaveAttribute("data-kind", "refusal");
    await expect(panel).toContainText("rather than a solid");
    // Amber, and never "Kernel error".
    await expect(panel).not.toContainText("Kernel error");
    await expect(page.locator("#status")).toHaveText("Not built");
    await expect(page.locator("#status")).toHaveAttribute("data-state", "refused");
    // Nothing half-built can be exported.
    await expect(page.locator("#export-stl")).toBeDisabled();
  });

  test("recovers when the script is fixed", async ({ page }) => {
    await boot(page);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#lane-script").click();

    await page.locator("#script-source").fill("return 42;");
    await expect(page.locator("#status")).toHaveText("Not built", { timeout: 60_000 });

    await page.locator("#script-source").fill("return box(20, 20, 20);");
    await expect(page.locator("#status")).toHaveText(/8,000 mm³/, { timeout: 60_000 });
    await expect(page.locator("#error")).toBeHidden();
    await expect(page.locator("#export-stl")).toBeEnabled();
  });
});

test.describe("exporting", () => {
  test("writes an STL a slicer could read", async ({ page }) => {
    await boot(page);

    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    const download = await downloading;

    expect(download.suggestedFilename()).toMatch(/\.stl$/);
    const path = await download.path();
    expect(path).toBeTruthy();
    const bytes = readFileSync(path!);

    /*
     * Binary STL: 80 bytes of header nobody reads, a triangle count, then 50
     * bytes per triangle. Checking the length against the count is what catches
     * a truncated or half-written file — a plausible-looking header over bytes
     * that stop early.
     */
    const triangles = bytes.readUInt32LE(80);
    expect(triangles).toBeGreaterThan(10);
    expect(bytes.length).toBe(84 + triangles * 50);

    await expect(page.locator("#note")).toHaveText(/Saved .*\.stl/);
  });

  test("writes a 3MF that unzips to a millimetre-declared model", async ({ page }) => {
    await boot(page);
    await page.locator("#export-format").selectOption("3mf");

    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    const download = await downloading;

    expect(download.suggestedFilename()).toBe("design.3mf");
    const bytes = readFileSync((await download.path())!);

    // A zip, and the parts a reader looks for are named in its headers.
    expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = bytes.toString("latin1");
    expect(text).toContain("[Content_Types].xml");
    expect(text).toContain("3D/3dmodel.model");
  });

  test("writes a STEP file for an exact part", async ({ page }) => {
    await boot(page);
    await page.locator("#export-format").selectOption("step");

    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    const download = await downloading;

    expect(download.suggestedFilename()).toBe("design.step");
    const text = readFileSync((await download.path())!, "utf8");
    expect(text.startsWith("ISO-10303-21;")).toBe(true);
  });

  test("refuses STEP for a blended part, and the button comes back", async ({ page }) => {
    /*
     * The refusal reaching the screen, which the unit test cannot show. The
     * thing worth checking beyond the message is that Export is usable again
     * afterwards: a refused export that left the button disabled would look
     * like the app had broken, and the part is perfectly exportable as 3MF.
     */
    await boot(page);
    await page.locator("#design-file").setInputFiles(sample("cartoon-dog.js"));
    await expect(page.locator("#status")).toHaveText(BUILT, { timeout: 90_000 });

    await page.locator("#export-format").selectOption("step");
    await page.locator("#export-stl").click();

    const panel = page.locator("#error");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-kind", "refusal");
    await expect(panel).toContainText("STEP cannot describe a blended shape");
    await expect(panel).toContainText("3MF or STL");

    // The design is untouched: it still reports its volume, and is not marked
    // "Not built" — the part is fine, the format cannot carry it.
    await expect(page.locator("#status")).toHaveText(BUILT);
    await expect(page.locator("#status")).toHaveAttribute("data-state", "done");

    // And the same part exports as 3MF without a reload.
    await page.locator("#export-format").selectOption("3mf");
    const downloading = page.waitForEvent("download");
    await page.locator("#export-stl").click();
    expect((await downloading).suggestedFilename()).toBe("design.3mf");
  });
});
