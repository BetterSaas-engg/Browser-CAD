# Status

The single source of truth for where browser-cad stands. Updated at the end of
every milestone.

**Last updated:** 2026-12-15, M4 plus the character follow-up AK asked for.

---

## What works

You can, start to finish, on your own machine:

- **Build a part two ways.** A switch at the top of the sidebar picks the lane:
  - **Shapes** — stack items from a library of nine (box, cylinder, sphere,
    cone, triangular prism, hex prism, plate with hole, text, imported SVG
    outline), each added to or cut from the ones before it, placed by X/Y/Z and
    a rotation about Z.
  - **Script** — write JavaScript against a curated geometry API. Sketches
    (rectangles, circles, polygons, polylines, arcs, **smooth curves through
    points**, text), extrude with taper or twist, revolve, **loft through many
    sections along any axis**, booleans, **fillet, chamfer, shell**, mirror,
    rotation about any axis, and linear and circular patterns. Pressing
    **Script** converts your existing shapes into the script that builds the
    same part, so you start from something that works.
- **Build freeform shapes** — a shoe last, a hull, a handle — by skinning a
  solid through cross-sections, each one placed, scaled and turned
  independently. Offsetting a section within its own plane is what makes a shape
  asymmetric, which is the difference between a last and a lozenge.
- **Build organic shapes** — an animal, a toy, a grip — with `blob`, which
  combines balls, rods, blocks and rings by *blending* their surfaces into each
  other. A leg meets a body in a smooth swell rather than a crease, which no
  amount of filleting can produce. Any part can be cut away instead of added,
  and a blended cut dishes a surface rather than drilling it. The two kernels
  mix freely: a blended figure can be cut with an exact block, and the result
  exports like anything else (D85).
- **Describe a part in words** and have Claude write the script
  (`npm run dev` only — the API key lives in the dev server). It is tried in the
  kernel before it is applied, and if it does not build, the reason goes back for
  one retry. Your current design is never replaced by something broken.
- **Claude then looks at what it made.** Three views are rendered and sent back
  with your description for one round of "does this read as what was asked?".
  It either approves it or sends a correction, and every failure path keeps the
  script that is known to build (D88). The AI bar shows what the generation
  cost, counted from the API's own token figures — about 6–10¢ with the round,
  against 1.6¢ without.
- **Parameters.** A script's `param("width", 40, { min: 10, max: 200 })` becomes
  a box in the sidebar, so a generated design is adjustable without reading the
  code.
- **See it live**, centred on the grid and sitting on the bed whichever lane
  built it, with the volume and overall size in the header, and advice if
  the part is past the 256 mm bed. The advice is worked out from the part's real
  outline, not its bounding box, and names the angle to turn it to — a US 9 shoe
  sole needs 272 mm as a rectangle and only 223 mm as the shape it actually is,
  so it prints in one piece at about 45° (D78).
- **Save and open** designs as JSON — items or script — and pick up where you
  left off. Files written by the previous version are read and upgraded. Open
  also takes a plain `.js` file and reads it as a script, which is how the
  samples in `samples/` are kept.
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

**Port 5173 is yours.** If `npm run dev` reports the port is in use, something
has been left behind: find it with `netstat -ano | findstr :5173` and stop that
PID. Killing an `npm run dev` wrapper orphans the `vite.js` child, which keeps
the port.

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

| | What "good enough" means | now | M5 |
|---|---|---|---|
| **B1 shoe sole + upper**, US 9 | 285 ± 3 mm long, asymmetric, length/width/toe/heel as parameters | **met** | + drag to edit |
| **B2 cartoon animal** | recognisable, blended joins, stands, editable proportions | **met** | + drag to edit |
| **B3 ergonomic grip** | 100–110 mm circumference, curved axis, finger scallops | **met** | — |

**All three are tests, not judgements.** `samples/shoe-sole.js`,
`samples/cartoon-dog.js` and `samples/hand-grip.js` are built by
`src/benchmarks.kernel.test.ts` through the real kernels on every run, and every
clause of their bars is asserted: the dimensions, the sole's asymmetry measured
across the arch, the dog's four contact patches counted on the bed, the
smoothness measured as surface deviation, the soundness, the parameters actually
changing the part, the build time, and whether each goes on the bed. A benchmark
that is a test cannot quietly stop being met.

Open any of them with the **Open** button to try it.

Two clauses of B2's bar were corrected while writing its test, because they
measured the wrong thing: facet *size* rather than surface deviation, and
"prints without support under the body", which no four-legged animal can do.
See D86 — neither correction loosens what B2 was for.

## What's next

**M5 — direct manipulation**, which is the "push and pull" ask: dragging a
part's control points in the viewport, with a live rebuild. The subdivision
control cage D77 planned for M4 moved here, where the dragging is — a cage with
nothing to drag it by would have been half a feature in each milestone.

Then **M6** — printing and product: 3MF, splitting a part for the bed, named
projects, undo. The adversarial review of the AI and sandbox runs before M6.
See D77.

## Open issues

- **Unresolved: AK saw the sidebar showing "1. Box" beside a lofted sole, twice,
  the second time after the fix in D82.** I have not reproduced it. The dev
  server was confirmed to be serving the current code, `dist/` was current, only
  one server was listening, and a real-DOM test of the exact path passes — and
  two independent mechanisms clear the sidebar, both of which would have to fail.
  So the app now checks itself: after every mount it asks the DOM whether the
  sidebar really holds the lane it thinks it mounted, and a disagreement is a
  visible error naming the element, with a console breadcrumb for each lane
  change (D84). If it happens again there will be something specific to go on.

- **No sweep along a path.** A loft through stations placed along a curve does
  the same job with more control — it is how the grip's curved axis is built —
  so there has been no need for it (D79).
- **A blended shape cannot be filleted, chamfered or shelled.** Those need
  exact surfaces and a mesh has none; the app says so and points at blending
  instead (D85). Blending two *separately built* solids is also not possible —
  the parts have to be lumps in one `blob`.
- **No subdivision surface with a control cage.** Moved to M5 with the dragging
  (D77 had it in M4).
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

- **Verified:** `npm test` (842 tests, 27 files) and `npm run build` pass. Every
  fillet, chamfer, shell and primitive volume is checked against closed-form
  arithmetic. A converted design is built both ways and compared. The hardened
  realm is proved not to break OpenCascade. Four live descriptions were designed
  end to end through the real API and built in the real kernel — a name tag, a
  broom-handle bracket, a bowl and a hexagonal pen pot — all on the first
  attempt. The dev server serves the page and every module.
  All three benchmark samples are built and measured against their bars on every
  test run. Three freeform descriptions — a size 9 shoe sole, a cartoon duck, a
  curved door handle — went through the real API and the real kernel and all
  built, each reaching for `loft` along X unprompted.
  Three organic descriptions — a cartoon cat, a pebble paperweight and a toy
  duck — went through the real API and both real kernels and all built first
  time, the cat and duck reaching for `blob` and the pebble sensibly staying
  exact.
  Three characters — a cat, a rabbit and an owl — were generated against the M4
  commit and again after this work, through the real API and both real kernels:
  parameters went from 1–2 to 6–7, tapered parts from none to 1–5 cones each,
  and the review round revised the cat and the owl while leaving the rabbit
  alone. The renders it judged are real PNGs, checked by a test.
- **Assumed:** the behaviour of the browser UI itself. AK confirmed the script
  lane, a fillet, a shell, the refusal message, the bed warning and the shoe
  sample by hand — and found two bugs there that no test had caught, which is
  why the lane switching is now a tested module of its own (D82). **Nobody has yet seen a blended mesh
  part drawn in the viewport, nor the three.js snapshot path** — the Node
  rasteriser is what the comparison above used, and `ui/snapshot.ts` is its
  browser counterpart, exercised only by the same code paths**: the mesh, its normals
  and its empty edge buffer are all exercised by tests, but three.js has not
  been asked to draw one in a browser. The parameter boxes, the help panel and
  Generate writing a script into the page are also still unwatched.
