# Status

The single source of truth for where browser-cad stands. Updated at the end of
every milestone.

**Last updated:** 2026-12-14, end of M1.

---

## What works

You can, start to finish, on your own machine:

- **Model** by stacking shapes from a library of nine — box, cylinder, sphere,
  cone/frustum, triangular prism, hexagonal prism, plate with hole, text, and an
  imported SVG outline. Each item is added to or cut from the ones before it.
- **Place** each item by X / Y / Z and a rotation about Z. The finished part is
  re-seated so its underside sits on z = 0, ready for the bed.
- **See it live** in a 3D viewport, with the volume and the overall size in the
  header. The camera stays where you put it; **Fit view** re-frames on demand.
- **Write text** in two bundled fonts, including ♥ and ★ as symbols inside a
  line.
- **Import an SVG** outline and extrude it, with a heart as the sample.
- **Save and open** designs as JSON, and pick up where you left off — every edit
  autosaves to the browser.
- **Export a binary STL** and slice it in Bambu Studio.
- **Describe a part in words** and have Claude write the design
  (`npm run dev` only — the API key lives in the dev server).

Everything the app builds is checked for validity *and* watertightness before it
is shown or exported, so a part that would not slice is refused rather than
quietly handed over.

## How to run it

PowerShell, one command per line:

```powershell
cd C:\projects\Browser-CAD
npm install
npm run dev
```

Then open the URL it prints (127.0.0.1:5173). For the AI feature, `.env.local`
must hold `ANTHROPIC_API_KEY=…`; the dev server reads it once at start-up, so
changing it means restarting.

Checks:

```powershell
npm test
npm run build
```

## What's next

**M2 — the script lane.** A design will be able to be a script, run in a
hardened sandbox inside the worker against a curated geometry API: arbitrary
sketches, extrude / revolve / loft / sweep, **fillets and chamfers**, shells,
patterns, mirrors. Claude writes that instead of JSON. This is the big jump in
what can be made.

Then: M3 an organic lane (mesh kernel, blended and bulbous shapes), M4 importing
and generating meshes, M5 product polish (named projects, undo, 3MF).

## Open issues

- **No fillets or chamfers.** The kernel supports both; nothing calls them yet.
  M2.
- **Rotation is about Z only.** A part cannot be laid on its side. M2.
- **No undo**, and one autosave slot. M5.
- **Export is STL only.** No 3MF, no STEP. M5.
- **The AI cannot use the Outline shape** (D61), and gets no retry when a design
  validates but fails to build (D62).
- **Nothing warns about thin walls or overhangs** — only about thin raised
  features and small text.
- **The AI feature does not work in a static build**, by design (D59). The page
  says so rather than failing obscurely.

## Verified vs assumed

- **Verified:** `npm test` (527 tests, 13 files) and `npm run build` pass. The
  Anthropic key in `.env.local` works, and `claude-sonnet-5-5` is a live model
  id — both checked with a real API call.
- **Assumed:** the visual side of the refusal/error distinction. The styling and
  the wiring are covered by unit tests and a type-checked build, but no
  browser-driven test opens the page and reads the panel.
