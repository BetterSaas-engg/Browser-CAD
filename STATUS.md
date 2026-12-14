# Status

The single source of truth for where browser-cad stands. Updated at the end of
every milestone.

**Last updated:** 2026-12-14, end of M2.

---

## What works

You can, start to finish, on your own machine:

- **Build a part two ways.** A switch at the top of the sidebar picks the lane:
  - **Shapes** — stack items from a library of nine (box, cylinder, sphere,
    cone, triangular prism, hex prism, plate with hole, text, imported SVG
    outline), each added to or cut from the ones before it, placed by X/Y/Z and
    a rotation about Z.
  - **Script** — write JavaScript against a curated geometry API. Sketches
    (rectangles, circles, polygons, polylines, arcs, text), extrude with taper
    or twist, revolve, loft, booleans, **fillet, chamfer, shell**, mirror,
    rotation about any axis, and linear and circular patterns. Pressing
    **Script** converts your existing shapes into the script that builds the
    same part, so you start from something that works.
- **Describe a part in words** and have Claude write the script
  (`npm run dev` only — the API key lives in the dev server). It is tried in the
  kernel before it is applied, and if it does not build, the reason goes back for
  one retry. Your current design is never replaced by something broken.
- **Parameters.** A script's `param("width", 40, { min: 10, max: 200 })` becomes
  a box in the sidebar, so a generated design is adjustable without reading the
  code.
- **See it live** with the volume and overall size in the header, and advice if
  the part is past the 256 mm bed. The advice is worked out from the part's real
  outline, not its bounding box, and names the angle to turn it to — a US 9 shoe
  sole needs 272 mm as a rectangle and only 223 mm as the shape it actually is,
  so it prints in one piece at about 45° (D78).
- **Save and open** designs as JSON — items or script — and pick up where you
  left off. Files written by the previous version are read and upgraded.
- **Export a binary STL** and slice it in Bambu Studio.

Everything built is checked for validity *and* watertightness before it is shown
or exported. Anything that cannot be built is refused in plain words, and a
crash is reported as a crash — they look different on purpose.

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

**If the page ever sits there doing nothing**, it will now say so within fifteen
seconds and tell you what to try. The usual cause is a dev server that
re-bundled while the tab was open — reload with Ctrl+F5.

Checks:

```powershell
npm test
npm run build
```

## The benchmarks

Since 2026-12-14 the goal includes freeform, non-symmetric shapes — a shoe —
with surfaces that stay editable and can eventually be pushed and pulled with
the mouse. Three things to actually make, each with a bar, are the yardstick for
everything from here (D76):

| | What "good enough" means | M2 | M3 | M4 | M5 |
|---|---|---|---|---|---|
| **B1 shoe sole + upper**, US 9 | 285 ± 3 mm long, asymmetric, length/width/toe/heel as parameters | ~25% | ~75% | ~85% | ~95% |
| **B2 cartoon animal** | recognisable, smoothly blended joins, editable proportions | ~15% | ~40% | ~85% | ~90% |
| **B3 ergonomic grip** | 100–110 mm circumference, curved axis, finger scallops | ~40% | ~85% | ~95% | ~95% |

Those are judgements, not measurements, and they are what reordered the plan.

## What's next

**M3 — freeform curves and lofting**, exact geometry. Smooth curves through
points, closed smooth sections, lofting through many independently-placed
sections along any axis, and a worked parametric shoe last. This is how lasts
and hulls have always been designed, it keeps everything parametric, and
OpenCascade is already a NURBS kernel underneath.

Then **M4** — the mesh lane: `manifold-3d`, Catmull–Clark subdivision from an
editable control cage, and SDF blending (which was going to be M3, and moved
because it is weak on the shoe). **M5** — dragging those control points in the
viewport. **M6** — printing and product: 3MF, splitting a part for the bed,
named projects, undo. The adversarial review of the AI and sandbox runs before
M6.

That is one milestone more than the original five. See D77.

## Open issues

- **No sweep along a path**, and no 3D path construction. Loft and revolve cover
  most of what sweep would.
- **A script cannot use an imported SVG outline.** Path data has no home in the
  script API, which is also why converting such a design to a script is refused.
- **`import()` is the known hole in the sandbox** — see D69. It needs a
  `script-src 'self'` CSP on the worker's response, which matters before this is
  ever hosted for anyone else. Not a risk while it runs only on this machine.
- **No undo**, and one autosave slot. M5.
- **Export is STL only.** No 3MF, no STEP. M5.
- **Nothing warns about thin walls or overhangs** — only about thin raised
  features and small text.
- **The AI feature does not work in a static build**, by design (D59).
- **No browser-driven test.** The markup and the app's element lookups are
  checked against each other, and every module is confirmed to compile and
  serve, but nothing clicks a button.

## Verified vs assumed

- **Verified:** `npm test` (685 tests, 20 files) and `npm run build` pass. Every
  fillet, chamfer, shell and primitive volume is checked against closed-form
  arithmetic. A converted design is built both ways and compared. The hardened
  realm is proved not to break OpenCascade. Four live descriptions were designed
  end to end through the real API and built in the real kernel — a name tag, a
  broom-handle bracket, a bowl and a hexagonal pen pot — all on the first
  attempt. The dev server serves the page and every module.
- **Assumed:** the behaviour of the browser UI itself. AK confirmed the script
  lane, a fillet, a shell, the refusal message and the bed warning by hand. The
  parameter boxes, the help panel, and Generate writing a script **into** the
  page have not been watched in a browser by anyone — only through the same code
  paths, driven by tests.
