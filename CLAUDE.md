# browser-cad — Claude Code instructions

## What this is
A browser-based, Fusion-style CAD tool. The goal is a product AK can use end to
end on his own machine to design and export almost any shape he can describe —
precise parts (boxes, brackets, holders) and organic ones (animals, faces, toys)
— and print them on a Bambu Lab A1 via Bambu Studio.

It runs locally and is not being sold. It may later be hosted for a few friends,
so don't make choices that block that: no hard-coded local paths in the app, no
secrets in client code, and anything that needs a key goes behind one interface.

## Where things stand
`STATUS.md` is the single source of truth: what works, how to run it, what's
next, open issues. Read it first and keep it current.

## Who you're working with
AK is technical but not a seasoned software developer, and this is his first JavaScript/3D project. Explain the "why" briefly when introducing something new (a library, a pattern, a file). Keep explanations short.

## Stack (see DECISIONS.md for reasoning)
- Vite + TypeScript, static site, runs locally. The one exception is a route inside the dev server that holds the Anthropic API key (D59) — there is still no deployed backend and no cloud state.
- Geometry kernel: replicad (wrapper over OpenCascade, WebAssembly). Runs in a Web Worker so the UI never freezes.
- Viewport: three.js.
- Export: STL first; 3MF later.
- Sketch constraints (later milestone): @salusoft89/planegcs.
- Tests: Vitest.

## Working rules
- **Milestones, worked through autonomously.** Each milestone ends in a version AK can actually try. Don't stop between them for approval; stop only for a decision that is genuinely his (money, licences, anything hard to undo) or for a real blocker. After each milestone: run the build and the tests, commit, push, and report in 3–5 lines what he can now do, how to try it, and what was verified versus assumed.
- Build what the milestone asks. Don't add features or abstractions for later milestones.
- Tracer bullets first: get it working end-to-end, then refine.
- Fail fast and visibly: if the kernel fails to load or a geometry operation fails, show a clear error in the UI and the console. Never swallow errors.
- **Refusals are not failures.** A design the app understands and will not build — a character the font lacks, a cut that removes everything, geometry that is not a sound solid — is a `DesignRefusal` (`src/refusal.ts`) and is shown as prose the user can act on. Everything else stays a plain `Error` and is reported as a failure, with its stack. See D67.
- Keep the geometry logic separate from the UI (orthogonality), so the kernel code can be tested without a browser.
- Small, focused functions. Comment why, not what.
- Unit-test geometry logic with Vitest where practical.
- Before finishing a task, run the build and tests, and report what you verified versus what you're assuming.

## Licensing
- Reference projects (JSketcher, Chili3D) may be read for ideas, but never copy code from them. Chili3D is AGPL.
- Only add dependencies with permissive licenses (MIT, Apache-2.0, BSD, LGPL as a library). Flag any other license before adding it.
- The same rule covers **AI model weights** and fonts, not just code: a non-commercial or "community" licence is something to flag and not to adopt. Several open 3D-generation models are licensed that way.

## Environment
- Windows 11, old Windows PowerShell: it rejects `&&`. Give commands one per line.
- Node v24. Use npm.
- **Never run a recursive delete outside the repo or the OS temp folder.** Not `Remove-Item -Recurse`, not `rm -rf`, not `git worktree remove --force`. If a path is not under `C:\projects\Browser-CAD` or `%TEMP%`, do not recursively delete it at all.
- **Before any recursive delete, check the path for junctions and symlinks, and refuse if one is found.** `Get-ChildItem -Recurse -Force -Attributes ReparsePoint` lists them. A recursive delete follows a junction and destroys what is on the other side: that is how `node_modules/.bin` was wiped while removing a throwaway worktree whose `node_modules` was a junction to the real one. Remove the link first (`(Get-Item link).Delete()`), confirm the target is intact, and only then delete the directory.
- **The dev server on port 5173 is AK's.** If you start one, stop it the moment you are done, and confirm the port is free afterwards — `netstat -ano | grep ":5173"` should come back empty. Killing the `npm run dev` wrapper is *not* enough: it orphans the `vite.js` child, which keeps the port and outlives the session. Kill the listening PID itself and check.
- Windows Application Control is enforced on this laptop and can block compiled native binaries. If an install or tool fails with a DLL/load error, stop and report it rather than working around it silently.

## Decisions
Record any meaningful technical decision in DECISIONS.md (what, why, alternatives, how reversible). Don't change a recorded decision without flagging it.
