# Status

The single source of truth for where browser-cad stands. Updated at the end of
every milestone.

**Last updated:** 2026-12-15, after the five gaps AK asked to close before M5
(CI, browser tests, STEP + 3MF, mesh import with repair, printability) and the
hybrid workflow that followed.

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
- **Import a mesh from elsewhere** — Meshy, Tripo, a scan, anything that writes
  `.stl` or `.3mf` — with Open. It is repaired on the way in (coincident corners
  welded, zero-area and repeated triangles dropped, winding made consistent, an
  inside-out surface turned) and the sidebar says exactly what was done and what
  could not be fixed. `samples/broken-cube.stl` is there to demonstrate it. The
  format is worked out from the bytes, not the extension, and a 3MF's declared
  unit is honoured (D93).
- **Then work on that mesh in a script.** Press **Edit in a script** and the
  figure moves into the script lane with itself attached, opening on a script
  that already builds. `importMesh("figure.stl")` gives it back as a solid, so
  you can cut a flat base so it stands, drill a keychain hole, emboss a name, or
  add an exact plinth — exact geometry applied to a shape neither kernel made
  (D95). The starter script suggests all four, and a test runs every suggestion.
- **Export STL, 3MF or STEP**, picked beside the Export button. STL to print
  anywhere; 3MF to print with the units written down, which an STL cannot say;
  STEP to open the part in other CAD with its surfaces intact. STEP refuses a
  blended or imported mesh and says to use 3MF or STL — it stores exact surfaces,
  and a mesh has none (D92).
- **See whether the A1 can actually make it.** A panel under the sidebar checks
  six things on every build and states the number that decided each: bed fit,
  the thinnest wall (measured by ray casting, against the 0.8 mm two passes of a
  0.4 mm nozzle need), overhangs past 45°, how much touches the bed, whether it
  is far taller than it is wide, and roughly how much PLA it will take. Nothing
  there blocks anything — they are things worth knowing before a four-hour print,
  not rules (D94).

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
npm run test:browser
```

`npm test` is the unit and geometry suite. `npm run test:browser` builds the app
and drives it in a real Chromium — it serves `dist` on port 4173, so it never
touches your dev server on 5173. The first run downloads a browser:

```powershell
npx playwright install chromium
```

Both run on every push, in GitHub Actions.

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

Then **M6** — printing and product: splitting a part for the bed, named
projects, undo. 3MF came forward into the gap-closing work. The adversarial
review of the AI and sandbox runs before M6. See D77.

## Open issues

- **Still unresolved: AK saw the sidebar showing "1. Box" beside a lofted sole, twice,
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
- **An imported mesh cannot be combined with *library shapes*** — only used in a
  script, where `importMesh` gives it to the full API. The item lane builds in
  exact geometry throughout and would have to work in bodies to take one.
- **Holes in an imported mesh are reported, not filled.** The repair counts the
  edges with only one triangle on them and Manifold then refuses the mesh, so a
  holed import is a refusal naming the report rather than a part that looks fine
  and slices into nonsense. Filling them means deciding what shape the missing
  surface was (D93).
- **A large import makes a large design file.** The payload is uncompressed
  base64, because compressing it would make the whole build path asynchronous;
  a very large mesh will not fit in `localStorage`, and autosave says so and
  points at Save (D93).
- **The thin-wall check is a ray cast, not a medial axis.** It measures from
  each sampled triangle inwards along its own normal, which is right for a wall,
  a web or a pin and will under-report inside a sharp internal corner. At most
  4,000 rays, and 6 mm is as far as it looks (D94).
- **The AI feature does not work in a static build**, by design (D59).
- ~~**No browser-driven test.**~~ Closed: 20 Playwright tests drive the built
  app in Chromium, and one of them counts the part's own pixels in the viewport
  (D91).

## Verified vs assumed

- **Verified by machine, on every run:** `npm test` (975 tests, 38 files),
  `npm run build`, and `npm run test:browser` (20 tests) all pass, and all three
  run in CI on every push. Every fillet, chamfer, shell and primitive volume is
  checked against closed-form arithmetic. A converted design is built both ways
  and compared. The hardened realm is proved not to break OpenCascade. All three
  benchmark samples are built and measured against their bars.
- **Verified in a real browser**, which is new and closed the largest gap this
  file carried: the app boots and draws, the sidebar matches the design on
  screen after opening a `.js` file, a refusal reads as a refusal, every export
  format writes a file whose bytes are checked, a broken STL is imported and
  repaired, a mesh goes into a script and has a hole cut through it and is
  exported, a saved design with a mesh in it survives a reload, and the
  printability panel reports on the part in front of it. Two of those tests
  decode the viewport's own pixels and count the part's grey, so **a blended
  mesh part drawn by three.js is now verified rather than assumed** — that
  assumption had been carried since M3.
- **Verified against real descriptions:** four live parts (a name tag, a
  broom-handle bracket, a bowl, a hexagonal pen pot), three freeform ones (a
  size 9 shoe sole, a cartoon duck, a curved door handle), three organic ones (a
  cartoon cat, a pebble paperweight, a toy duck), and three characters generated
  twice over — against the M4 commit and again after the character work — where
  parameters went from 1–2 to 6–7 and the review round revised the cat and the
  owl while leaving the rabbit alone.
- **Found by the new tests, not by reasoning:** the app was killing its own
  kernel mid-build on `samples/shoe-sole.js`, because 30 s was under what one of
  the three benchmarks actually costs (D90). A refused *export* was reported as
  an unbuildable *design*, leaving the Export button dead when the fix was to
  pick another format (D92). An imported mesh was left wherever its file put it,
  so cutting a hole at the origin drilled its corner (D95). And the starter
  script's own base-cut example left a disc floating under the part — valid,
  buildable, and two pieces on the bed (D95).
- **Still assumed:** the parts of the UI nobody has watched. The parameter
  boxes, the help panel, Generate writing a script into the page, and the
  three.js snapshot path the AI review uses in the browser — `ui/snapshot.ts`
  has a Node counterpart that is tested, but the browser one is exercised only
  by the same code paths. The Attach mesh button's file dialog is driven in
  tests through a different input than the one a person clicks, because a real
  file dialog cannot be opened by a test.
