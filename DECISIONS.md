# Decisions

Format: what we decided, why, what we rejected, and how reversible it is.

## D1 — Browser-based static app, no cloud (2026-10-03)
- **Why:** CAD math runs on the user's machine. A static site needs no server and runs locally or on any free static host.
- **Rejected:** AWS/GCP backend (not needed until save, share, or accounts), and a Python desktop app (harder to share).
- **Reversibility:** High. Cloud can be added later for storage without touching the core.

## D2 — Geometry kernel: replicad (OpenCascade) (2026-10-03)
- **Why:** Exact curves and real fillets, which Fusion-style modeling needs. MIT licensed and actively released (1.1.0, Sep 2026). STL and STEP export.
- **Rejected:** Manifold (mesh-only, no exact fillets), raw opencascade.js (original is dormant), CADmium/truck (archived).
- **Cost:** About a 23 MB WebAssembly download, so the first load is slow. Acceptable for a personal local tool.
- **Reversibility:** Medium. Keep kernel calls behind our own module so it could be swapped.

## D3 — Sketch constraints via planegcs, later (2026-10-03)
- **Why:** FreeCAD's production solver, ported to WebAssembly, actively maintained.
- **Status:** Not in scope until the sketch bite.

## D4 — Stack: Vite + TypeScript + three.js, Vitest for tests (2026-10-03)
- **Why:** Vite gives a zero-config local dev server. TypeScript catches mistakes before runtime. three.js is the standard 3D viewport and is used by every reference project.
- **Trade-off:** TypeScript adds a little syntax to learn compared with plain JavaScript.
- **Reversibility:** High.

## D5 — Kernel runs in a Web Worker (2026-10-03)
- **Why:** OpenCascade is heavy. Running it off the main thread keeps the UI responsive, as replicad's docs recommend.

## D6 — Reference projects: read, never copy (2026-10-03)
- **Why:** JSketcher (constraints, feature history) and Chili3D (closest living implementation) are the best learning sources. Chili3D is AGPL, so copying its code would force our license.

## D7 — First bite: tracer bullet (2026-10-03)
- **Scope:** A hard-coded shape (box with a hole) built by replicad, shown in a three.js viewport, exported as STL, then sliced in Bambu Studio and printed on the A1.
- **Why:** Proves the whole pipeline end to end before building any real features.

## D8 — Build the part as a 2D profile, cut, then extrude (2026-10-03)
- **What:** `drawRectangle(40, 30).cut(drawCircle(5)).sketchOnPlane("XY").extrude(10)`.
- **Why:** The hole's position follows from the drawing itself, so the result does not depend on where replicad's 3D primitives sit relative to the origin. The 2D route is also what replicad's own docs use for plate-like parts.
- **Rejected:** `makeBaseBox(40,30,10).cut(makeCylinder(5,10))`. It exercises 3D booleans, which real modelling will need, but it relies on the primitives' default placement — if `makeBaseBox` is centred in Z and the cylinder is not, the hole silently becomes a pocket and the volume is wrong rather than an error.
- **Reversibility:** High. The shape lives in one function, `makeBoxWithHole` in `src/kernel/shapes.ts`.

## D9 — replicad-opencascadejs is LGPL-2.1-only (2026-10-03)
- **What:** Accepted as a dependency. replicad itself is MIT; its OpenCascade WASM build is LGPL-2.1-only.
- **Why:** CLAUDE.md permits LGPL when used as a library, which is how it is used here — consumed unmodified through its public API, not linked into our source.
- **Watch:** Modifying the OpenCascade build, rather than just calling it, would pull LGPL obligations onto that modified copy.

## D10 — TypeScript `strict` turned on (2026-10-03)
- **What:** Added `"strict": true` to the tsconfig that `create-vite` generated, which omits it.
- **Why:** D4 chose TypeScript to catch mistakes before runtime; without `strict`, null and `any` slip through and most of that value is lost.
- **Reversibility:** High, but gets more expensive the more code is written against it.

## D11 — Kernel and viewport meet at a plain mesh (2026-10-03)
- **What:** `PartMesh` in `src/mesh.ts` — four typed arrays (vertices, triangles, normals, edges) and nothing else. The kernel produces it; the viewport draws it. Neither imports the other.
- **Why:** Keeps D2's "swap the kernel later" option open, and lets the mesh buffers be transferred across the worker boundary instead of copied. It is also the only thing three.js actually needs.
- **Note:** Edges come from the kernel's own curve tessellation (`meshEdges`), not from three.js rediscovering them from the triangles, so a circular hole stays circular.
- **Reversibility:** High while the format stays this small.

## D12 — Viewport is Z up, matching the kernel (2026-10-03)
- **What:** The camera's up vector is Z and the grid is rotated into XY. three.js defaults to Y up.
- **Why:** The alternative is rotating the part on load, which would make every coordinate on screen disagree with the coordinates the kernel and any future STL export use.
- **Reversibility:** High now, low later — sketch planes and export orientation will both assume it.

## D13 — Camera clip planes are fitted to the part (2026-10-03)
- **What:** `near` and `far` are recomputed from the part's bounding sphere each time one is framed, rather than left at a fixed 0.1 to 10000.
- **Why:** The depth buffer's precision is spread across the near-to-far range. A 100,000:1 span leaves very little of it where the part actually is, which is how coplanar surfaces and overlaid lines start to flicker.
- **Watch:** `near` is the closest you can zoom. It is tied to part size, so a very small part keeps a correspondingly small `near`.

## D14 — STL export tolerance: 0.001 mm / 0.05 rad, binary (2026-10-03)
- **What:** `STL_EXPORT_OPTIONS` in `src/kernel/stl.ts`. Ten times finer than the 0.01 mm / 0.1 rad used for the viewport, and generated from the exact kernel solid rather than from the display mesh.
- **Why:** The display mesh only has to look round; these bytes are the part. At 0.001 mm the facets of the 5 mm hole sit about 1 µm inside the true cylinder, two orders of magnitude below what an A1 resolves through a 0.4 mm nozzle. Measured cost on this part: 1024 triangles, 50 KB, and a mesh volume 0.081 mm³ above exact (7.3e-4 %).
- **Why not finer:** The error is already far below both printer resolution and slicer arithmetic. Halving the tolerance roughly doubles the file for no change to anything printed.
- **Angular tolerance:** The looser of the two at a 5 mm radius, so the linear limit sets the facet count here. Kept as a guard for small-radius features on future parts, where the linear limit alone would permit very coarse angular steps.
- **Binary over ASCII:** Same geometry, about a fifth the size, and no float formatting round trip through text.
- **Reversibility:** High. One constant, consumed in one place.

## D15 — STL volume is checked against the exact volume, bound 1 mm³ (2026-10-03)
- **What:** `src/kernel/stl.test.ts` parses the exported binary STL, sums the signed tetrahedra volumes, and requires the result to be above the exact volume by less than 1 mm³.
- **Why a signed check:** Facet corners sit on the true surface, so the hole the mesh describes is a polygon inscribed in the real circle. That removes slightly less material than the exact cylinder, so the error has a known direction, not just a known size. Checking the direction catches a class of mistakes a magnitude check would not.
- **Why 1 mm³:** 0.009% of the part. Roughly twelve times the deviation this tolerance actually produces, so it will not break when replicad adjusts its tessellator, and far below the 785 mm³ a missing hole would cost or the 1000x of a metre/millimetre mix-up.
- **Also checks:** that the mesh is watertight and consistently wound (otherwise the sum is meaningless), the bounding box is 40 x 30 x 10, and the underside sits on z = 0.

## D16 — AI-assisted design via generated replicad code (2026-10-03)
- **Status:** Planned, not started.
- **What:** The user describes a part in plain language, an LLM writes replicad code, our worker runs it, and the user sees, tweaks and exports the result.
- **Why:** Our kernel is code-driven, which is what LLMs are good at. The output is exact, editable, parametric geometry — not the uneditable mesh most AI 3D generators hand back.
- **Order:** Comes after the parameters bite, so the AI has named parameters to target.
- **Guardrails:** Generated code runs only in the worker. The checks we already have — volume and bounding box — catch obvious errors before anything is exported.
- **Rejected for now:** AI in slicing or printer control, since Bambu Studio covers both. Also AI for printability checks: deterministic geometry rules are more reliable for deciding, though AI may later explain what those rules found.
- **Revised by D58** — the AI writes design JSON, not replicad code. The reasoning below about code-driven kernels was sound when there was nothing but code to target; there is now a validated data format, and it is strictly safer.

## D17 — STL export tolerance relaxed to 0.005 mm (2026-10-04, revises D14)
- **What:** `STL_EXPORT_OPTIONS.tolerance` goes from 0.001 mm to 0.005 mm. The angular tolerance and binary format are unchanged.
- **Why:** D14 set 0.001 mm on a part whose only curve was a single hole, where it cost almost nothing. A doubly-curved surface shows the real price. Measured on a 40 mm sphere: **201,198 triangles, 9.6 MB, 6.7 s** at 0.001 mm against **40,352 triangles, 1.9 MB, 0.5 s** at 0.005 mm. A cylinder barely notices (1,540 vs 1,004 triangles) and flat-faced shapes are exact either way.
- **Why this is still far more than enough:** 5 µm of chord deviation is about one eightieth of a 0.4 mm nozzle. Nothing downstream can see it.
- **What it changed:** the exported plate's volume error grows from 0.081 mm³ to roughly 0.4 mm³, still under 0.004%. D15's test bound is now expressed as a relative 0.1% across all shapes rather than an absolute 1 mm³, since volumes now span four orders of magnitude.
- **Reversibility:** High. One constant.

## D18 — A shape library, with each shape defined once (2026-10-04)
- **What:** `src/shapes/shapeLibrary.ts` holds every shape as a single entry: parameters, defaults, limits, build function, volume formula, bounding-box formula and export filename. Adding a shape is one entry and no other edit.
- **Why the formulas live beside the builder:** the tests compare the kernel's measured volume and bounding box against them, so each entry carries its own specification. A new shape arrives with its own test coverage.
- **Reversibility:** High for now. It gets harder once shapes stop being single primitives and need feature history.

## D19 — The worker owns the library; the UI gets plain data (2026-10-04)
- **What:** The shape library imports replicad, so the page must not import it. The worker sends a serialisable catalogue — ids, labels and parameter specs — in its `ready` message, and the UI builds the form from that. The UI imports only *types* from the library, which TypeScript erases.
- **Why:** Keeps D11's separation intact. Measured: the page bundle grew 2.4 kB for the whole shape picker, against roughly 300 kB had replicad followed the import in.
- **Cost:** The form cannot render until the kernel is ready. Acceptable — there is nothing to build before then anyway.
- **Consequence:** Cross-field rules must be serialisable too, hence the declarative `lessThan` on a parameter rather than a validation function.

## D20 — The triangular prism is centred on its centroid, not its bounding box (2026-10-04)
- **What:** Every shape sits on z = 0 and is centred on the origin in X and Y, except that an equilateral triangle cannot do both at once. Its centroid is on the origin; its bounding box therefore is not, extending to +R in Y and −R/2 in the other direction.
- **Why:** The origin is a datum. The centroid is the shape's actual centre, and the one that will matter when shapes are combined or rotated. A bounding-box-centred triangle would put the datum somewhere with no geometric meaning.
- **Watch:** The bounding-box test exempts this shape in Y and pins the centroid behaviour separately, so the exemption cannot silently widen.

## D21 — The combined result is re-seated on z = 0 (2026-10-04)
- **What:** After every item has been applied, the finished solid is translated so its lowest point sits on z = 0. Items are positioned relative to one another; where the combination lands in Z is not something to manage by hand.
- **Why:** The part has to arrive in the slicer sitting on the bed. Doing it once at the end, rather than constraining each item, means a cut can take material off the underside and what remains still lands flat.
- **Consequence:** An item's Z position is relative, not absolute. Lifting the only item in a design by 25 mm changes nothing on screen. That is the intended behaviour, but it does surprise people.
- **Rejected:** Forbidding negative Z, which would have made "slice the bottom off" impossible to express.
- **Reversibility:** High. One translate at the end of `buildDesignShape`.

## D22 — The first item is always an addition (2026-10-04)
- **What:** `design.items[0].operation` is forced to `"add"`. The kernel refuses a design that starts with a cut, and the UI disables the operation control for item 1 and coerces any item moved to the top.
- **Why:** There is nothing to cut from before the first item exists. The alternative — treating a leading cut as an error the user has to resolve — makes reordering needlessly sharp-edged.
- **Watch:** Moving a cut to the top silently changes it to an addition, and moving it back down does not restore it. The operation is visible on every row in the list, so the change is not hidden, but it is not undoable either.

## D23 — A design is plain JSON (2026-10-04)
- **What:** `src/design.ts` defines a design as a list of items, each a shape id, its parameters, a position, a rotation about Z, and an operation. No classes, no ids, no functions, no back-references.
- **Why:** The same structure has to survive being saved to a file, pasted into a prompt, and written by a model (D16). Anything that only makes sense in memory would have to be stripped at each of those boundaries.
- **Why no item ids:** The UI tracks the selected item by index and moves the selection when the list is reordered. An id would be state the format does not otherwise need, and would have to be invented by anything generating a design.
- **Cost:** The UI holds the one mutable copy and sends a `structuredClone` to the worker, so a build in flight cannot be changed underneath by further typing.

## D24 — A new item is added, not cut (2026-10-04)
- **What:** The "+ Add" button creates an item with operation `"add"`.
- **Why:** Cutting is the more common next step, and that was the first implementation — but a default-sized cut at the origin swallows a default-sized base whole, so the design broke the instant the button was pressed. Found in a browser, not in the tests.
- **Consequence:** Switching to Cut is a deliberate act, normally after the shape has been sized and placed. That ordering is also the one that avoids a transient empty result mid-edit.

## D25 — Rebuilding never moves the camera (2026-10-04)
- **What:** `showPart` draws the new geometry and leaves the camera exactly where it was. Only the very first part is framed automatically, because there is no view to preserve yet. A **Fit view** button re-frames on demand.
- **Why:** The whole point of a live parametric view is to line up on a detail and watch it change. Re-framing on every rebuild threw that away on every keystroke, which made the viewport unusable for the thing it is for.
- **What still follows the part:** the near and far clip planes, recomputed from the live camera distance on each rebuild and on each orbit. They have to track the part or a design that grows pokes through the far plane — and moving them moves no camera.
- **Consequence:** make a part far larger or smaller and it can leave the view entirely. Fit view is the way back, and it is in the header rather than buried in the sidebar for that reason.

## D26 — A reorder that would put a Cut first is refused, not corrected (2026-10-04, revises D22)
- **What:** Moving a Cut to the top, or removing the item that would leave a Cut first, is blocked and explained in the sidebar. D22 silently flipped the item to Add instead.
- **Why:** The coercion edited the user's design behind their back and could not be undone. It also meant the list could change meaning without them asking for anything. Refusing leaves them in control and says what to fix.
- **Consequence:** `normaliseDesign` is gone. Nothing silently repairs the order now; the UI prevents the two moves that could break it, and the kernel still rejects a leading cut outright, so there are two layers of defence and no silent third.
- **Note:** the same rule covers Remove, which D22 did not consider — removing item 1 above a Cut is the same hazard by a different route.

## D27 — The app is exactly the window; only the sidebar scrolls (2026-10-04)
- **What:** `html, body { overflow: hidden }`, a flex column of header / main / hint / error, and `#controls` as the single scrollable region. The viewport is never scrolled out of reach.
- **The bug this fixed:** `renderer.setSize(w, h, false)` writes the *backing store* resolution into the canvas's width and height attributes — `w × devicePixelRatio`. With no CSS size pinning it, the canvas laid itself out at that size. On a display at 150% scaling the canvas rendered 1.5× its container and pushed scrollbars onto the page in both directions. Measured at 1366 x 768 and 150%: 506 px of horizontal and 207 px of vertical overflow.
- **The fix:** the canvas is `position: absolute; inset: 0; width: 100%; height: 100%`, so it is out of flow entirely and can never affect layout, while `setSize(…, false)` keeps the backing store at full device resolution so it stays sharp. The pixel ratio is re-read on every resize, since dragging a window between monitors changes it.
- **Watch:** any future element in the viewport must also be taken out of flow, or it can reintroduce this.

## D28 — Designs carry a version, and an unknown one is refused (2026-10-04)
- **What:** Every design has `version: 1`. A file whose version is anything else is refused with a message naming both numbers, rather than being guessed at or coerced.
- **Why:** The format will change. A file written by a later version may use fields this build does not understand, or the same fields to mean something else — and silently opening it would produce a part that is subtly not what the author drew.
- **When to bump:** whenever a change would make an older file *wrong* rather than merely incomplete. Adding an optional field that defaults sensibly does not need a bump; changing what an existing field means does.
- **Not built yet:** upgrading an old file to the current version. The version field is what makes that possible later; nothing reads it except the equality check.

## D29 — Validation refuses; it never repairs (2026-10-04)
- **What:** `src/designFile.ts` accepts a design exactly as written or rejects it with one specific problem, naming the item. Unknown fields at either level are an error, not something to ignore.
- **Why:** A loader that quietly drops an item it does not understand, or substitutes a default for a value out of range, hands back something that is not what the file said. For a design that is about to be printed, a file that will not open is far better than one that opens wrong.
- **Why strict about unknown fields:** silently ignoring `"Items"` or `"colour"` is the same failure in a smaller coat — the user's data is discarded without being mentioned. The version field is the intended route for genuinely new fields.
- **Consequence:** hand-edited files are unforgiving. The message always says which item and which field, which is the thing that makes that tolerable.
- **One exception, added later and only for AI output — see D64.** Parameters belonging to a different shape are dropped before validation and named in the note the user reads. The validator itself is unchanged: it never sees them, and it is still exactly this strict about everything, for files and hand editing alike.

## D30 — Autosave to localStorage, and a damaged entry is kept (2026-10-04)
- **What:** Every edit writes the design to `browser-cad:design:v1`. On load it is validated like any other input; a damaged entry produces a message and a default design.
- **Why the entry is not deleted:** it may be the only copy of the user's work. Throwing it away to stop a message recurring trades their data for our tidiness. It stays until a real edit replaces it, and until then it can be rescued by hand from devtools.
- **Why only edits autosave:** the build that runs on page load does not write, so merely opening the page cannot overwrite a damaged entry before the user has seen the message about it.
- **Storage failures are swallowed:** a full quota or a private window costs the convenience of autosave, not the ability to keep modelling. **Revised by D31** — the cost stands, the silence does not.
- **Not done:** multiple named slots, or any history. One slot, last state wins.

## D31 — An autosave that fails says so (2026-10-28, revises D30)
- **What:** `autosave` returns `{ ok }` instead of `void`, and the page shows a notice the first time a write fails, naming the likely cause. It says so once per failing spell, not once per keystroke, and announces recovery if a later write succeeds.
- **Why:** D30 was right that a failed write should not stop you modelling, and wrong to conclude that nothing needed saying. Autosave failing is silent *and* invisible: the design on screen looks exactly the same, and the loss only appears on the next refresh — by which time the one moment the user could have done something about it, by pressing Save, has passed.
- **Why once per spell:** a full quota fails on every write. A notice that reappears on every keystroke is one you learn to scroll past, which puts us back where D30 was.
- **Why a notice and not an error:** nothing has broken. The kernel is fine, the part is fine, and the status line should keep showing the volume. Same distinction the file loader already draws.
- **Reversibility:** High. One return type and one branch in `onDesignChanged`.

## D32 — Two fonts bundled, OFL-1.1, static instances (2026-10-28)
- **What:** `src/assets/fonts/` holds **Noto Sans Regular** (clear sans) and **Nunito Bold** (bold rounded), each beside its upstream `OFL.txt`. Both are SIL Open Font License 1.1, which permits bundling and redistribution — compatible with the permissive-only rule in CLAUDE.md.
- **Why these two:** the brief asked for one clear sans-serif and one bold rounded face. Both carry every character the Text shape promises, which was checked against the files rather than assumed — `fonts.test.ts` re-checks it on every run, so a font swap cannot quietly drop `×` or `÷`.
- **Static, not variable:** the canonical `google/fonts` copies are now variable fonts (`Nunito[wght].ttf`). opentype.js — which replicad uses for outlines — reads only a variable font's default instance, so a variable Nunito would come out Regular however bold it was asked to be. These are pre-instanced statics at 400 and 700, sourced from `fonts.gstatic.com`; the exact URLs are in `src/assets/fonts/README.md`.
- **Emitted as assets, not inlined:** imported with `?url` and fetched at worker start-up, the same arrangement as the OpenCascade `.wasm`. Inlining them as base64 would have added about 900 kB to the worker's JavaScript for the engine to parse on every load. Nothing is fetched from a font service, and the app still works offline.
- **Cost:** 682 kB of fonts, 556 kB of it Noto Sans's full Latin/Greek/Cyrillic coverage. Noise beside a 23 MB kernel, so not subset — subsetting would add a build step and a way for a character to silently vanish.
- **Reversibility:** High. A font is one entry in `FONTS` plus the file; the loaders find it by name.
- **Revised by D50** — Nunito Bold is gone. Choosing a font on licence, weight and coverage was not enough; its outlines also have to be something OpenCascade can build.

## D33 — Parameters have kinds (2026-10-28)
- **What:** `ParamSpec` is a union discriminated on `kind`: `number` as before, plus `text` and `choice`. `ParamValues` widens to `number | string`. The form, the file validator and the builders all narrow the same way.
- **Why a discriminated union:** adding a fourth kind becomes a compiler error everywhere it has not been handled, rather than a silent fall-through to the numeric path. That matters most in `designFile.ts`, where missing a kind would mean accepting a value nobody checked.
- **Why `choice` as well as `text`:** the font is one of two known values. Expressing it as free text would make the dropdown a UI convention rather than a rule, and leave the file validator with nothing to check against.
- **The cost, and where it is paid:** six of the seven shapes have only numeric parameters and want to destructure them as numbers. One helper, `numericShape`, carries a single cast so they still can. It is sound because nothing calls `build` with values that have not already been validated against that entry's own `params` — but it is a cast, and it is the only one in the library.
- **Rejected:** a numeric-only `ParamValues` with text smuggled through a side channel, which would have put the Text shape's most important parameter outside the one mechanism that validates, serialises and renders everything else.
- **Reversibility:** Medium. The union is easy to extend and awkward to remove.

## D34 — Letter height means cap height, measured off the drawn H (2026-10-28)
- **What:** The `letterHeight` parameter is the height of a capital letter in millimetres. It is converted to an em size by measuring the top of the font's own `H` glyph, not by trusting the font's declared `OS/2.sCapHeight`.
- **Why not em size:** that is what opentype's `fontSize` actually is, and it is taller than any letter and differs between faces — 10 pt of Noto Sans and 10 pt of Nunito do not measure the same. Nobody designing a part wants a dimension that only means something relative to an invisible square.
- **Why the drawn H and not the declared value:** the two disagree. Nunito Bold declares a cap height of 705 units and draws its H to 713. The drawn one is what ends up on the bed and what callipers will find.
- **Watch:** a font may round the foot of its H slightly below the baseline — Nunito does, by 8 units in 1000 — so the overall ink box can measure about 1% over the cap height. The tests derive that overshoot from the font's metrics and assert the exact figure for both faces, rather than allowing a tolerance wide enough to hide it.
- **Reversibility:** High. One function, `emSizeForCapHeight`.

## D35 — Text is centred on its ink and extruded from its own base (2026-10-28)
- **What:** The glyph outlines are centred on the origin by their bounding box, in X and Y, then extruded up from the XY plane — so like every other shape, Text sits on z = 0 and is centred on its position.
- **Why the ink box and not the baseline:** placing text on a face is a visual act. Centring on the baseline would make "AK" and "ak" sit at different heights for the same position, which is not what "centred" means to anyone placing a label.
- **Why opentype's box and not replicad's:** OpenCascade's 2D bounding box is generous around a Bézier — measured 0.03 mm wide on "AK + 2 = ?" in Nunito, which would push the text half that far off centre. opentype solves the curve extrema instead, and agrees with the extruded solid to about 1e-4 mm.
- **Consequence:** a string with a descender is centred including the descender, so "?" shifts the block slightly against a string without one. That is the ink being centred, which is the intent.
- **Nothing special for engraving:** the geometry is the same either way. Add raises the letters, Cut sinks them. D21's re-seating then puts the finished part back on the bed, so cutting into a top face does not lift anything.

## D36 — Text declares no volume formula (2026-10-28)
- **What:** `ShapeDef.volumeMm3` becomes `((v) => number) | null`, and Text is the one entry that sets it to `null`.
- **Why:** D18 has each entry carry its own specification, and the generic test compares the kernel's measured volume against it. A string of glyph outlines has no closed-form area, so any formula here would have to be derived from the same outlines the kernel uses — a tautology dressed as a check.
- **Why `null` rather than an optional field:** omitting a formula should be a decision, not an oversight. A deliberate `null` reads as one, and a separate test asserts that `text` is the *only* shape allowed to do it, so a formula cannot go missing elsewhere without failing.
- **What replaces it:** Text is pinned down by properties instead — raised lettering increases a plate's volume by exactly the lettering's own volume, engraving removes exactly the fraction that was inside, more characters are wider, every promised character produces material. Its bounding box still has a formula, and it is a real cross-check: expected from opentype's curve arithmetic, measured from OpenCascade's extrusion, two independent routes.

## D37 — The design format stays at version 1 (2026-10-28)
- **What:** Adding the Text shape does not bump `DESIGN_VERSION`.
- **Why:** D28's rule is to bump when a change would make an older file *wrong* rather than merely incomplete. Nothing about an existing field changes meaning: every version-1 file written before this bite still validates and still builds the identical part. `params` can now hold a string as well as a number, but only for a shape that did not exist before, so no older file can be read differently.
- **The other direction is safe too:** a file written now, containing a text item, fed to a build from before this bite is refused by the unknown-shape check — `unknown shape "text". This app knows: box, cylinder…` — which is exactly the clear refusal D28 wanted, rather than a part that is subtly not what was drawn.
- **Watch:** this reasoning only holds while new shapes are additive. Changing what `letterHeight` means, or what a font id refers to, would need the bump.

## D38 — The kernel refuses characters the font cannot draw (2026-10-28)
- **What:** Before any text is drawn, every character is looked up in the chosen font's character map. A character with no glyph is an error naming it, its code point, its position in the string, and what would otherwise have happened.
- **Why this is not cosmetic:** opentype does not fail on a character it lacks — it substitutes `.notdef`, which in both bundled fonts is a filled rectangle. So the silent outcome is not a missing letter but a printed block, and the first place you would notice is the bed.
- **Why the check is in the kernel and not the page:** it consults the real font, and only the worker has one. A hard-coded list of allowed characters in the page would be a duplicate of the truth, and a wrong one — both fonts carry `é` and `€`, which such a list would reject. The consequence is accepted deliberately: a file holding an undrawable character loads cleanly and then fails to build, with a clear message, because loading it is the only way to get it in front of someone who can fix it.
- **Also refused here:** an empty or all-space string, and anything past 80 characters. `drawText` on empty text produces an inverted bounding box and then throws with `undefined` as its message, which is no use to anyone.
- **Why replicad's own fallback is bypassed:** `textBlueprints` warns to the console and silently uses whichever font was registered first when a family is missing — the right letters in the wrong typeface. `loadedFont` turns that into a failure.

## D39 — Printability warnings advise; they never block (2026-10-28)
- **What:** A numeric parameter may declare `warnBelow`. Text warns under 5 mm of letter height and under 0.6 mm of depth. The form shows the message in amber, leaves the field valid, and nothing stops building or exporting.
- **Why not a limit:** small text does print, just not always legibly, and which side of that line a part falls on depends on the nozzle, the material and what the text is for. Refusing it would be us deciding; saying so is the user deciding.
- **Why it lives in the spec:** the warning has to cross `postMessage` to reach the form, like every other rule, so it is declarative data rather than a function — the same constraint D19 put on `lessThan`.
- **Watch:** a threshold the default already trips would fire on every new item, which is how a warning stops being read. A test asserts every default sits at or above its own warning.

## D40 — Node types are scoped to the tests (2026-10-28)
- **What:** `tsconfig.json` keeps `types: ["vite/client"]` and excludes the test files; `tsconfig.test.json` extends it, adds `node`, and includes everything. `npm run build` runs both.
- **Why:** the tests need `node:fs` — they load the bundled fonts off disk, because Node has no server to fetch a Vite-emitted asset URL from. Putting `node` in the one shared config would also put `process` and `Buffer` in scope for application code that runs in a tab, where reaching for them would type-check and then fail only once the page was open. Verified by adding `process.env` to `src/mesh.ts` and watching the app pass reject it.
- **Known gap:** `exclude` filters the initial file set, not module resolution, so an explicit `import … from "node:fs"` inside application code would still type-check. That is a far more deliberate act than a bare global, and closing it would cost more config than it is worth.
- **Reversibility:** High. Two small files and one line of `package.json`.

## D41 — An outline is stored as normalised path data, never as SVG (2026-10-28)
- **What:** `src/svg/outline.ts` defines an outline as a list of closed loops, each a string using only `M`, `L`, `C` and `Z`, plus a boolean saying whether it is a hole. That is what goes in the design and what the kernel receives. The `.svg` file is read once, at import, and then forgotten.
- **Why not the SVG text:** a design has to be plain JSON that survives being saved, pasted into a prompt and written by a model (D23). SVG is a document format with scripting, external references, stylesheets and namespaces in it; storing it would put all of that inside a design file, when the only thing wanted is the geometry. Keeping path data means a design cannot carry anything executable.
- **Why unit-normalised:** the stored box is centred on the origin with its longer side exactly 1, so the data says nothing about size and the `size` parameter is the only thing that decides millimetres. The shorter side carries the aspect ratio, which is therefore impossible to lose.
- **Why `hole` rather than a fill rule:** the kernel is told the answer, not the rule. Resolving even-odd and nonzero needs nesting and winding, which is parsing work, and parsing happens once. It also makes a hand-written or model-written outline far easier to get right — `hole: true` is obvious in a way a winding number is not.
- **Why six decimals:** on a box whose longer side is 1, that resolves to 40 nanometres on a 40 mm part. It shows up in the tests as a few parts per million on shapes whose coordinates land on thirds — four orders of magnitude below anything a 0.4 mm nozzle can place.
- **Reversibility:** Medium. The format is small, but it is in saved files.

## D42 — svgpath and txml, both MIT and dependency-free (2026-10-28)
- **What:** two new runtime dependencies. **svgpath** 2.6.0 (MIT) parses and transforms path data; **txml** 6.0.3 (MIT) takes the XML apart. Both are permissive per CLAUDE.md, and both have **zero transitive dependencies**.
- **Checked first:** replicad has no SVG import. It has `toSVG`, `toSVGPaths` and `toSVGPathD` — all export — so there was nothing to reuse.
- **Why svgpath rather than hand-rolling:** `abs`, `unshort`, `unarc` and `transform` are the whole job, and the job is a minefield — implicit command repetition, shorthand curve reflection, arc radius correction, and flag packing like `a1 1 0 011 1` where the flags have no separator. It also parses an SVG `transform` attribute string directly, so there is no matrix code here at all.
- **Why txml over fast-xml-parser:** fast-xml-parser is also MIT but now pulls six or more transitive packages. For code whose whole job is reading a file from outside, a smaller surface to trust is worth more than popularity. `@xmldom/xmldom` was the other zero-dependency option and is a full DOM — more than is needed to read tags and attributes.
- **Watch:** svgpath's `unarc` and `toString` are relied on. If either changes, the normaliser throws naming the unexpected command rather than dropping a curve, which is what its "this is a bug in browser-cad" message is for.

## D43 — A pure parser, so no DOMParser anywhere (2026-10-28)
- **What:** the importer never touches a DOM. Not `DOMParser`, and not the page's document.
- **Why not DOMParser:** it does not exist in a Web Worker or in Node, so the tests would have needed a DOM environment — jsdom or happy-dom. That buys a dev dependency and a worse guarantee: the tests would exercise *that* implementation's XML parsing rather than the browser's, and a difference between them is the kind of bug where the suite is green and the app is wrong.
- **What the pure route buys:** exactly one code path, running identically in the page and under Vitest, with no environment configuration. It also makes "never insert an imported SVG into the page's DOM" structurally true rather than a rule someone has to remember.
- **Where it runs:** in the page, at import. Not in the worker — not because it could not, since it has no DOM dependency, but because the kernel's input should stay path data. The worker therefore never needs the XML parser at all.
- **Deliberately not implemented:** CSS. A `fill` arriving through `class` and a `<style>` sheet would need cascade and specificity to resolve properly. Such an element reads as having no `fill` set, inherits, and is treated as filled — which is SVG's own default, and the safe direction to be wrong in, since the alternative is dropping a shape that should have been there.

## D44 — Arcs become cubics at import; everything else is exact (2026-10-28)
- **What:** `unarc` converts every elliptical arc to cubic Béziers before anything is stored. `<circle>`, `<ellipse>` and a rounded `<rect>` are written as arcs first and so go the same way. Quadratics are converted too, but that conversion is *exact*, so arcs are the only approximation.
- **Why, when replicad could do arcs exactly:** its sketcher has `ellipseTo(end, rx, ry, rotation, longAxis, sweep)`, which maps straight onto SVG's `A`. The problem is the `transform` attribute: a general affine transform of an elliptical arc is still an elliptical arc, but recovering its radii and rotation needs an eigen-decomposition, and composing that down nested groups compounds it. Converting first means transforms only ever apply to control points, where they are exact and trivial.
- **What it costs:** a 90° cubic approximation of a circular arc is good to about 2.7 parts in ten thousand of the radius. Measured as area, the test asserts an imported circle lands within 0.05% of πr². On a 20 mm circle that is roughly 3 µm of radius — about one hundredth of a 0.4 mm nozzle, and the same order as the 5 µm chord tolerance D17 already settled as far more than enough.
- **Reversibility:** Medium. Storing arcs would mean a fourth command in the format and arc handling in the bounds solver.

## D45 — The format version does not change (2026-10-28, compare D37)
- **What:** the Outline shape does not bump `DESIGN_VERSION`.
- **Why, by the same reasoning as D37:** no existing field changes meaning. Every file written before this bite still validates and builds the identical part. `params` values widen from `number | string` to include an outline object, but only for a shape that did not previously exist, so no older file can be read differently.
- **The other direction stays safe:** a design holding an outline, opened by a build from before this bite, is refused by the unknown-shape check — `unknown shape "outline"` — rather than opening as something subtly wrong.
- **Where the comparison with D37 matters:** D37 could lean on text being a string, which JSON already carried. This bite puts a *structured* value into `params`, and that is the thing worth noticing: what keeps it safe is the shape id, not the value's shape. A change that put an object into an *existing* shape's parameters would need the bump, because an older build would then mis-read a file it thought it understood.

## D46 — Refusals name the element, and nothing imports by halves (2026-10-28)
- **What:** the importer refuses, with the element named and usually with the fix: a shape with `fill="none"`, an element it does not handle, a subpath with no area, a file with nothing fillable, a file over 1,000,000 characters, and an outline over 128,000 characters of path data.
- **Why so strict about stroke-only shapes:** most icon sets are drawn as strokes, and a stroked path has no area at all. Extruding it would produce nothing, or a sliver. The message says to run Stroke to Path, because that is the actual fix and it is not obvious.
- **Why no partial import:** the alternative is a drawing that arrives with pieces missing and nobody told. That is the failure D29 refuses in the file loader, and it is worse here, because the missing piece is visual and might only be noticed after printing.
- **The two caps, and why those numbers:** 1,000,000 characters of input is generous for anything hand-drawn or traced while still bounding the parse. 128,000 characters of stored path data is roughly 4,000 curve segments — far more detail than a nozzle can resolve — and leaves a design room for several outlines inside the roughly 5 MB a browser gives `localStorage`.
- **Known gap, deliberately not refused:** a self-intersecting subpath. Filling one exactly needs real winding-number integration; nesting and winding are exact for every loop that does not cross itself, which is what editors and tracers produce. Such a path imports, and may fill differently than a browser would draw it.
- **Watch:** loops are applied in one flat order — within each element, outermost first. If one element is painted *before* another whose hole overlaps it, that hole will also cut the earlier element, where SVG would have left it visible. Fixing it properly means grouping loops per element in the stored format; nothing in scope needs that.

## D47 — A heart ships as the sample and as the default (2026-10-28)
- **What:** `samples/heart.svg` is drawn from scratch — my own path, six cubics — so there are no licence questions about it. `src/svg/heart.ts` holds the same heart after the importer, as the Outline shape's default.
- **Why a default at all:** an empty outline has no geometry, so a new Outline item would break the design the instant the button was pressed. D24 learned exactly that lesson with a default-sized cut, in a browser rather than in the tests.
- **Why written out rather than parsed at start-up:** the worker then never needs the XML parser, and adding an item cannot fail. The cost is generated data sitting in source, which a test covers — `outline.test.ts` imports the sample and asserts it still produces precisely `HEART_OUTLINE`, so the two cannot drift.

## D48 — The thin-depth warning is shared, not copied (2026-10-28)
- **What:** `thinDepth(feature)` in the shape library produces the `warnBelow` that both Text and Outline use — one threshold of 0.6 mm and one phrasing, named once.
- **Why:** both shapes raise or engrave a flat feature a millimetre or two proud, and the advice is identical. Two copies of a number and a sentence is how the two drift apart, and D39's point was that a warning only works if it is worth reading.
- **Reversibility:** High. A shape wanting different advice passes its own `warnBelow` instead.

## D49 — A loop with one curve encloses area (2026-10-28)
- **What:** the check for whether a loop encloses anything counts boundary edges, including the straight line `Z` adds. Three edges are needed if all of them are straight; two will do if one bends.
- **Why:** the first version demanded three segments outright, which refused a perfectly ordinary lens — one cubic out and the chord closing it. Found by a test written to pin down the bounds solver, not by one looking for this.
- **Why it matters beyond the one shape:** the refusal would have been indistinguishable, from the outside, from the stroke-only refusal it sits beside — "part of it has no area", on a drawing that had plenty. An over-strict refusal is a quieter bug than a missing one, because the message looks deliberate.

## D50 — The rounded font is Sniglet, because Nunito's outlines cross themselves (2026-10-28, revises D32)
- **The bug:** a box with "MOMMY" engraved into its top face in the rounded font came out with the top face missing — the viewport's grid showed through it. The volume was right, the bounding box was right, and nothing stopped an export. Switching to Noto Sans fixed it; a single "I" in the rounded font was fine.
- **The cause, measured rather than guessed:** `BRepCheck_Analyzer` reports the extrusion of Nunito Bold's "M" as invalid with **two bad faces** — the end caps — while every one of its 33 wires and 186 edges passes. A cap whose wires are individually fine but whose face is not is OpenCascade saying the outline crosses itself inside the plane. Flattening the glyph and counting proper segment crossings confirms it directly: Nunito Bold's M has 3, Y has 3, and **44 of the 76 characters the Text shape promises self-intersect**, for 93 crossings in total. Noto Sans has none. "I" and "O" have none, which is why "I" looked fine.
- **It is not a scale or tolerance problem:** invalid at every letter height from 1 mm to 120 mm.
- **Whose fault it is:** not Nunito's. Overlapping strokes at a diagonal junction are ordinary font construction, and a text renderer resolves them with the nonzero winding rule. Browsers draw Nunito perfectly. The defect is in *our* pipeline, which hands a glyph contour to OpenCascade as a face boundary — correct only for fonts whose contours happen not to overlap. Screening confirms how common this is: Quicksand 41 characters, Mulish 43, Nunito Sans 43, Asap 17, Comfortaa 10, Fredoka 10, Baloo 2 nine, Signika nine.
- **What was tried and did not work:** a 2D self-union of the drawing, a 3D self-fuse of the solid, `ShapeUpgrade_UnifySameDomain`, and `ShapeFix_Face` on both the profile face and every face of the extrusion. All four left the volume bit-identical and the shape still invalid; `ShapeFix_Face` reports `changed=false`, declining to repair a self-intersecting wire. OpenCascade's booleans require valid input, so they pass the fault through rather than resolving it.
- **The fix:** ship a font whose outlines are clean. **Sniglet ExtraBold** — OFL-1.1, static, weight 800, 51 kB, rounded — has zero crossings across the whole promised set. Of the clean candidates it was the best fit: M PLUS Rounded 1c Bold is also clean, bold and rounded but 3.5 MB; Varela Round is clean and rounded but only weight 400; Dosis and Rubik are clean but thin-stroked and barely rounded respectively.
- **The font id stays `rounded`:** only the file and the label changed, so designs saved with the old font still load and still build — in the new face. D32's promise that ids are stable is kept.
- **What stops a repeat:** `fonts.test.ts` now asserts that **no glyph in the promised set, in any bundled font, has a self-intersecting outline**. That is the check that would have caught this before a browser ever saw it, and it runs on every test run.
- **What is deliberately not fixed:** the underlying limitation. Honouring the nonzero winding rule properly means splitting a contour at its self-intersections and unioning the pieces — a planar boolean with exact predicates, or flattening glyphs to polygons and using a polygon-clipping library. That is a real piece of work, it would replace exact Béziers with line segments for affected glyphs, and it is not needed while every bundled font is clean. D51 is what makes leaving it safe.

## D51 — Every build is checked for soundness, and an unsound one is refused (2026-10-28)
- **What:** `src/kernel/soundness.ts`. After each item is built, and again on the finished part, the shape must contain a solid and pass OpenCascade's `BRepCheck_Analyzer`. The display path additionally requires the tessellated mesh to be closed — every triangle edge shared by exactly two triangles. A failure throws, which the page already turns into a visible error and which already disables export.
- **Why this is the important half of the fix:** D50 removed one cause. This removes the *class*. The app showed a broken part with no warning and would have exported it; the next cause — another font, a self-intersecting SVG, a boolean that leaves a zero-thickness wall — would have done exactly the same thing. Swapping a font without this would have been luck dressed as a fix.
- **Why volume was not enough:** the whole trap is that an invalid solid integrates to a plausible number. Nunito's "M" measured 18.5498 mm³ both before and after every repair attempt. The test fixtures make the same point without a font: a self-intersecting outline that comes out at 889 mm³ and another at 1609 mm³, both invalid, both of which every earlier check accepted.
- **Why two checks and not one:** they fail independently. `BRepCheck_Analyzer` is the kernel's opinion of its own geometry; the mesh check is the question a slicer asks, of the very triangles the viewport draws. A tessellation can fail on geometry OpenCascade is happy with.
- **Why the mesh has to be welded first:** replicad meshes face by face and repeats the vertices along every shared edge, so the triangles arrive unwelded. Without merging coincident positions a plain cube reads as 36 unpaired edges and the check would refuse everything. Five decimals — 10 nanometres — is far below the 0.01 mm tolerance that generated the points and far above the float noise between two copies of a corner.
- **Why per item as well as per design:** so the message can say *which* item. "Item 2 (cut outline) did not build a valid solid" is actionable; "this design is broken" is not.
- **Cost:** one validity call per item per build, plus one pass over the mesh edges. The mesh pass is free — the mesh had to be built anyway. Measured across the suite the whole run went from 4.2 s to 8.6 s, which is the validity calls on 392 tests, not on one keystroke.
- **A side effect worth knowing:** this closes D46's known gap by refusing it. A self-intersecting imported SVG used to import and fill unpredictably; now it builds nothing and says so.

## D52 — Changing an item's shape resets its parameters (2026-10-28)
- **What:** picking a different shape for an item replaces its parameters with the new shape's defaults, rather than carrying over the ones whose keys match. The item list is repainted at the same time.
- **Why not carry them over:** the same key means different things on different shapes. A box's `depth` is how far it reaches in Y; a text's or an outline's `depth` is how thick it is in Z. Keeping the number would silently change what it meant, which is worse than losing it.
- **Consequence, and the thing that looked like a bug:** turning a box into an outline sets `depth` to the outline default of 2 mm, whatever the box's depth was. That is this rule working, not an import resetting anything — importing an SVG writes the outline and nothing else.
- **The actual bug fixed here:** the shape picker repainted the editor but not the item list, so a row went on reading "3. Box" for an item that had become an Outline until some later edit happened to repaint it. The operation picker had always repainted both; the shape picker was simply missing the call.
- **Also fixed:** `defaultParams` now clones object defaults. Every new outline item was being handed a reference to the library's own heart, so anything that edited one in place would have reached back into the catalogue and into every other item that had taken the default. Nothing did edit it in place, which is why it had not bitten yet.
## D53 — A symbol library, consulted before the font (2026-10-29)
- **What:** `src/shapes/symbols.ts` holds one entry per symbol — the character it answers to, a label, an outline, and the two numbers that size and place it. Two entries to start: **♥** (U+2665) and **★** (U+2605). `"I ♥ MOM"` is now one Text item rather than three items with hand-picked X positions.
- **Why a library and not a special case for the heart:** two entries is the smallest number that proves adding a symbol really is one entry. The star needed no change anywhere else — not in the layout, not in validation, not in the UI, which builds its insert buttons from this list.
- **Symbols beat the font:** `symbolFor` is consulted before `fontHasGlyph`, so ♥ is always this app's heart. A font's own dingbat would be a different shape at a different size, and which part you got would depend on the typeface — the opposite of what a symbol is for. Neither bundled font happens to contain either character today, so the precedence is not yet load-bearing; it is coded that way so it does not become a surprise if a font is ever swapped for one that does.
- **One heart, not three:** the entry imports `HEART_OUTLINE`, the same object the Outline shape defaults to and the same geometry `samples/heart.svg` produces. A test asserts the symbol's outline *is* that object, and another builds the heart both ways — as a symbol inside text, and as an Outline shape at the width the symbol came to — and compares volumes. They agree to twelve decimal places.
- **Pure data, so the page imports it directly:** no replicad, no kernel, no DOM. D19 routes the *shape* catalogue through the worker because the shape library pulls replicad in; this one does not, so the sidebar imports it and gets the buttons without a second plain-data channel to keep in step.
- **Reversibility:** High for adding and removing symbols. Lower for *redrawing* one — see D56.

## D54 — A symbol is sized against the capitals and spaced by the font's own metrics (2026-10-29)
- **Height:** a fraction of the *measured* capital height, per symbol — **♥ at 0.9, ★ at 0.80**.
- **Why not 1:** nothing stops it, but a symbol centred in the cap band at 1.0 fills the band exactly and leaves the line looking crowded. Both ratios keep a little air above and below.
- **Why the heart is 0.9, revised from 0.75 (2026-10-29):** both symbols started at 0.75, on the theory that a solid mass reads bigger than a capital's mostly-vertical stems and so should be drawn smaller. Checked in a browser on a real design — "I ♥ MOM" engraved into a box — the heart did not read as part of the line at all; **it read like punctuation**, a mark between words rather than a word in its own right, and most obviously so in Sniglet, whose heavy letters overpower it. At 0.9 it sits as an equal. A heart is wider than it is tall, so 0.9 of the cap height comes out a shade *wider* than a capital is tall, and that width is what does the work.
- **What that says about the theory:** it was wrong, or at least it was not the thing that mattered. The heart is now the *taller* of the two symbols, which the original reasoning would have forbidden. Optical sizing is a judgement about how something looks, and the only way to make it was to look — so the ratios are per-symbol values set by eye, not numbers derived from the geometry. The star was left at 0.80 because it still looked right there; it was not adjusted for symmetry with a rule that has been retired.
- **What the tests do about it:** they pin each symbol to its *own declared* ratio against a measured capital height, and deliberately do **not** assert which symbol is larger. A test that hard-coded 0.9 would need editing every time the look is tuned, which turns a check into a chore; one that asserted "the star is the bigger one" would have had to be inverted by this very change.
- **Watch:** the gaps either side of a symbol come from the font and do not scale with the symbol, so making one taller eats into its clearance. At 0.9 the heart still has daylight on both sides in both fonts — asserted two ways, by measured ink gap and by fusing a pair and checking the volumes add up.
- **Vertical placement:** centred in the band between the baseline and the cap height, which is `(1 - capHeightRatio) / 2`. Neither symbol has a feature that wants to sit on the baseline — no flat foot like H, no overshoot like O — so centring in the cap band is what makes them read as part of the line in any font. The field is per symbol so a future mark that *does* want the baseline can have it.
- **Spacing, and why it is not by eye:** a glyph's advance is wider than its ink, and the gap you see between two letters is the right-hand sidebearing of the first plus the left-hand bearing of the second. `meanSideBearingUnits` averages that over A–Z, and a symbol gets exactly that much clear space on each side. So the font decides: Noto Sans carries 50.5 units of bearing against Sniglet's 32.3, and the same two symbols side by side come out measurably tighter in Sniglet.
- **Checked by measurement, not by assertion:** the tests derive the font's own letter gaps the way a reader sees them — `width(ab) − width(a) − width(b)` over 56 capital pairs — and require the I-to-♥ gap to fall inside the middle four fifths of that distribution. It lands within a few percent of the median in both faces: 1.281 mm against a 1.359 mm median in Noto Sans, 0.877 against 0.854 in Sniglet.
- **What is lost:** kerning across a symbol. Letters stay in the longest runs possible so the font's kerning still applies within them, and a symbol is not in the font, so there was no kerning pair for it to lose.

## D55 — Measuring a line is separate from building it (2026-10-29)
- **What:** `walkLine` works out where every run goes and accumulates the ink box, building no geometry. `measureText` returns just the box; `layOutText` goes on to build and fuse the pieces. The Text shape's `boundingBoxMm` now measures.
- **Why:** it used to build the whole solid, read its size, and throw the solid away — on every bounding-box question. That was slow, and it was a second chance for the measurement to disagree with the layout that would actually run. The spacing tests made the cost obvious: they ask for hundreds of widths, and at a full build each that is minutes rather than seconds.
- **The ink box is still analytic**, for the reason D35 gives: OpenCascade's box is generous around a Bézier, which would push the line off centre.
- **Measured while doing this, and worth recording:** the two disagree by more than D35's stated 1e-4 mm on some glyphs. A bare "A" in Sniglet measures 3.5e-4 mm wider as a built solid than opentype's solved extremum says, and the vertical box differs by up to 5.2e-4 mm. The analytic figure is the more accurate of the two — this is the solid's bounding box being imprecise about a flat curve, not the layout being wrong — but it sets the floor on what a centring test can assert, which is why those assert to 5 µm rather than to a tenth of that.

## D56 — Symbols are referred to by character, and redrawing one changes old designs (2026-10-29)
- **The format does not change.** The text stays a plain string; `DESIGN_VERSION` stays 1. The only thing that has changed is which characters that string may contain, and no existing field means anything different from what it meant before.
- **Why that is safe in both directions:** neither bundled font contains U+2665 or U+2605 — checked, both report glyph index 0 — so a design holding `"I ♥ MOM"` opened by a build from before this bite is *refused*, by the existing unsupported-character error naming the character and its code point. That is exactly the clear refusal D28 wants, rather than a part that is subtly not what was drawn. Had a font happened to contain ♥, an older build would have quietly drawn the font's own dingbat instead, and that **would** have argued for a bump.
- **The trade-off, stated plainly:** a saved design refers to a symbol by its character, not by its geometry. The heart lives in this app, not in the file. So **redrawing a symbol changes every design that already uses it** — reopen an old file after the heart has been reshaped and you get the new heart, at the new proportions.
- **Why that is the right bargain anyway:** it is the same one as referring to a font by name rather than embedding it. The alternative — inlining the outline into every item that uses it — would balloon a design file, would stop a corrected symbol from ever reaching old work, and would leave two different hearts inside a design that used both a symbol and an imported outline.
- **What follows from it:** a symbol's character is as much a stable identifier as a font id is (D32). Changing which character an entry answers to would silently repoint every saved design that used it.
- **Where to look if this ever bites:** the symbol's geometry is one object, `HEART_OUTLINE` or `STAR_OUTLINE`. Pinning a design to a particular drawing would mean copying that object into the item, which is the inlining this rejects.

## D57 — The test timeout is thirty seconds (2026-10-29)
- **What:** `testTimeout: 30_000` in `vite.config.ts`, which now imports `defineConfig` from `vitest/config` so the section type-checks. That re-exports vite's own, so the build is unaffected.
- **Why:** Vitest's default is five seconds, which is right for unit tests and wrong for a CAD kernel. Extruding the whole 76-character set takes about 380 ms on its own, and Vitest runs the test files in parallel — so adding a ninth file pushed several perfectly healthy builds past five seconds purely through competing for cores. Verified by running the offending file alone, where all 104 of its tests pass in 11 seconds.
- **Why not per-test timeouts:** the slow ones are not special, they are just the big builds. A timeout that fires on contention teaches you to re-run the suite rather than read it, which is the opposite of what a failing test should do.

## D58 — The AI writes design JSON, not replicad code (2026-10-30, revises D16)
- **What:** The user describes a part, Claude answers with a design in the format `designFile.ts` already validates, and it loads exactly as an opened file does. Nothing is generated as code and nothing is executed.
- **Why this is better than D16's plan:** D16 reasoned that our kernel is code-driven and LLMs write code, which was true when design *was* code. It is not any more: bites 2a–2g built a declarative format with a strict validator, and that changes the trade completely. **JSON describes a design; it cannot do anything.** There is no `eval`, no worker running a generated script, no sandbox to get right, and no question about what a clever string might reach. The validator that already guards files the user opens is the same gate, unchanged, and it is a far stronger guarantee than "the volume looks plausible" — D16's proposed guardrail, which D51 later showed is exactly the check an invalid solid sails past.
- **What it costs:** the AI can only produce what the format can express. It cannot invent a fillet or a loft, where generated code could have. That is a real limitation and the right one for now — the alternative buys expressiveness with an execution boundary, and this app has no need to be the first thing to get that wrong.
- **Where the authority sits:** `designFile.ts` is untouched by this bite and is just as strict for an AI-written design as for a hand-edited file (D29). A design that Claude wrote gets no benefit of the doubt.
- **Reversibility:** High. The feature is four modules under `src/ai/` plus one plugin; removing it removes nothing else.

## D59 — A small endpoint inside the dev server, and only there (2026-10-30, bends D1)
- **What:** A Vite plugin (`src/ai/aiEndpoint.node.ts`, `apply: "serve"`) adds one route to the dev server. The page posts a description to it; it holds the API key and makes the call. **Nothing of ours runs anywhere but this machine, and only while `npm run dev` is running.**
- **Why this bends D1 rather than breaking it:** D1 chose a static site with no backend so the app runs locally and needs nothing hosted. That still holds — there is no server of ours deployed anywhere, no account, no cloud state. What has changed is that one feature now needs a secret, and a secret cannot live in a page. The dev server is the smallest place to put it that does not become infrastructure: it is already running, it is already local-only (bound to 127.0.0.1), and it disappears when you stop it.
- **The consequence, stated plainly:** this is the first feature that does not work in a static build. The page says so — *"only available in dev mode, because it needs the local endpoint that holds the API key"* — rather than failing obscurely, and a test covers that path. Everything else in the app still works from a built `dist/`.
- **Why the key cannot reach the browser:** it is read with Vite's `loadEnv` in the config, which runs in Node, and the variable is **not** `VITE_`-prefixed — Vite only inlines prefixed variables into client code. The endpoint module is excluded from the app's tsconfig (so a client file importing it fails to compile) and is reachable only from `vite.config.ts`. **And that is verified rather than argued:** `bundle.test.ts` runs a real `vite build` and asserts the emitted JavaScript contains neither `ANTHROPIC_API_KEY`, nor anything shaped like a key, nor any Anthropic SDK marker, nor any of the endpoint's own strings.
- **What the endpoint deliberately does not know:** what a design is. It takes the instructions and the schema from the page and returns the model's raw text. That keeps the validator, the retry decision and the shape catalogue in one place — the page — rather than duplicating the catalogue into the server process.
- **Watch:** the key is read once at start-up, so editing `.env.local` needs a dev-server restart. Said out loud in the warning the plugin logs, because the alternative — re-reading per request — would make it unclear which key a given request used.

## D60 — Reliable JSON by structured outputs, generated from the libraries (2026-10-30, revised 2026-10-31, **superseded by D66 the same day**)
> **Superseded.** Structured outputs were tried in two forms and both failed against the real API. The schema is gone; the instructions and the strict validator do this job now. Kept in full because the two failure modes are worth not repeating, and because D64 and D65 exist as consequences of them.

- **What, as revised:** The request sets `output_config.format` to a `json_schema` built from the live shape catalogue. It describes the **outer shape of a design only** — `version`, an `items` array, and each item's `shapeId` (an enum of the allowed shapes), `params`, `position`, `rotationZ` and `operation` — plus the assumptions note. There is **one** item shape, not one per shape.
- **Why it was revised: the first version did not work.** It had an `anyOf` branch per allowed shape, each a closed object with exactly that shape's parameters. It passed every documented limit, and the first real request came back 400: *"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."* Seven complete item shapes inside an unbounded array is a large grammar, and nothing short of a real request revealed it — **mocked tests cannot find this class of failure**, which is the general lesson worth keeping.
- **What the revision gives up:** the schema no longer knows which parameters belong to which shape. A Box carrying `diameter`, or a Cylinder with no `height`, now satisfies it. That checking moves wholly to `designFile.ts`, which was always the authority (D58) and which already says `Item 1: Box has no parameter diameter.` and `Item 2: Cylinder is missing Height.` — then gets one retry to pass that back (D62). **The trade is a retry occasionally spent on something the grammar used to prevent, in exchange for a feature that works at all.** Worth it, and cheap: a retry is about a penny.
- **What the schema still buys, which is why it is kept rather than dropped:** the envelope is always `{design, assumptions}`, so the note never has to be parsed out of prose; `shapeId` is an enum, so an invented shape — or Outline (D61) — cannot appear; `operation` is `add` or `cut`; every value is a number or a string of the right type, never a number in quotes; and `params` is a closed object declaring the union of all twelve parameter keys, so a name belonging to no shape at all still cannot be generated.
- **Why `params` is not simply a loose object:** structured outputs reject `additionalProperties: true` *and* a schema for arbitrary keys — only `false` is permitted, so there is no loose object available. Declaring the union of every key, all optional, is the nearest thing and a stricter one.
- **Size, since that is what failed:** 7,443 characters of schema became **2,372**, with 12 optional properties against a documented limit of 24 and nothing union-typed against a limit of 16. A test pins all three plus a blunt length bound, because the lesson of the 400 is that documented limits were not the binding constraint — headroom is the only real defence.
- **And then this version failed too, in a worse way — see D66.** The flat object did compile, and then produced designs with the shape's own parameters *missing* and other shapes' keys filled in with zeros. Which is the opposite of what a schema is for.
- **Why structured outputs over tool use:** both constrain to a schema, and the docs treat them as alternatives for exactly this. Structured outputs win here because the answer *is* the output — there is no function to call and no loop to run, so a tool would be ceremony around a value.
- **What a schema cannot express here, and so is left to prose and the validator:** numeric bounds (structured outputs support no `minimum`/`maximum`, so a 9,000 mm width passes the schema and is caught by the validator), cross-field rules like a hole fitting inside its plate, and the rule that the first item must be an addition. The instructions state every range; a test asserts the schema carries no `minimum`/`maximum`, so the omission reads as deliberate rather than forgotten.
- **Why the instructions are generated, not written:** every shape, parameter, limit and symbol is read out of the catalogue and the symbol list at call time. A hand-maintained prompt would drift, and the failure mode is the worst kind — the model confidently using a parameter that no longer exists. Tests assert that every shape, every parameter's actual limits, and every symbol appear.
- **Both are pure functions of plain data**, so the page builds them from the catalogue the worker already sends it (D19) and the symbol list it already imports (D53) — no replicad in the page bundle, and both testable without a browser or a kernel.

## D61 — Outline is withheld from the AI (2026-10-30)
- **What:** `AI_EXCLUDED_SHAPES = ["outline"]`. The AI may use the other seven shapes; Outline is named as forbidden in the instructions and has no branch in the schema.
- **Why:** its parameter is SVG path data, and path data written from scratch is the single most likely thing in this app to come out as geometry that looks plausible and is not valid. D50 is the precedent: a self-crossing contour builds, measures a sensible volume, and renders with faces missing. D51's soundness check would catch it, but the useful answer is not to generate it.
- **Why that costs little:** hearts and stars — what people actually ask for — are symbols inside text (D53), which the AI can use freely. An imported drawing is something the user brings; it is not something to invent.
- **Why it is named rather than merely omitted:** a test asserts the instructions say `must NOT use` and name `outline`, so the model does not reconstruct it from the word "outline" appearing in a description.
- **Reversibility:** High, and deliberately one line. When there is a reason to trust generated path data, remove the id.

## D62 — One retry, carrying the validator's exact words; no retry on a build failure (2026-10-30)
- **What:** An answer that fails validation is sent back once, with the validator's message **verbatim** and the JSON that produced it. A second failure is a visible error and the current design untouched. A design that validates but then fails to *build* — a kernel error, or the soundness check of D51 — is shown and not retried.
- **Why verbatim:** the validator's messages already name the item and the field ("Item 1: Cylinder is missing Height."). Paraphrasing them would be a second chance to be wrong about what was actually wrong. A test pins that exact string arriving in the retry.
- **Why only one retry:** a third attempt mostly buys a third variation on the same misunderstanding, and each one costs real money and real seconds. Two attempts is enough to fix a slip and few enough to fail fast on a misunderstanding.
- **Why build errors get no retry in this bite:** a validation error is a precise, local complaint about a named field — exactly the kind of thing a model can act on. A build error is the kernel's, and often geometric rather than structural: *"Item 2 (cut text) removed everything"* needs a different design, not a corrected field. Feeding it back would likely produce another plausible-but-wrong attempt at a price. Showing it and letting the user adjust is both cheaper and more honest about where the judgement should sit.
- **A transport or API failure is never retried either** — a rate limit or a dead dev server is not something a validation error would fix.
- **Nothing is applied until it passes.** The caller holds the current design and replaces it only on success, behind the same confirmation New asks, because it throws away work just as completely.

## D63 — Model and cost (2026-10-30)
- **What:** `claude-sonnet-5-5`, overridable with `ANTHROPIC_MODEL` in `.env.local`. The SDK is `@anthropic-ai/sdk` 1.3.0, **Apache-2.0** — permissive, so within CLAUDE.md's rule; it carries three transitive dependencies.
- **Why Sonnet rather than Opus:** the task is writing a small, heavily-specified JSON document against a schema — not open-ended reasoning. Sonnet 5.5 is strong at that, and at $2/$10 against Opus 5.5's $4/$20 the difference is real at this request shape.
- **How the id was arrived at, because it is the thing most likely to be wrong later:** checked against the models overview on the day, not from memory. Sonnet 5.5 is `claude-sonnet-5-5` at **$2 input / $10 output** per million. My own first attempt at this entry claimed no such id existed and defaulted to `claude-sonnet-5` — wrong, and from a four-month-old cached model table. The lesson is the one CLAUDE.md already states for SDKs and applies at least as strongly here: **model ids and prices are the part of this that goes stale fastest, so read them rather than recall them.** A wrong id is a 404 on the first real request and no mocked test can catch it, which is why `DEFAULT_MODEL` is pinned by a test — not because the test proves the id is right, but so changing it is deliberate.
- **Cost, and it is an estimate** (updated 2026-10-31 for D66, which removed the schema and grew the instructions): `count_tokens` needs a key, so this is measured in characters and converted at roughly 3.5 characters per token. The system instructions are now 8,089 characters (~2,310 tokens) and carry the worked example; there is no schema; a description is ~25 tokens, and a typical three-item answer ~290 tokens out. That is about **2,340 tokens in and 300 out**, which at $2/$10 comes to **roughly $0.008 per generation** — about $0.005 in, $0.003 out. A generation that needs the retry costs about twice that. Note the total barely moved across all three designs: the worked example costs almost exactly what the schema it replaced did, and buys considerably more.
- **The output figure is the soft one.** Adaptive thinking bills as output and is **not measured here** — only the design and the assumptions note are. Sonnet 5.5's default effort is `high`, so real thinking could be several times the 300 visible output tokens, and the true cost is plausibly $0.02–0.03 rather than $0.007. The first few real requests will say; this entry should be corrected with measured `usage` numbers rather than left as the estimate.
- **Watch:** the instructions are now the whole of the input and grow with the shape library. They are a good candidate for prompt caching if this ever gets used in bulk; at a few requests a day it is not worth the cache-write premium.

## D64 — Foreign parameters are dropped at the AI boundary, and reported (2026-10-31)
- **What:** Before an AI-written design reaches the validator, any `params` key that is **not a parameter of the shape that item names** is removed, and every removal is listed in the assumptions note the user reads: `Item 2 (cylinder): ignored topDiameter, holeDiameter, letterHeight`. Nothing else is altered. The validator is untouched and still refuses everything it refused before.
- **Why it was needed:** D60's revised schema describes `params` as one flat object holding the union of all twelve parameter keys, because structured outputs cannot express per-shape sets. So the model does the natural thing and fills in plausible neighbours — a Cylinder arriving with its own `diameter` and `height` plus `topDiameter`, `holeDiameter` and `letterHeight`. The validator refuses it, correctly, and then refuses the retry the same way. Two failures and a penny spent over parameters the app would never have read.
- **This is a deliberate exception to D29, and the only one.** D29's rule is that validation refuses and never repairs, because a loader that quietly substitutes or discards hands back something that is not what the file said — and a part that opens wrong is worse than one that will not open. That reasoning is about **the user's own data**: a file they wrote, or a design they hand-edited, where every field is there on purpose. It does not transfer to a key the model emitted because the schema offered it. Nobody asked for `letterHeight` on a cylinder; there is no intent to preserve.
- **Why it is not silent repair.** The difference between this and loosening the validator is that **every dropped key is named, per item, in the note shown beside the result.** If the user asked for something that quietly vanished, they can see it did. Silent repair is what D29 forbids and this is not that: it is a visible, enumerated exception. The tests pin the note's presence both when the model wrote its own assumptions and when it wrote none, because the note *is* the justification — without it this would simply be D29 broken.
- **Deliberately narrow.** It removes keys; it never adds one, never changes a value, and never reaches any other field. A missing parameter, a number out of range, a wrong type, an unknown shape, a first item that cuts — all still fail, in the unchanged validator, with the same message and the same one retry (D62). Two tests exist purely to pin that: a cylinder missing its height still fails twice, and a 9,000 mm diameter still fails.
- **Where it lives:** `dropForeignParams` in `src/ai/generateDesign.ts` — at the AI boundary, in the one module whose job is already deciding whether to believe the model. It is pure and does not mutate its input, because the raw reply is kept for the details section. It is not in `designFile.ts` and must not move there: the moment this is reachable from the file loader, D29 is gone.
- **The other half of the fix is prevention:** each shape's section in the generated instructions now ends with the complete list of keys its `params` may contain, and the format section says parameter names are not shared between shapes. Generated from the catalogue like everything else (D60), so a new shape gets its line automatically. Dropping strays is the safety net, not the plan.
- **Reversibility:** High. If structured outputs ever gain per-shape sets — or a `oneOf` that compiles — the schema can describe this again and the function becomes dead code to delete.

## D65 — The raw replies are visible on a failure (2026-10-31)
- **What:** A collapsed "Show details" section under the AI bar holds each attempt's reply text verbatim, with the reason each was rejected. Open automatically when a generation fails, collapsed when it succeeds.
- **Why:** The first two real failures of this feature were both diagnosed from the error message alone, and both took a guess. `Item 2: Cylinder has no parameter topDiameter or holeDiameter or letterHeight.` says what the validator thought; it does not show what the model actually wrote, which is what you need to decide whether the schema, the instructions or the model is at fault. Fail fast and visibly is already the rule here (CLAUDE.md); this extends it from "say that it broke" to "show the evidence".
- **Kept on success too, collapsed:** a design can be valid and still not what was asked for, and that is the other case where the reply is worth reading.
- **Why there is nothing to redact:** the endpoint returns `{text}` and nothing else — no headers, no model echo, no key, by construction (D59). The transcript is that text plus our own rejection messages. A test asserts the transcript contains no `sk-ant-`, `x-api-key`, `authorization` or `ANTHROPIC_API_KEY`, because this is now the one place such a thing would be shown to a human if it ever did leak.
- **It paid for itself within a day.** D66's diagnosis was only possible because of this panel. The error message alone — `Cylinder has no parameter topDiameter or holeDiameter or letterHeight` — pointed squarely at the wrong culprit, the foreign keys. The raw replies showed what actually mattered: those keys were zeros, the note was `"x"`, and the shape's *own* parameter was missing. Three facts the message did not contain, and the fix turned on all three.
- **Written with `textContent`,** not `innerHTML`: the reply is attacker-adjacent text in the sense that it is not ours, and a design full of angle brackets should read as text.
- **Dev-only by construction**, since the whole feature is (D59) — no separate gate needed.

## D66 — Structured outputs dropped; plain JSON, a worked example, and the validator (2026-10-31, supersedes D60)
- **What:** The request no longer sets `output_config`, and there is no schema on the wire at all. The instructions describe the envelope, list each shape's closed set of parameter keys, and carry **one complete worked example**. The reply is ordinary JSON; `readAnswer` parses it, tolerating a code fence or a sentence of preamble; `designFile.ts` is the gate. A reply that will not parse is treated exactly like a design that will not validate — same single retry (D62), with the parse error sent back.
- **Why: two real failures, and the second one is the interesting one.** The per-shape schema was refused outright (`the compiled grammar is too large`). The flat schema that replaced it compiled fine and then produced this, twice, for *"a 60 x 20 x 8 mm name tag that says JACK ★ with a 4 mm keychain hole at the left end"*:
  - attempt 1: no text item at all; a cylinder carrying `topDiameter: 0`, `holeDiameter: 0`, `text: ""`, `letterHeight: 0`; the cylinder's own `height` **missing**; `"assumptions": "x"`.
  - attempt 2: cylinder still missing `height`; the text item missing `depth`.
- **The mechanism, which is worse than "the schema steered it badly".** The flat `params` object declares its keys in catalogue order: `width`(1), `depth`(2), `height`(3), `diameter`(4), `bottomDiameter`(5), `topDiameter`(6), `side`(7), `acrossFlats`(8), `holeDiameter`(9), `text`(10), `letterHeight`(11), `font`(12). Compare each shape's own parameter order against those positions:
  - Box — `width, depth, height` → 1, 2, 3. Monotonic. **Box was correct in both attempts.**
  - Cylinder — `diameter, height` → 4, then **3**. Runs backwards. **`height` missing in both attempts.**
  - Text — `text, letterHeight, depth, font` → 10, 11, then **2**, 12. Runs backwards at `depth`. **`depth` missing.**

  Every item that failed is one whose natural parameter order runs backwards through the flat declaration order, and the one shape that is monotonic is the one shape that came out right — twice. That is the signature of a compiled grammar admitting optional properties only in declaration order, which is the standard way to compile an optional-property object without combinatorial blow-up. Having written `diameter`, the model **could not then write `height`** — not "forgot to", *could not*. The zero-filled foreign keys and the one-character `"assumptions": "x"` are the same thing from the other side: a model satisfying a grammar rather than composing an answer.
- **This is inference, not proof.** The compiled grammar is not observable from here. But it is falsifiable: it predicts Cone and both prisms fail identically (all run backwards through `height`), while Sphere and Plate with hole work. Nothing in the two real replies contradicts it, and it explains the thing that otherwise needs explaining — why strengthening the instructions (the D64 round) changed nothing at all. No prompt makes a model emit a token the grammar forbids.
- **Why dropping it is not a compromise.** Every guarantee the schema bought — right types, a valid `shapeId`, no invented keys — `designFile.ts` already enforces, strictly, naming the item and the field, with a retry to fix it. The schema was never load-bearing for **correctness**; it was load-bearing for **efficiency**, in retries not spent. It was demonstrably causing retries rather than preventing them. Removing it removes a component whose value had gone negative.
- **The alternative considered and declined:** `$defs` + `$ref`, one definition per shape inside an `anyOf`. It expresses the truth exactly and `$ref` is supported. Declined because it is a second bet on grammar compilation after a 400, the per-shape `anyOf` is precisely the shape that already failed, and `$ref` shrinks schema *text* rather than necessarily grammar size. If plain JSON ever proves unreliable, this is the next thing to try — not the first.
- **What replaces the schema's work:**
  - **The worked example.** One complete request-and-answer pair, showing the envelope, an engraving at z = H − D, a through hole started below z = 0, a symbol inside a line of text, and each `params` holding exactly its own shape's keys. It is exported as **data**, and a test puts it through the real validator — because an example that does not itself load teaches the wrong format, and that is the one error in a prompt no careful wording survives. Further tests pin that it survives `dropForeignParams` unchanged, that its keys match the catalogue, and that its assumptions note is real prose rather than a placeholder.
  - **Closed key lists per shape**, generated from the catalogue, stating both failure modes explicitly: do not leave out one of the shape's own parameters, and do not pad `params` with another shape's keys set to 0 or `""`.
  - **A tolerant reader.** `readAnswer` strips a code fence and trims prose either side of the object before parsing. Nothing enforces bare JSON now, and spending the one retry on a stray "Here you go:" would be absurd. Genuinely malformed replies still fail, and the message tells the model to send bare JSON — because that message is what it gets on the retry.
- **What this costs, honestly:** a wrong type or a bogus `shapeId` is now possible where the grammar made it impossible, and the first line of defence is prose. That is a real regression in prevention. It is acceptable because detection is unchanged and complete — the validator is as strict as it ever was (D29) — and because prevention that makes valid answers unreachable is worse than no prevention at all.
- **D64 and D65 stay.** `dropForeignParams` exists because the flat schema offered foreign keys, and that cause is gone; it is kept because nothing stops a free-writing model from adding a stray key and the cost is one pass over the items. The details panel (D65) is what made this diagnosis possible at all — the error message alone said `Cylinder has no parameter topDiameter`, which pointed at the wrong culprit. The raw replies are what showed the zeros, the `"x"`, and the missing keys.
- **Reversibility:** High, and the deleted code is small — `designSchema.ts` became `aiAnswer.ts` with only the reader left. Reinstating a schema means writing `buildDesignSchema` again, and D60 is kept in full so that the two failure modes are on the record before anyone tries.

## D67 — A refusal is not a failure (2026-12-14)
- **The bug, and it was on the record as a pending issue:** typing a character the chosen font has no glyph for produced `Kernel error: Could not build the design: Noto Sans has no glyph for "☃" (U+2603), character 6 of 6…`. Everything after the second colon is a good message — it names the character, its position, and what to do. Everything before it says the kernel crashed, which it did not. The same was true of a cut that removed everything, text that is only spaces, and an outline that crosses itself: ordinary refusals, all announced as the app falling over.
- **What:** `src/refusal.ts` defines `DesignRefusal` and `refuse(message)`. Every place that declines to build something the user asked for now refuses instead of throwing a plain `Error` — the four guards in `build.ts`, `assertShapeIsSound` (D51), the six in `textLayout.ts` (D38 among them), and the seven in `drawOutline.ts`. Anything else — an OpenCascade exception, a failed WASM load, an unknown shape id that should never have got past the validator — stays a plain `Error`.
- **Where the line is drawn:** in the worker, in `fail()`, because `instanceof` does not survive `postMessage`. A refusal crosses as `kind: "refusal"` with no context prefix and no stack; a failure crosses as `kind: "failure"` with both. "Could not build the design: The text is only spaces" says the same thing twice, the second time more usefully.
- **What the page does with it:** status line reads **Not built** in amber rather than **Failed** in red, and the panel shows the message as prose with one added sentence — *"The last design that built is still on screen."* That sentence is the point. The viewport deliberately keeps the last good part so the message has something to be read against (D25's reasoning), which also means what is on screen looks like an answer unless something says otherwise.
- **Why not a flag on the error, or a message prefix:** a subclass is checkable at the one place that has to decide, and it cannot be got wrong by forgetting to pass something along. A prefix convention is a rule a future call site silently breaks.
- **What the tests pin:** the *class*, not the message — six refusal paths including the ☃ repro, and one fault of ours (an unknown shape id) that must **not** be dressed up as a refusal. The old message assertions are untouched and still pass, which is the point: the messages were already right.
- **Reversibility:** High. One module, one `isRefusal` branch in the worker, one in the page.

## D68 — The part says how big it is, and the bed is advice (2026-12-14)
- **What:** A build now reports `sizeMm` alongside the volume, read off the exact solid's bounding box. The header shows `24,000 mm³ · 40 × 30 × 20 mm`. If a dimension is past the A1's 256 mm bed, a notice says so, names the axes, and states that the part still exports.
- **Why the size at all:** it is the number you actually check before printing, and until now the only way to get it was to export and look in the slicer. It also costs nothing — the bounding box is already queried on every build to re-seat the part on z = 0 (D21).
- **Why advice and not a limit:** an oversized part can be scaled or split in the slicer, and whether that is a problem is the user's call. Same reasoning as D39's printability warnings, and the message has to say "still exports" or it reads like a wall.
- **Why one `printer.ts`:** the bed was three numbers — `MAX_MM` in the shape library, `POSITION_LIMIT_MM` in the design format, and whatever the advice would have hard-coded. Now it is `BED_SIZE_MM`, named once, imported by all three. D48's lesson about a shared threshold, applied before it had a chance to drift. The module is pure arithmetic with no replicad in it, so the page, the worker and the tests all import it.
- **Volume formatting changed too:** `toFixed(3)` on a 40 mm cube read `64000.000`. Now it is thousands-separated with three decimals under 100 mm³ and two above, so small parts keep the precision that tells you something and large ones stop showing six digits of noise.
- **The 0.001 mm slack:** a part designed at exactly 256 mm measures 256 plus or minus a hair after a boolean, and warning that a 256 mm part will not fit a 256 mm bed is noise. Pinned by a test at both 256 and 256.0005.
- **Watch:** the advice withdraws itself when the design shrinks back under the bed, which needs the page to remember it was showing it — otherwise either it sticks around or clearing it wipes a notice about something else the user still needs to read.

## D69 — The worker's realm is stripped of its capabilities, not policed (2026-12-14)
- **What:** `src/script/sandbox.ts`. Once the kernel and the fonts have loaded — the only things in the worker that legitimately need the network, and they need it once — `harden()` removes `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `Request`, `Response`, `indexedDB`, `caches`, `Worker`, `SharedWorker`, `BroadcastChannel`, `MessageChannel`, `postMessage`, `addEventListener`, `eval` and `navigator.sendBeacon` from the realm, and freezes the built-in prototypes.
- **Why this way round:** a JavaScript sandbox written in an afternoon is not one anybody should trust. So the design assumes the opposite — that a determined script can run whatever JavaScript it likes inside the worker — and removes anything there worth reaching. A capability that is gone is gone for imported code, for code built from strings, and for code we have not thought of.
- **What this actually protects:** the dev server next door holds an API key. An open proxy to a paid API is the only thing here anyone would want, and `fetch` is how they would want it. Second: the page trusts worker messages completely — a forged `result` or `stl` would be believed — and `postMessage` is captured by the worker before hardening and then removed, so a script cannot speak to the page at all.
- **`Function` could not be removed, and that is the most important line in the file.** It was on the list; `hardening.integration.test.ts` then reported `ReferenceError: Function is not defined` from inside `new gp_Vec`, because replicad's OpenCascade build calls the global at runtime to make the bridging constructor for every class it returns. Five of its six geometry tests failed at once. It was never much of a wall anyway — `Object.constructor` **is** the `Function` constructor, and nothing short of a separate realm takes that away — so removing it would have stopped a careless script and not a hostile one.
- **The residual hole, stated rather than glossed:** with `Function` reachable, a hostile script can write `import(...)` without the token appearing in its own source, which is the one thing the source check exists to stop. So dynamic import of a remote URL remains possible, and it can both load code and carry data out in a URL. What that is worth is small — the worker holds no secret, the key is in the dev server and unreachable, and the only data to take is the design the user is looking at. Closing it properly needs a `script-src 'self'` Content-Security-Policy on the worker's own response, which the dev server could set and a static host would have to be configured for. **Worth doing before this is ever hosted for anyone else.**
- **Why the integration test is its own file:** it wrecks the realm it runs in. Vitest isolates files, so that is contained — but only while it stays alone.
- **Reversibility:** High. One module, one call in the worker.

## D70 — Nothing is allowed to hang silently (2026-12-14)
- **The bug, found by AK while this was half-built:** the page sat on "Starting…" for ten minutes with an empty sidebar, an empty viewport and no message. Two causes at once: the dev server had re-bundled its dependencies under an open tab, so every module in the graph 504'd and `main.ts` never ran at all; and separately, `main.ts` was asking for an element the markup did not yet have, which threw at module load.
- **What:** four separate waits, because four different things go wrong.
  - **The app's own JavaScript never runs.** A watchdog in `index.html`, as a *classic* script with no imports of its own — the only code that can speak when the module graph is dead. If `main.ts` has not set `window.__browserCadAlive` within 15 seconds, or a module import rejects, or a script tag fails to load, it fills the error panel with the three things to actually try.
  - **The kernel never loads.** 60 seconds, then a visible error. It is a 23 MB WebAssembly download, so the wait is generous and the message says so.
  - **A build never finishes.** 30 seconds, then the worker is **terminated** and replaced. This is the only thing that stops a script with `while (true)` in it: JavaScript cannot interrupt itself, and `terminate()` stops the thread mid-loop. The replacement deliberately does not rebuild — the design that hung the last worker would hang this one — and the next edit starts a build by itself.
  - **A rehearsal never finishes.** The same, at 30 seconds, since a generated script nobody has read is where a runaway loop is most likely.
- **Why the page and not the worker:** the worker cannot report its own hang, and the page cannot report a module graph that never ran. Each watchdog has to live outside the thing it watches.
- **What stops a repeat of the element bug:** `src/ui/markup.test.ts` reads both files as text and asserts that every `requireElement("#id")` in `main.ts` has a matching `id` in `index.html`. No DOM library — the question is whether one file mentions what the other asks for, and string matching answers it exactly (the reasoning of D43).

## D71 — A design can be a script, run in the worker (2026-12-14)
- **What:** `src/script/`. A design is now either a list of library items or a script: JavaScript, run in the kernel worker against a curated API, returning one solid. Sketches, extrude, revolve, loft, booleans, **fillet, chamfer, shell**, patterns, mirror, and rotation about any axis.
- **Why, in one sentence:** the item lane cannot express a fillet, and a part without fillets looks like a part made of blocks. Everything else here follows from wanting that.
- **A facade, not replicad itself.** The wrappers keep the real objects in module-private `WeakMap`s, which a script has no name for. Three reasons, in order: a script must not hold `.wrapped`, from which all of OpenCascade is reachable and most of it will crash the WebAssembly instance; a small surface is a describable one, and the same description feeds the sidebar's help and Claude's instructions; and conventions — millimetres, Z up, centred on the origin, sitting on z = 0 — can be enforced rather than requested.
- **Every operation works on copies, and that was found by a test, not by thinking.** replicad treats a boolean or a transform as taking ownership: `a.fuse(b)` deletes both operands. So the obvious `a.add(a.mirror("YZ"))` failed with "This object has been deleted". Nobody writing a script should have to know that, so each operation clones first and the wrapper's own object is never consumed. The cost is one topological copy per operation, which is pointers rather than geometry.
- **A selector that matches nothing is refused.** Left to itself replicad returns the shape unchanged, so `fillet(2, e => e.atZ(99))` produces a part that looks right in outline with the rounding silently absent — the exact failure D51 exists to prevent. Counting the matches first costs one pass and turns it into a message.
- **The validator does not judge a script.** `designFile.ts` checks that the source is a string of sane length and the stored parameters are numbers, and stops. Whether a script parses, returns a solid, or builds something sound is only knowable by running it, and a second opinion in the page could only ever be a worse one.
- **Two layers catch a bad fillet, and both are needed.** Asked for an 8 mm fillet on a 10 mm plate, OpenCascade does not fail: it returns a shape whose volume is *larger* than the solid it was filleting (16,812 mm³ against 10,987 mm³ at a legal 4 mm) and reports the geometry invalid only when asked. So the API refuses what the kernel throws on, and D51's soundness check refuses what it silently botches.
- **Reversibility:** Medium. The format carries scripts now, so saved files depend on it.

## D72 — Format version 2, and version 1 files are upgraded (2026-12-14)
- **What:** `DESIGN_VERSION` goes to 2, and a design is a union: `{version, items}` or `{version, script}`. A version-1 file is read and handed back as version 2.
- **Why a union rather than one type with two optional fields:** every place that reads a design now has to say which kind it is dealing with, and the compiler found all of them. That is how this change was made without guessing where `design.items` had been assumed — the answer was seventeen places in one file.
- **Why bump at all,** when D28's rule is to bump only when an older file would be *wrong*: a version-1 file is not wrong, which is why it is upgraded rather than refused. The bump is for the other direction. A file with a script in it, opened by a build from before this change, is refused by the version check with a message about versions — rather than by the unknown-field check complaining about `script`, which is accurate and tells the reader nothing.
- **The upgrade is as small as an upgrade can be:** nothing about an item changed meaning, so only the number changes. It is the route D28 left open, used for the first time, and `restoreAutosave` goes through it too — anyone with the app already open has a version-1 entry in their browser, and refusing it would lose their work for nothing.
- **A script claiming version 1 is refused**, because the version field has to be right about what the file contains.

## D73 — Two sidebars, not one sidebar with two moods (2026-12-14)
- **What:** `designControls.ts` owns the item lane and knows only `ItemDesign`; `scriptControls.ts` owns the script lane and knows only `ScriptDesign`. The page puts exactly one on screen and asks either for the same five things.
- **Why:** the two share no controls at all — an item list and a code editor have nothing in common — and a component that can be in two modes is where "the item list still says Box" bugs come from. D52 found one of those the hard way.
- **Switching to Script converts what you have.** `fromItems.ts` writes the script that builds the same part, so the lane opens on something that already works rather than on a blank page — which is also the only honest migration path, since the item lane cannot do fillets. An imported outline is the one thing it cannot convert: path data has no home in the script API, so the conversion is refused, says why, and offers the example script instead rather than leaving the lane unreachable.
- **Switching back to Shapes cannot convert.** A script is code; nothing can work out which library shapes it was trying to be. So it asks first and then starts fresh.
- **A lane's controls are destroyed on the way out**, timers included: a pending debounce would otherwise fire a change for a design that is no longer on screen.

## D74 — Claude writes scripts, not JSON (2026-12-14, revises D58)
- **What:** the AI produces a script, in a fenced code block, with its assumptions as prose outside the fence. The JSON contract — `readAnswer`, `dropForeignParams`, the generated schema before them — is gone.
- **Why this is not a return to D16:** D16 proposed generating replicad code with no sandbox and "the volume looks plausible" as the guardrail. What exists now is a curated API that cannot reach the kernel's internals, a realm with no network (D69), a watchdog that can kill a runaway (D70), and the soundness check of D51. D58 was right to refuse the 2026-10-30 version of this and would be wrong to refuse this one.
- **Why not keep both:** two prompts and two contracts to maintain, and the JSON one can express strictly less. D66's lesson was that fewer moving parts beat cleverly constrained ones.
- **A fence rather than JSON, deliberately.** A script is multi-line code full of quotes and braces; asking a model to escape all of that inside a JSON string invites the failure where the geometry is right and the backslashes are wrong. Models produce fenced code without being asked, so the format needing no effort is the one least likely to be got wrong. The reader tolerates any language tag, prose on both sides, and no fence at all when the reply is plainly a script.
- **The instructions are generated from `apiDocs.ts`**, the same data the sidebar's help panel is built from, so a function added to the API reaches the model without anyone updating a prompt — and one that was never implemented cannot be advertised. A test asserts every documented signature appears.
- **The worked example is run through the real kernel by a test, and the first version of it failed.** It ended `plate.cut(name).fillet(0.8, …)`, and filleting a face *after* lettering has been engraved into it hits every letter outline and fails. One example is all the model is shown, so a broken one teaches the wrong thing on every request. Fixed by filleting before the cut — and the lesson was added to the instructions, where it belongs.
- **Measured, not assumed:** four live descriptions — a name tag, a broom-handle bracket, a bowl, a hexagonal pen pot — each produced a sound, correctly-sized part on the **first** attempt, using parameters, notes, selectors, `revolve` and `offset` unprompted.

## D75 — The kernel is asked whether a script builds, before anything is applied (2026-12-14, revises D62)
- **What:** a `tryScript` request. The page asks the worker to build a generated script and throw the result away; only then is it applied. A failure is sent back to the model for one retry, carrying the kernel's own words.
- **Why D62 has to change:** it said a build error gets no retry, because a kernel error needs a different design rather than a corrected field. That was right about JSON items and wrong about scripts. "A fillet radius must be smaller than half the thinnest wall" is *exactly* what a model fixes on being told, and it is the most common way a generated script fails. The reasoning behind the old rule — that a validation error is precise and local while a build error is geometric — no longer divides the cases, because for a script the build **is** the validation.
- **The other half of the reason:** without this, a script that does not build still replaces the user's design, and they watch it fail. Trying it first means the current design is never lost to a bad answer.
- **A refusal is reported as a result, not an error.** "It does not build, and this is why" is the answer the caller asked for, so it comes back on the result channel; only something genuinely unexpected goes to the error channel.
- **Still one retry, and still none for transport failures.** A rate limit is not something a geometry error would fix.
- **The rehearsal has its own watchdog** (D70), since a generated script nobody has read is the most likely place for a loop that never ends.

## D76 — Three benchmarks, with a bar each (2026-12-14)

The goal grew on 2026-12-14: not only precise parts and blobby toys, but
**freeform, non-symmetric shapes — a shoe** — with surfaces that stay editable
and, eventually, can be pushed and pulled with the mouse. A goal that broad
needs something to measure against, so these three are the yardstick for every
milestone from here. Each is a thing to actually make in the app, and each has a
bar that can be checked rather than argued about.

### B1 — A shoe sole and simple upper, men's US 9, editable
- **Dimensions:** US 9 is a 27.0 cm foot; a last for it is about 28.5 cm. The
  sole must measure 285 mm ± 3 mm long and 100 mm ± 3 mm at the widest.
- **Editable:** length, width, toe shape (round / square / pointed), and heel
  height are parameters. Changing one rebuilds in under 10 seconds.
- **Shape:** the sole is a closed solid with a flat bed-facing underside and a
  contoured footbed; it is **not** symmetric about its long axis — the medial
  (inner) and lateral (outer) sides differ, as a real last does. The upper is a
  shell of controllable thickness joined to it.
- **Sound:** watertight, passes the existing soundness checks, exports an STL.
- **Printable:** see D78 — at 285 mm it does not fit the A1 bed squarely, but it
  does fit turned about 45°, which the app has to work out and say.

### B2 — A cartoon-style animal figure
- **Recognisable:** head, body, four limbs, ears and a tail, in proportions a
  person would call a cartoon animal rather than a diagram.
- **Smooth:** the joins between limbs and body are blended, not stepped. No
  visible facet larger than 0.5 mm on a 100 mm figure.
- **Editable:** head size, leg length and body length are parameters.
- **Sound and printable:** watertight, under 150 mm tall, and standing without
  support under the body.

### B3 — An ergonomic handle or grip that fits a hand
- **Fits:** 100–110 mm grip circumference at the widest, which is an average
  adult hand.
- **Shape:** a non-circular cross-section swept along a *curved* axis, with
  finger scallops — not a straight extruded cylinder.
- **Editable:** length, girth, scallop depth and spacing are parameters.
- **Sound and printable:** watertight, with a flat face or a split plane so it
  prints without support.

### Where each milestone stands against them

Honest judgement, not measurement — the figures are my estimate of how much of
each bar is met, and they are the reason for the reordering in D77.

| | B1 shoe | B2 animal | B3 grip |
|---|---|---|---|
| **M2, as built** | ~25% | ~15% | ~40% |
| M3 as *originally* planned (SDF/metaballs) | ~35% | ~70% | ~80% |
| **M3 as revised** (freeform curves and lofting) | ~75% | ~40% | ~85% |
| **M4** (mesh lane, subdivision surfaces, blending) | ~85% | ~85% | ~95% |
| **M5** (drag to edit) | ~95% | ~90% | ~95% |

**What M2 is missing for B1**, concretely: there is no way to draw a smooth
curve through a list of points, so a shoe outline cannot be stated; `loft` only
stacks sections in Z, so a shape whose sections march along X cannot be built;
and nothing lets one section be offset sideways from the next, which is what
makes a last asymmetric. Those three gaps are most of M3.

**What SDF alone would not have fixed:** a metaball shoe is a blob roughly the
shape of a shoe. It has no stations to adjust, no way to say "the widest point
is 62% along", and marching-cubes output is not editable afterwards. That is why
it moved.

## D77 — Freeform first: the milestone order changes (2026-12-14)

**What changed.** M3 was going to be an organic lane built on signed-distance
functions and metaballs, meshed with `manifold-3d`. Against D76's benchmarks
that is the wrong thing first: it is excellent for B2 and B3 and weak on B1,
which is the headline. So the order becomes:

- **M3 — Freeform curves and lofting (exact).** Smooth curves through points,
  closed smooth sections, lofting through many sections along any axis with each
  section placed independently, and a worked parametric shoe last. Exact
  geometry throughout: OpenCascade is already a NURBS kernel and replicad
  already exposes `drawPointsInterpolation` and `loftWith`.
- **M4 — The mesh lane: subdivision surfaces and blending.** `manifold-3d` as
  the mesh backbone, Catmull–Clark subdivision from an editable control cage,
  and the SDF blending primitives that were going to be M3. This is what makes
  B2 work and what gives B1 an organic upper.
- **M5 — Direct manipulation.** Dragging control points of a cage or a loft
  section in the viewport, with a live rebuild. The "push and pull" ask.
- **M6 — Printing and product.** 3MF, material advice, named projects, undo,
  hosting-ready endpoint. The adversarial review of the AI and sandbox runs
  before this one.

That is one milestone more than the original plan. Saying so rather than
pretending five still covers it.

### The four candidate techniques, and why this order

**1. Lofting through many sketched sections — chosen, first.**
It is how shoe lasts and boat hulls have been designed for a century: draw the
cross-sections, skin them. It is *parametric by construction* — each station is
a function of the length, width and toe shape — which is exactly what "editable"
means in B1. OpenCascade produces an exact B-spline surface through the
sections, so the result is a real solid that fillets, shells and booleans work
on. replicad has the pieces already (`drawPointsInterpolation`, `loftWith`,
`sketchOnPlane` with an offset), so this is reach, not research.
*Limitation:* a loft interpolates between sections and nothing else. Local
detail — a lace eyelet, a thumb scallop — has to be added as a separate feature.

**2. Subdivision surfaces with a control cage — chosen, second.**
A coarse cage of quads, smoothed by Catmull–Clark. This is what people actually
use for characters and shoes in Blender, for a reason: the cage is small enough
to edit by hand and the surface is smooth however much you bend it. It is also
**the natural thing to drag with a mouse**, which makes it the foundation M5
needs rather than a parallel effort. Catmull–Clark is a published algorithm I
can implement directly in TypeScript — a few hundred lines, no dependency, no
licence question.
*Limitation:* the output is a mesh, not exact geometry, so fillets and shells do
not apply to it and it meets the exact world only through booleans.

**3. NURBS surfaces with a control net — rejected for now.**
OpenCascade supports them fully (`Geom_BSplineSurface`,
`GeomAPI_PointsToBSplineSurface`), but **replicad does not expose surface
construction at all** — only curves. Using them means writing OpenCascade
through its Emscripten bindings by hand, allocating and freeing C++ objects from
TypeScript, which is a large amount of delicate work for something lofting
already gives us: a loft through sections *is* a NURBS surface. Revisit only if
lofting proves too coarse for something B1 needs.

**4. Direct mesh sculpting (brush-based push and pull) — rejected as the route.**
Dense-mesh sculpting with brushes needs dynamic topology, a spatial index and a
lot of interaction design, and it produces something with no parameters at all —
the opposite of "editable". Dragging a subdivision cage point gives most of the
feel for a fraction of the work and keeps the model editable afterwards. If the
real want turns out to be clay-like sculpting, that is a later and separate
thing.

### What this costs

`manifold-3d` was installed, measured and then removed again, because it belongs
to M4 and an unused dependency rots. The measurements are worth keeping:
`Manifold.levelSet` meshes a 40 mm ball at 1 mm edge length in **69 ms** to
27,000 triangles with a **0.07%** volume error, and at 0.5 mm in 414 ms to
109,000 triangles at 0.02%. Booleans on those meshes take about **1 ms**. Its
`Mesh` hands back `Float32Array` positions and `Uint32Array` indices, which is
exactly the `PartMesh` the viewport already consumes (D11). Apache-2.0, no
transitive dependencies, pure WebAssembly — so no exposure to Windows
Application Control.

## D78 — What the A1 can actually print, and the footprint arithmetic that follows (2026-12-14, corrected the same day)

The benchmarks of D76 are the first designs whose *printing* constrains the
*modelling*, so the constraints belong on the record.

### A shoe sole does fit the bed — but only turned, and only because it is not a rectangle

**The first version of this entry was wrong, and the way it was wrong is the
useful part.** It reasoned about the sole's *bounding rectangle*: 285 × 100 mm,
which at 45° needs `(285 + 100)/√2 = 272 mm` each way, past the 256 mm bed. It
concluded that a sole must be sawn in half, and the app said so.

AK pointed out that a sole is not a rectangle. It is narrow and rounded at the
heel and at the toe — exactly where a diagonal placement needs the room — so a
rectangle is a model of something with material at its corners that a sole does
not have. Measured on a realistic US 9 outline (285 mm long, 100 mm at the ball,
62 mm at the heel, asymmetric through the arch):

| | at 0° | best angle |
|---|---|---|
| bounding rectangle | 285 × 100 | **272.2 × 272.2** at 45° — does not fit |
| real outline | 285 × 100 | **222.7 × 222.7** at 45° — fits, with 33 mm to spare |

So a US 9 sole prints in one piece, laid across the bed diagonally. The
rectangle rule was wrong in the expensive direction: it would have had a part cut
in two for nothing.

### What the app does about it

`bedFit` asks the question of the part's **actual footprint** — the convex hull
of its outline, taken from the display mesh's vertices — and searches rotations
for one where the axis-aligned box fits. Three answers: fits as it stands, fits
turned (and it reports the angle, counter-clockwise, because the slicer will not
find it for you), or does not fit at any angle and needs splitting.

- **Why the convex hull is enough, and not an approximation of the wrong thing:**
  the axis-aligned box around a set of points is the box around its convex hull,
  at every angle. A part with a concave waist has a hull slightly larger than
  itself — so a hull that fits means the part fits, which is the direction to be
  wrong in.
- **Why it is cheap enough to run on every build:** the hull would otherwise mean
  sorting every vertex of the display mesh, tens of thousands of them. Akl and
  Toussaint's filter — discard anything inside the quadrilateral of the four
  extreme points — removes almost all of them first.
- **The search** is a degree at a time over the 0–90° that matters, then a
  hundredth of a degree around the winner. The error from sampling is bounded by
  the extent times the step in radians, so that is accurate to well under a
  tenth of a millimetre on a part the size of the bed.
- **Without a footprint** — nothing has built yet, or a caller that has only a
  size — it falls back to the bounding rectangle, which is pessimistic and
  honestly so.

**Splitting a part is therefore not a requirement for B1.** It stays a good idea
for M6, because something will eventually be too big, but no benchmark needs it.

### Material, for each benchmark

- **A shoe sole wants TPU**, not PLA. The A1 has a direct-drive extruder, which
  is what makes flexible filament practical on it; Bambu sell TPU 95A for the
  A1. Two things to know: print it slowly (roughly 20–30 mm/s), and feed it from
  an **external spool rather than the AMS lite** — the AMS lite handles only
  Bambu's own "TPU for AMS" variant, and ordinary 95A will jam it. *Check the
  profile in Bambu Studio rather than taking this paragraph as gospel; it is
  from documentation, not from this machine.*
- **An upper** in TPU too, if it is to flex; otherwise PLA for a display piece.
- **A cartoon animal** is ordinary PLA. Standing it up without support under the
  body is a modelling decision, not a slicer one, which is why B2's bar mentions
  it.
- **A grip** can be either: PLA for a tool handle, TPU for something held
  tightly. A flat face or a split plane matters more than the material — a grip
  printed on its curved side needs support everywhere.

### What this means for the modelling work

- **Wall thickness** of 1.2 mm (three passes of a 0.4 mm nozzle) is the floor
  for anything structural, and TPU wants more.
- **Splitting a part** is *not* needed for B1, which was the first version of
  this entry's mistake. A way to cut a design along a plane and keep both halves
  is still worth having in M6, for the day something genuinely does not fit.
- **Nothing here changes the geometry kernel.** It changes what the app should
  say, and when.

## D79 — Freeform is lofting through sections, and the three things that were missing (2026-12-14)

**What:** `curve(points)` draws a smooth closed outline through a list of
points, and `loft` gained an axis, a per-section station, and a per-section
offset, scale and turn.

**Why those three and not others.** D76 named exactly what stood between M2 and
a shoe, and it was not a want of cleverness:

1. **No way to state a freeform outline.** Every sketch function produced a
   rectangle, a circle, a polygon or a polyline. A sole's outline is none of
   those. `curve` interpolates a B-spline through the points and closes it
   smoothly, so the result is an *exact* curve — it lofts, fillets and shells
   like anything else, which a many-sided polygon would not.
2. **Loft only stacked sections in Z.** A shoe's stations run heel to toe.
   `{ axis: "X" }` puts the sections in the YZ plane, where a section's own x is
   the part's width and its y is the part's height — which is how anybody draws a
   cross-section anyway.
3. **No section could be offset from the next.** This is the one that makes a
   shape *asymmetric*, and it is the difference between a last and a lozenge. A
   real last's stations do not share a centreline: the medial side carries more
   width through the arch. `offset: [a, b]` shifts a section within its own
   plane.

**Why lofting rather than NURBS surfaces or sculpting** is argued in D77. The
short version: it is how lasts and hulls have always been drawn, OpenCascade's
answer is an exact B-spline surface, and every station stays a function of the
part's parameters — so the result is still editable, which sculpting output is
not.

**Measured, not assumed.** The axis mapping was checked by lofting the same two
20 × 10 sections 50 apart along each axis and confirming the part comes out
50 × 20 × 10, 20 × 50 × 10 and 20 × 10 × 50 with the volume exactly 10,000 mm³
each time. `curve` was checked by interpolating a ring of points and watching it
converge on a circle: four points undershoot by 9.3%, sixteen by 0.15%, always
*under*, because a spline cuts the corner between widely-spaced points.

**What is still missing:** sweeping a section along a 3D path. A loft through
stations placed along a curve does the same job with more control, which is how
the grip's curved axis is built, so there has been no need for it.

## D80 — The display mesh is tessellated in proportion to the part (2026-12-14, revises D14's display figure)

**The bug, found by profiling the shoe benchmark rather than by guessing.**
Building the whole shoe took about nine seconds, and the geometry was not the
problem: `runDesignScript` took **39 ms** for the sole, and `toPartMesh` took
**2,056 ms** and produced **124,000 triangles**. For the shoe with its vamp:
5.3 seconds of geometry against 3.5 seconds of tessellation and **222,230
triangles**. Every keystroke paid it, and the browser then had to upload and
draw all of it.

**The cause:** the display tolerance was a flat 0.01 mm, chosen when the only
curve in the app was a 5 mm hole in a 40 mm plate, where it costs nothing. A
chord tolerance is an *absolute* length, so on a 285 mm doubly-curved surface it
asks for a hundred times the detail it was ever meant to give.

**What:** the display tolerance is now `max(0.01 mm, longest dimension / 4000)`.
A 40 mm part lands on the 0.01 mm floor and is tessellated exactly as before; a
285 mm part gets 0.071 mm, about a fifth of a nozzle width and invisible at any
zoom the part fits in. The benchmark suite went from 122 seconds to 61.

**What is deliberately unchanged:**
- **The angular tolerance**, at 0.1 rad. It is what keeps a small bore round; a
  2 mm hole in a 300 mm part would be a hexagon if only the chord limit had a
  say.
- **The STL tolerance**, at 0.005 mm absolute (D17). Those bytes are the part,
  not a picture of it, and 5 µm is already settled as far more than enough. The
  export is the one place where a fixed figure is right.

**Watch:** this makes the on-screen mesh coarser for large parts, and the mesh
soundness check (D51) runs on those same triangles. A coarser mesh is still
closed — tessellation does not open holes — but if a future check cares about
absolute vertex spacing it will need to know this number is no longer fixed.

## D81 — The app opens a `.js` file as a script (2026-12-14)

**What:** the Open button now accepts `.js` as well as `.json`. A `.js` file is
read as a script design; anything else is parsed as a design document.

**Why:** the benchmark samples in `samples/` are real scripts — a hundred lines
of commented JavaScript each. Keeping them as design documents would mean every
newline escaped inside a JSON string, which is not something a person can read
or edit, and keeping *both* would mean keeping each one twice and watching them
drift. Reading either format costs one branch and removes the question.

**Consequence worth knowing:** a `.js` file carries no saved parameter values,
because a script declares its own and the file format is just the source. Opening
one always starts from the script's declared defaults. That is the right
behaviour for a sample, and the reason Save still writes `.json`.

## D82 — The mounted sidebar says which lane it is; nothing else records it (2026-12-14)

- **The bug AK found:** opening `samples/shoe-sole.js` rebuilt the viewport into the lofted sole while the sidebar carried on showing the item editor, reading "1. Box". The sidebar and the screen were describing different designs.
- **The cause, which is a design flaw rather than a typo:** `main.ts` kept a `lane` variable beside the controls it had mounted. Two records of one fact, so two things that could disagree — and the whole value of D73's "two sidebars, not one sidebar with two moods" was lost the moment a second source of truth for *which* sidebar crept back in.
- **What:** `src/ui/lanes.ts`. The mounted controls carry their own `kind`, the switcher derives everything from what is actually mounted, and the `lane` variable is gone. `apply(design)` compares the design's kind against the mounted controls' own kind, so there is nothing left to drift. A factory that returns the wrong kind throws, rather than recreating the disagreement silently.
- **Why it is a module and not a tidier `main.ts`:** `main.ts` cannot be tested at all — importing it opens a WebGL context and a Web Worker. Here the host and the two factories are parameters, so the tests drive the whole thing with stubs and assert the rule directly: *the sidebar always holds the design that was last applied*, over every transition between the two lanes. No DOM library, for the reason D43 gives — the question is about our logic, not about a browser's.
- **The rule, in AK's words:** the sidebar must never show a design that is not the one on screen.
- **Watch:** a same-kind change still replaces in place rather than remounting, deliberately — remounting on every keystroke would throw away the editor's caret and scroll position. So the controls remain responsible for showing what `replace` hands them.

## D83 — The finished part is centred on the origin, not only seated on z = 0 (2026-12-14, revises D21)

- **The bug AK found:** a script's part was not centred. A shoe's stations are naturally written `at: 0` to `at: length`, so the sole began at the origin and ran 285 mm off the side of the grid.
- **What:** the finished part is translated so it is centred on the origin in X and Y as well as resting on z = 0. Both lanes, one function.
- **Why this is D21 finished rather than D21 overturned.** D21's reasoning was: *"items are positioned relative to one another; where the combination lands in Z is not something the user should have to manage."* That argument says nothing specific to Z. Leaving X and Y out was an omission, and it did not show while every design was a single library shape centred on the origin by construction — the one case where the answer is the same either way.
- **Why not ask the script to do it:** every script would end with the same arithmetic, which is exactly the sort of thing an app should do once. And a script cannot sensibly do it: it would have to measure its own result and translate, and the natural way to write stations is from zero.
- **Why this cannot surprise a script.** It happens *after* the script has returned, so a `bounds()` read inside it still describes the part as the script built it. A test covers that directly: a script that measures its own bar to place a hole at the far end comes out the same.
- **What it changes for the item lane:** an item's position is now relative in all three axes, not only in Z. Moving the only item in a design changes nothing on screen. That is more consistent than Z being the odd one out, and D21 already accepted the surprise for Z.
- **What it does not change:** the shape. Centring is a translation, and a test pins that the size comes out the same and the pieces of a design stay in their places relative to each other.
- **One test had to be corrected, which is worth noting:** the benchmark measured the sole's arch by absolute millimetres, assuming x ran 0 to 285. Centred, it ran ±142.5, and the test quietly started measuring the heel while claiming to measure the arch — passing, for the wrong reason, until the fixture moved. It now takes fractions of the part's own length.

## D84 — A DOM test, because logic tests passed while the page was wrong (2026-12-14)

- **What happened:** D82 moved the lane switching into a module and tested it with stub controls. The tests passed. AK reported the same bug again from the same page. The logic was right; the tests were asking the wrong question.
- **The gap, stated plainly:** stubs prove that the switcher *calls* the right factory. They cannot prove that the sidebar *contains* what the factory built — which is the only thing a person looking at the screen can see. Two UI wiring bugs have now reached AK with a green suite behind them, both of exactly that shape.
- **What:** `happy-dom` as a dev dependency (MIT), and `src/ui/sidebar.dom.test.ts` — the real `createLaneSwitcher` wired to the real `createDesignControls` and `createScriptControls`, in a real document, asking what a person would ask: *what is in the sidebar now?* It checks for `#item-list` and `#script-source` and insists exactly one is present, over every transition.
- **This reverses the reasoning of D43 for this case, deliberately.** D43 declined a DOM library for the SVG parser, because there the question was about *our* parsing and a DOM library would have been a second implementation to be subtly wrong about. Here the question *is* about the DOM. The distinction is whether the library is standing in for something we are testing or for something we are testing *through*.
- **It found a real bug immediately**, though not the reported one: `new Option(label, value)` — a legacy global the app used in three places — is not implemented by happy-dom. Replaced with `document.createElement("option")`, which is what it should have been.
- **And the app now checks itself.** `LaneHost.describeMismatch` asks the DOM, after every mount, whether the sidebar really holds the lane the switcher thinks it mounted; a disagreement is a visible error naming which element is missing or left over, rather than a silently wrong sidebar. `main.ts` funnels every route through one `showDesign` so that error is shown rather than thrown into an event handler where nothing would see it. Each lane transition also logs a breadcrumb, because both reports so far arrived as a screenshot with no way to see the sequence.
- **Writing that check found a second flaw in it:** the first version recorded the new controls and *then* verified, so a failed check left the switcher believing something it had just disproved — and the next `apply` would call `replace` on a lane that was not there. It now verifies first and holds nothing on failure.
- **And the test for it found a third thing, worth knowing:** a host that forgets to clear the sidebar is *not* enough to reproduce the symptom, because the outgoing controls' own `destroy` clears the container too. Two independent mechanisms empty the sidebar and both must fail. That makes the originally-reported behaviour harder to account for, which is recorded honestly rather than papered over — see the open issue in STATUS.md.

## D85 — A second kernel, for surfaces that blend rather than meet (2026-12-14)

**What:** `manifold-3d` (Apache-2.0, no transitive dependencies, pure WebAssembly) alongside OpenCascade, with signed-distance primitives and a smooth-minimum blend in front of it, reached through one new function: `blob`.

**Why a second kernel at all.** Two spheres fused by a boolean meet in a crease, and no fillet afterwards turns that crease into the smooth swell where a leg joins a body. The exact kernel has no operation that does — a fillet is a fixed radius applied to an edge, and what an animal needs is two surfaces reaching for each other. B2 was stuck at 40% for exactly this reason and nothing in M3 could have moved it.

**What makes the blend work:** combining *distance fields* rather than boundaries. A smooth minimum of two distance functions is one continuous surface with no join in it, and the blend radius is a number rather than an edge selection. Inigo Quilez's polynomial smooth minimum, meshed by Manifold's `levelSet`. The field arithmetic (`organic/field.ts`) is pure — no kernel, no WebAssembly — so every formula is checked against distances worked out by hand, and a wrong sign is found there rather than as a strange bulge in a mesh.

**Measured:** a 40 mm ball meshes in 69 ms at 1 mm detail with a 0.07% volume error, 414 ms at 0.5 mm for 0.02%; Manifold's booleans take about a millisecond against OpenCascade's tens. The cartoon dog — body, head, muzzle, four legs, tail, ears, two cut eye sockets — builds in 440 ms.

### The hybrid, and why it is a union rather than an abstraction

A `Body` (`organic/body.ts`) is exact *or* mesh, and a script never says which it wants. The rules:

- **Exact stays exact** while it can, so the result still fillets.
- **Mesh is infectious.** The moment a mesh is involved the exact side is tessellated and the operation happens in Manifold. There is no way back — triangles do not become surfaces.
- **Operations needing exact geometry refuse on a mesh**, and say what to do instead: a blend *is* the organic answer to a fillet, applied when the shapes are joined.

That last point is why it is a union with a visible seam rather than one uniform interface. The two kernels genuinely cannot do the same things, and hiding that would mean inventing a bad fillet instead of explaining. A script that mixes them needing two incompatible types, on the other hand, would make every such script an exercise in conversion — so the *type* is shared even though the capabilities are not.

**Three things the implementation turns on, each found by a test rather than by thinking:**

- **The grid has to be padded.** `levelSet` closes its surface off where the grid ends, so a shape that touches its own bound comes out with flat faces — an egg-crate, in Manifold's own words. A field's bound is *exact*, so it does touch. Without a cell and a half of slack, a ball has six flats.
- **Manifold's objects are immutable and replicad's are not.** replicad consumes its operands (D71); Manifold returns a new object and leaves both intact. So the hybrid code frees the temporaries it made and must *not* free the operands — the exact opposite discipline, in adjacent lines.
- **A mesh part has no wireframe.** The viewport draws the creases of an exact solid, which is what makes a hole read as round. A blended shape has no creases: a wireframe over it would be thirty thousand lines across a smooth surface. The edge buffer comes back empty and the viewport adds no lines.

**What it costs:** 602 kB of WebAssembly, against OpenCascade's 23 MB — so it is loaded alongside rather than lazily, because a first organic shape stalling on a download would be worse than the download. And the conversion from exact to mesh is lossy and one-way, at a tolerance (one sixteen-thousandth of the part, floored at 5 µm) that *becomes* the part's accuracy rather than a preview of it.

## D86 — Two clauses of B2's bar were measuring the wrong thing (2026-12-14, corrects D76)

Writing the B2 benchmark as a test found two statements in its own bar that cannot be met as written, and should not be.

**"No visible facet larger than 0.5 mm on a 100 mm figure."** Facet *size* is not what anyone sees — deviation from the true surface is, and for a chord across a curve of radius R that is about `edge²/8R`. The dog's 99th-percentile edge is 2.4 mm on surfaces of radius 20 or more: a deviation of around 20 µm, a twentieth of a nozzle width, invisible. Meeting the clause as literally written would have meant a ten-times finer grid, nine times the build time and nothing to show for it. The bar is now stated as deviation, which is what the clause was *for*.

Related, and worth knowing: the **maximum** edge in that mesh is 10 mm, across a flattened foot pad — and that is correct. A flat face needs two triangles however large it is. The maximum edge measures how much flat area a part has, not how smooth its curves are, so the test takes a percentile.

**"Stands without support under the body."** A quadruped has a belly, and a belly is an overhang. This cannot be met by any dog-shaped dog, and asking for it would have produced a lizard. The clause is now that the figure *stands* — four flat pads on the bed, measured by counting contact patches — and that it says out loud that the belly will want supports. The sample does both.

Neither correction loosens what B2 was for. The first makes it measure the thing it meant; the second stops it asking for something no animal can do.

## D87 — The model's note is rendered, as elements and never as markup (2026-12-15)

- **What AK saw:** `**Height:** 90 mm` in the assumptions panel, asterisks and all. The note was being put on screen with `textContent`, which is safe and wrong.
- **What:** `src/ui/richText.ts` renders four constructs — bold, inline code, bullet lists and paragraphs — because those are the four a model writes. Anything else is left exactly as written: a stray `#` reads as a `#` rather than silently vanishing, which is the honest outcome for a renderer this small.
- **Never `innerHTML`.** Every node is made with `createElement` and filled with `textContent`. The note is the one place a model's prose reaches the DOM, and the alternative would make it the one place a model's prose becomes markup. D65 made the same call about the raw-reply panel, and a test here pins it: a note containing `<script>` must come out as six words on screen.
- **Unbalanced markers fall through as text.** A `**` with no partner leaves the line alone, because half-rendering a line is worse than not rendering it — a `<strong>` that swallows the rest of a note is harder to read than an asterisk.

## D88 — Claude is shown what it built (2026-12-15)

**The gap:** a generated cat built, measured sound, passed every check, and read as a blob. Nothing in the loop could have known. `tryScript` asks "does this run"; the soundness checks ask "is this a valid solid"; the benchmarks ask about a part nobody generated. **No part of the app had ever looked at the thing.**

**What:** after a generated script builds, the page renders three views of it — front, side, three-quarter, in plain grey clay — and sends them back with the original description for one round of *does this read as what was asked for?* The answer is either the sentinel `LOOKS RIGHT` or a one-sentence critique and a corrected script.

**Four decisions inside it worth keeping:**

- **A verdict first, a correction second.** A model asked "fix this" will always find something to fix, and a part that was right after the first look would come back altered for the sake of it. So the prompt asks for a judgement and makes the correction conditional on it. The rabbit in the comparison below came back `LOOKS RIGHT` and was left alone, which is the behaviour that makes the round safe to run every time.
- **One round, never two.** Same reason, at a larger scale: a second pass is a model talking itself into changes. A test asserts the third call never happens.
- **Every failure path keeps the original.** No renderer, nothing rendered, the request fails, a critique with no script, a revision that does not build — all of them leave the script that is *known* to build. A revision is tried in the kernel before it is accepted, exactly as the first attempt is (D75).
- **Three views, not one.** One silhouette cannot tell a cat from a pebble. Plain grey with a single key light and no grid, no axes and no colour, because anything else in the frame is something for the model to comment on instead of the shape.

**Rendered in the page**, with three.js and the WebGL context that are already there (`ui/snapshot.ts`). The worker would have needed its own renderer for nothing. For tests — and for measuring a prompt change without a browser — `ai/rasterise.node.ts` is a software rasteriser with a small PNG encoder on Node's zlib, which is what made the before-and-after below measurable at all.

**What it costs.** The endpoint now returns the API's own `usage`, so the figure in the AI bar is counted rather than estimated — D63's cost entry was arithmetic on character counts and said in the entry that it was a guess. Measured over three characters: **6.5¢ to 9.7¢ per generation with the round, against about 1.6¢ without.** Most of it is output: a review that rewrites the script costs 5,500–6,000 output tokens at $10 per million. Four to six times the price for the generation that produces something recognisable, which AK agreed was the right trade before it was built.

### What the round actually caught

Three characters, each asked for twice — once on the M4 commit and once after this work:

| | before | after |
|---|---|---|
| cat | 1 parameter (`blend`) | 6: height, headSize, earSize, limbThickness, tailLength, blendRadius |
| rabbit | 2 parameters | 7 |
| owl | 1 parameter | 6 |
| tapered parts | none available | cat 5 cones + 8 ellipsoids; rabbit 1 + 7; owl 3 + 9 |
| review verdict | — | cat **revised**, rabbit **looks right**, owl **revised** |

The critiques were specific and correct. The cat: *"the head is too small for the body, the ears are thin spikes, and the tail is a spindly stick."* The owl: *"the head has no readable face: the eye sockets and beak are too shallow and blended away, so the front looks like a smooth egg."* Both were true of the renders, and both revisions fixed what they named.

## D89 — Recursive deletes are bounded, and never cross a link (2026-12-15)

- **What happened:** cleaning up a throwaway git worktree whose `node_modules` was a junction to the real one, `Remove-Item -Recurse -Force` followed the junction and deleted `node_modules/.bin` out of the actual repository. `npm install` put it back and nothing outside `node_modules` was touched, so the cost was a minute — but the same command against a junction pointing somewhere that mattered would not have been recoverable.
- **The rule, in CLAUDE.md:** no recursive delete outside the repository or the OS temp folder, and before any recursive delete, check the path for reparse points and refuse if one is found.
- **Why a rule and not more care.** The command was not reckless on its face: removing a temporary worktree is ordinary tidying, and the junction had been created deliberately minutes earlier to avoid a second 300 MB install. The failure is that `-Recurse` has no way to say "do not cross a link" — so the check has to happen before the command, every time, rather than being remembered at the moment it matters.
- **The safe order**, when a junction is in the way: remove the link itself with `(Get-Item link).Delete()`, confirm the target still exists, and only then delete the directory. `Get-ChildItem -Recurse -Force -Attributes ReparsePoint` is what finds them.
- **Related, and deliberately separate:** D-level rules about *stopping* things (the dev server, in CLAUDE.md) are about leaving the machine as it was found. This one is about not destroying what was never ours to touch — a different failure with the same root, which is a command whose blast radius is larger than the intent behind it.

## D90 — The build timeout was below the cost of a part we ship (2026-12-15)

- **Found by**: the first browser test ever written for this app. Opening `samples/shoe-sole.js` in headless Chromium, the status line went "Building…" → "Restarting kernel…" → "Kernel restarted". The app had decided its own kernel had hung and terminated it, mid-build, on a design that is one of the three benchmarks.
- **Measured, rather than guessed at**: 7.9 s to build and 2.2 s to mesh in Node; 14.4 s end to end in an idle headless Chromium; over 30 s on a machine also running the rest of the suite — the run that caught it took 34.2 s. A two-core shared CI runner is slower again. The old `BUILD_TIMEOUT_MS` was 30 s, so the heaviest thing in `samples/` sat right on the line and fell the wrong side of it whenever the machine was busy.
- **Changed**: build 30 s → 90 s, rehearsal 30 s → 90 s, export 120 s → 240 s.
- **Why patience is the right direction here.** The timeout exists because JavaScript cannot interrupt itself: a script with `while (true)` in it can only be stopped by the page terminating the worker (D70). But the kernel *is* in a worker, so waiting longer never freezes the UI — the whole cost of a larger number is that a genuinely hung script is called out a minute later. The cost of too small a number is a correct design being killed and the user being told the kernel stopped responding, which is both wrong and alarming. Those are not symmetric.
- **The rehearsal gets the same budget** deliberately. Claude writes scripts now, and a generated script can be as heavy as a sample; a rehearsal that timed out would report "it did not build" and send a perfectly good design back to be corrected.
- **Not fixed here, and worth knowing:** while a build is in flight, further edits queue more builds against the same worker. If one truly hangs, each subsequent edit waits its own 90 s. That is a queueing problem, not a timeout problem, and belongs with whatever eventually makes builds cancellable.
- **Reversible**: three constants in `main.ts`. The browser test for the shoe sole is what would catch a regression.

## D91 — Two test runners, split by file suffix (2026-12-15)

- **What**: Vitest owns `*.test.ts`; Playwright owns `*.spec.ts`. Both are told so explicitly — `test.include` in `vite.config.ts`, `testMatch` in `playwright.config.ts`.
- **Why it needs deciding at all**: both runners default to collecting *both* suffixes. Left alone, Vitest tries to run the Playwright specs (and fails on importing `@playwright/test`) and Playwright tries to run the Vitest files (and fails on `describe` having no config). Both happened, in that order, within ten minutes of adding the second runner.
- **Why not separate the directories instead.** They are separated — `src` and `tests/browser` — and it was not enough: `tests/browser/pixels.test.ts` is a Vitest test for the PNG decoder that the specs in the same folder depend on, and it belongs beside them. Suffix is the thing that travels with the file.
- **Browser tests run against `dist`, not the dev server.** Two reasons: the dev server on 5173 is AK's, and `dist` is what would actually be served — the worker URL, the WASM asset paths and the chunking are build-time decisions a dev-server test would never exercise. A side benefit is that `import.meta.env.DEV` is false, so the AI bar is inert and the browser suite cannot spend money.

## D92 — Three export formats, and what each is for (2026-12-15)

- **STL** stays the default. Triangles and nothing else, which is also its virtue: every slicer, printer and print service has always read it.
- **3MF** added, and it is the better choice for printing. An STL says nothing about units — every slicer assumes millimetres and is right only by convention. 3MF declares the unit, stores one indexed vertex list instead of repeating every corner three times, and is Bambu Studio's own project container.
- **STEP** added for exact bodies only, so a part can be opened in other CAD with its surfaces intact: a cylinder stays a cylinder and someone else can fillet it.
- **STEP refuses a blended body, deliberately.** STEP is a boundary representation of exact surfaces, and a blended part has none — it is thirty thousand triangles. It *could* be written as a faceted B-rep, one planar face per triangle, which is a valid STEP file and a useless one: it opens as an unmodifiable thirty-thousand-face shell that no CAD package can fillet, which is the only reason anyone wanted STEP. The refusal names 3MF and STL instead.
- **No zip dependency.** 3MF is an OPC package, so it needed a zip writer. `CompressionStream("deflate-raw")` is exactly the bit stream a zip entry holds and exists in both the browser and Node 18+, so the hard part was already in both runtimes and `zip.ts` is a hundred lines of header bookkeeping. Entries are stored rather than deflated when deflating would make them bigger, which is what happens to the two tiny XML parts.
- **The archive is byte-reproducible**: every entry carries a fixed 1980-01-01 DOS timestamp rather than the clock. Exporting the same part twice gives the same file, which makes the output testable and stops a re-export looking like a change.
- **The format name is validated at the worker's door** even though it comes from a `<select>` this app wrote. "In practice it is one of three strings" is not a guarantee — a stale cached page, or a fourth option added to the markup and nowhere else, would both send something the worker would switch on and fall through.
- **`ExportFormat` lives in its own module**, away from the code that produces each format. The page needs to name a format; producing one needs replicad and Manifold. Had they shared a file, `main.ts` would have pulled OpenCascade into the page bundle, and the rule that the UI never imports the kernel is what keeps the geometry testable without a browser.

### A bug this found: a refused export claimed the design was broken

The worker reported refusals without saying which step they came from, so the page treated every one as "this design cannot be built" — status line to "Not built", Export disabled. Offer a blended part as STEP and the app looked broken, with the obvious next move (pick 3MF, press Export again) unavailable.

The error message now carries `during: "build" | "export"`, and the two mean different things. A refusal while building means there is no part. A refusal while exporting means the part is fine and *this format* cannot carry it: the volume stays in the status line, nothing is marked unbuildable, and the button comes back. Caught by a browser test, because both unit suites were perfectly happy.

## D93 — Importing and repairing a mesh (2026-12-15)

Open now takes `.stl` and `.3mf` as well as `.json` and `.js`. The file is read, repaired, reported on, shown, and exportable — which means a broken STL off the internet can be mended and written back out as a clean 3MF.

**What the repair does, in this order, and why the order is not arbitrary:**

1. **Weld** coincident corners. Mandatory first, because an STL has no shared vertices at all — a cube arrives as 36 independent points with 8 distinct positions among them — and adjacency, degeneracy and duplication are all questions about shared corners. Tolerance is one part in a million of the bounding-box diagonal (0.0003 mm on a 300 mm shoe), because the error being corrected is float32 rounding and that scales with magnitude.
2. **Drop zero-area triangles** before orienting: a sliver has no direction to be consistent with, and leaving it in lets the surface walk cross between parts that merely touch along a line.
3. **Drop repeated faces** next: a duplicate puts three triangles on an edge and makes the mesh non-manifold where it is actually fine. A face repeated the other way round counts as the same face, because it is.
4. **Orient**, by walking the surface and turning any neighbour that traverses a shared edge the same way round. Then check the enclosed volume's sign and turn the whole thing if it is negative — the classic inside-out import, where the winding is perfectly consistent and every normal points inwards, so only the sign can detect it.
5. **Count the holes and the branching** last, on the final triangles, so the numbers describe what the user is actually getting.

**Welding uses eight grid lookups, not twenty-seven.** A corner in the upper half of its cell can only have a partner in its own cell or the next one up, so the direction to search is determined by where the corner sits within its cell. That is exact for anything within half a cell, and a third of the work.

**What it does not do: fill holes.** The report says how many edges have only one triangle on them, and Manifold then refuses the mesh — so a holed import is a refusal naming the report, not a part on screen that looks fine and slices into nonsense. Filling holes properly means deciding what shape the missing surface was, which is a different feature.

**An imported mesh is a third kind of design**, beside items and a script, and the geometry travels inside it. That is what makes Save, Open and the autosave work on it with no special case — and, more importantly, what keeps the sidebar honest: an imported mesh shown beside the item list would be exactly the disagreement D82 exists to prevent, so it has a lane of its own. The lane is read-only, because an imported mesh has no parameters: it *is* the part.

- **The payload is base64, uncompressed.** `CompressionStream` is asynchronous, and using it would make `buildDesignShape` — synchronous, called from the worker, the exporter and a dozen tests — asynchronous all the way down. The cost is that a large import makes a large design file and a very large one will not fit in `localStorage`; autosave already reports that and points at Save (D30).
- **Every field of a payload is checked against the buffer's actual length before it is used.** A design file is text, and text gets truncated and pasted badly; a count that disagreed with its data would otherwise read whatever came next in memory and hand back a plausible mesh.
- **Design version 3.** Older files still read and upgrade on the way in, which is the route D28 left open, used twice now.

**The format is worked out from the first bytes, not the extension**, because the extension on a downloaded model is the least reliable thing about it. Likewise, "does it start with the word solid" is *not* how a binary STL is detected — plenty of binary writers put that word in the 80-byte header nobody reads. The reliable test is arithmetic: length must equal 84 + 50 × the count in the header.

**3MF's declared unit is honoured**, which is the one thing that makes the format worth preferring to STL. A micron file read as millimetres comes out a thousand times too big, and the only clue would be a part that fits no bed ever made.

**`samples/broken-cube.stl` ships as a demonstration**: a 20 mm cube wound inside out, with a duplicated face, two zero-area triangles and one face turned against its neighbours. A test pins both halves — that the faults are still in the file, and that what comes out is still a 20 mm cube — because a sample that quietly became clean would be a worse demonstration than none.

**The limit is 500,000 triangles**, refused with the numbers. Every triangle costs memory three times over: in the repaired mesh, in the Manifold built from it, and in the buffers the viewport uploads.

## D94 — A printability panel, answering the question the app was not (2026-12-15)

Everything the app said about a part was about the part: its volume, its size, whether it is a sound solid. None of that is the question a person has before spending four hours and thirty grams of filament, which is *will the machine make this*. The slicer answers it, eventually, after exporting and dragging the file across — and then only some of it.

Six checks, each with the number that decided it, computed in the worker from the triangles and sent with every build.

| Check | Threshold | Why that number |
|---|---|---|
| Bed | 256 mm, via the real footprint | Already existed (D78); folded in so there is one place to look. |
| Thin walls | 0.8 mm | Two passes of a 0.4 mm nozzle. One pass is a fragile bead that the slicer may drop entirely. |
| Overhangs | 45° from vertical | Each layer is then offset by half a line width, so every new line still has half of itself supported. |
| Bed adhesion | 400 mm² | Roughly where a part starts posting itself across the room on an A1, whose bed throws it back and forth on every Y move. |
| Stability | 5 × taller than wide | A lever on its own adhesion, on a bedslinger. |
| Material | — | Volume × 1.24 g/cm³. Information, never a concern. |

**Thin walls are measured by ray casting**, because Manifold has no 3D erosion (`offset` is 2D only, on `CrossSection`) and `minGap` compares two solids rather than one with itself. From the middle of each sampled triangle, inwards along its own normal, to whatever surface it meets: that distance is the local thickness. Not a medial axis — a true thickness field measures the largest sphere that fits — but for a wall, a web or a pin, which is what actually goes wrong, the two agree.

- **Rays are bounded at 6 mm**, fifteen nozzle widths. Nothing past that is a thin-wall problem, and the bound is what makes the spatial index cheap: grid cells are exactly one ray long, so the cells a ray's own bounding box touches are the only places a hit can be — at most eight, gathered and tested directly, with no grid traversal to write.
- **At most 4,000 rays.** A 200,000-triangle import would otherwise cast 200,000 on every keystroke, and the answer barely moves: thin regions are many triangles wide, so a sample dense enough to land on a wall at all lands on it repeatedly. Thin *area* is scaled by the stride, so a sampled mesh does not under-report it.

**Two calibrations were wrong on the first pass, and the tests caught both.**

1. **A flat ceiling in mid-air read as "advice".** The severity was a share of total surface area, and 400 mm² of roof over thin air on an otherwise sensible part is 6% of its area and 100% of the reason it fails. Faces within 20° of horizontal are now counted separately from the general overhang total, and more than a 5 × 5 mm patch of them is a warning whatever share it is. A small flat ceiling is a worse problem than a large gentle slope.
2. **A part standing on 100 mm² read as "advice"** because the warning threshold was a quarter of 400 and the comparison was exclusive. Under 2 cm² is precarious, not merely worth noting, so the warning line is now half the threshold.

**A face sitting on the bed is never an overhang**, however flat it is — it is held up by the bed. Without the height test every flat-bottomed part in existence would be reported as a 0° overhang, which is the obvious bug in the obvious implementation and has its own test.

**Nothing here blocks a build or an export.** A part that needs support still prints; a part that will come loose still prints, sometimes. These are things worth knowing, not rules — so they are amber at worst, and every check reports even when it passes. A panel that only ever listed problems would leave you wondering whether it had looked.

**The panel sits below the scrolling controls and outside them**, because it is about the part rather than about whichever lane built it: it stays put when the lane changes, and the lane switcher never has to clear it. Collapsed by default, with the worst severity coloured into the summary line so it reads without opening. Whether it is open is left alone across rebuilds — a panel that sprang open on every keystroke, or snapped shut while being read, would be unusable.

## D95 — `importMesh()`: a mesh from elsewhere, worked on in a script (2026-12-15)

D93 made an imported mesh viewable, checkable and exportable, and said so plainly: it could not be combined with anything. That was half a feature. The point of importing a shape from Meshy, Tripo or a scan is to *then do something to it* — cut a flat base so it stands, drill a keychain hole, emboss a name, add an exact plinth underneath. Those are exact operations on a mesh part, which is precisely what having two kernels is for.

**The shape is attached to the design; the script names it.** `importMesh("figure.stl")` is a lookup in a record handed to the script runner, not a file read — the sandbox has no I/O and is not getting any (D59, D74). What comes back is an ordinary mesh `Solid`, the same kind `blob` makes, so `.cut`, `.add`, `.move` and `.rotate` already work on it and `fillet`, `chamfer` and `shell` already refuse by name (D85). No new boolean machinery: `Solid` has wrapped either kernel's `Body` since the mesh kernel landed, and `bodyCut` has always handled a mesh against an exact operand.

- **Attached meshes live in `design.script.meshes`**, keyed by the file name. Save, Open and the autosave then work with no special case, and a design sent to someone else carries its geometry rather than a path to a file on a machine they do not have.
- **Each call builds a fresh solid.** The booleans consume their operands, so handing out a shared one would leave the second call working on freed memory. There is a test for two calls in one script.
- **A wrong name lists the right ones.** The name is a file name, and a typo in it is the mistake this feature invites; "there is no mesh attached called X — attached meshes: Y" is a better answer than "no such mesh", and when there are none at all the message says which button attaches one.
- **Eight attached meshes maximum.** Each is a few hundred kilobytes of base64 and the whole design has to fit in `localStorage`. That is a figure and a stand, not a scene.
- **One button in, from the mesh lane.** Having just imported a figure, the next thing anyone wants is to cut a base on it — and nothing on a read-only panel would suggest that is possible. "Edit in a script" moves the mesh into the script lane with itself attached and a starter script that already builds.

### Two bugs this found, both in things that "worked"

**An imported mesh was left where the file put it.** The first convention this app states is that solids are centred on the origin in X and Y and sit on z = 0, and every shape either kernel produces obeys it — so every example, every script and every instinct about `move(0, 0, …)` assumes it. A file obeys nothing: the sample cube in this repo runs from 0 to 20 mm rather than ±10. Left alone, `cut(cylinder(6, 60).move(0, 0, -20))` drilled a notch out of one *corner*, and the test caught it by removing exactly a quarter of the material it should have. Imports are now centred in X and Y and seated on z = 0 on the way in. The cost is that a re-exported mesh is not in the same place as the file it came from, which is irrelevant to a slicer and is the same trade D21 already made for every other design.

**"It builds" is not enough of a test for an example.** The starter script suggested cutting a flat base with `box(w, d, 2).move(0, 0, min[2] + 1)` — but `box` sits on z = 0 itself, so moving it *up* cuts a slice out of the middle and leaves a thin disc floating under the part. That is a valid manifold with two components: it builds, it renders, it exports, and it prints as two pieces. The suggestions test now requires each one to leave **one** connected piece (`decompose().length === 1`) and to have changed the part's volume. An example that does not work is worse than no example, because it reads as the app being broken rather than the suggestion being wrong — and the same test had already caught the first draft calling a method named `turn` that does not exist.
