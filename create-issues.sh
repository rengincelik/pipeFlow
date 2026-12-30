#!/usr/bin/env bash
# PipeFlow — create GitHub issues (run once from anywhere, needs `gh auth login`)
# Usage: bash create-issues.sh
set -euo pipefail

REPO="rengincelik/pipeFlow"

# ---- labels (idempotent) -----------------------------------------------------
mklabel() { gh label create "$1" --color "$2" --description "$3" --repo "$REPO" --force >/dev/null; }
mklabel bug         d73a4a "Something is broken"
mklabel enhancement a2eeef "New feature or improvement"
mklabel refactor    cfd3d7 "Internal change, no behaviour change"
mklabel polish      fef2c0 "UI / UX refinement"
mklabel v1          0e8a16 "Planned for V1"
mklabel v2          5319e7 "Deferred beyond V1"

mk() { # title, labels(comma), body
  gh issue create --repo "$REPO" --title "$1" --label "$2" --body "$3"
}

# ---- 1. PipelineStore.move() -------------------------------------------------
mk "PipelineStore.move(compId, toIdx)" "enhancement,refactor,v1" "$(cat <<'EOF'
## Why
There is no way to reorder components. `remove()` + `insert()` is not a valid substitute:
- two `components:change` events (double autosave, animator reset, diagnostics run)
- `remove()` clears the selection
- diameter propagation passes through an inconsistent intermediate state

Foundation for the context menu and drag-to-reorder issues.

## Scope
- Add `PipelineStore.move(compId, toIdx)`.
- One `splice` pair, then a single `_propagateDiameter` from the smallest affected index, then a single `components:change`.
- Target index is clamped to `>= 1`. The pump (index 0) can never be moved, and nothing can be moved to index 0.
- Moving forward: the target index shifts by one because the element is removed first. Handle explicitly.
- Keep the moved component selected.
- Return `{ success, message }` like `insert()`.

## Acceptance criteria
- [ ] Pump cannot be moved; nothing lands at index 0
- [ ] Forward and backward moves land at the expected index
- [ ] Exactly one `components:change` per move
- [ ] Selection preserved
- [ ] User-set diameters (`hasUserOverride`) are not touched by propagation
- [ ] Moving a transition updates all downstream diameters; UI shows a warning if a joint mismatch appears

## Notes
- Moving elbows changes the layout direction; `computeLayout` recalculates.
- Do not touch the alarm system or `getWarnings()`.
EOF
)"

# ---- 2. Insert after selected ------------------------------------------------
mk "Insert new components after the selected one (with position toggle)" "bug,enhancement,v1" "$(cat <<'EOF'
## Problem
New components are always appended at the end of the pipeline:
`pipelineStore.insert(comp, pipelineStore.components.length)` in `ui/catalog-manager.js` (`_insertAndReset`).
`selectedId` is never used for placement.

The diameter source has the same assumption: `components.at(-1).outDiameter_mm` is used for the new element (and for a transition's `d_in_mm`), instead of the element it is actually placed after.

## Expected
- A mode toggle next to the catalog: **Append to end** <-> **Insert after selected**.
- In "after selected" mode the add button / double-click calls `insert(comp, selectedIdx + 1)`.
- Edge cases: nothing selected -> append; pump selected -> index 1.
- The new element's `diameter_mm` (and a transition's `d_in_mm`) comes from `components[insertIdx - 1].outDiameter_mm`.
- Drag-and-drop behaviour unchanged.

## Acceptance criteria
- [ ] Toggle state is visible and persists (localStorage is fine)
- [ ] Insertion index correct for all edge cases above
- [ ] Transition auto-selection uses the diameter of the preceding element, not the last one
- [ ] Downstream diameter propagation still runs once; `hasUserOverride('diameter_mm')` respected
EOF
)"

# ---- 3. Undo / redo ----------------------------------------------------------
mk "Undo / redo stack for pipeline edits" "enhancement,v1" "$(cat <<'EOF'
## Why
There is no undo. Context-menu delete and move (separate issues) make accidental data loss more likely.

## Approach
`components:change` already goes through one place. Keep a bounded stack of `PipelineStore.serialize()` snapshots and restore via `deserialize()`.

## Scope
- Bounded history (e.g. 50 steps), cleared on tab switch / new project / import.
- `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z`, coordinated with the existing keyboard controller (do not fire while typing in an input).
- Coalesce rapid edits (slider drag, typing in a prop input) into one step.
- Restoring must not push a new history entry.
- Selection and simulation state: define behaviour while the simulation is running (suggest: allowed only when idle, or stop the sim).

## Acceptance criteria
- [ ] Add / remove / move / property edit can be undone and redone
- [ ] Slider drags create a single undo step
- [ ] History does not leak across tabs
- [ ] `deserialize()` validation still applies on restore
EOF
)"

# ---- 4. Context menu ---------------------------------------------------------
mk "Right-click context menu on the pipeline canvas" "enhancement,v1" "$(cat <<'EOF'
## Scope
New pure-UI module (e.g. `ui/context-menu.js`); no simulation or physics changes.

- `contextmenu` listener on `DOM.canvasScroll` with `preventDefault()` to suppress the browser menu.
- Insertion index from `Interactions.clientToSVG` + `calcDropIdx`, same path as drag-and-drop.
- Click on a component (`closest('.component')`) -> menu for that component: **Select**, **Delete**, **Move left / right**.
- Click near the line -> **Insert here** with catalog submenu (`CatalogManager.makeComp` + `pipelineStore.insert`).
- Pump (index 0): no Delete, no "insert before", no move.

## Details to get right
- `calcDropIdx` is nearest-point based and always returns an index. Add a distance threshold so the menu only opens near the line.
- Close on Escape / outside click; cooperate with `zoom-controller` (pan/zoom) and `keyboard-controller` (both have their own listeners).
- Touch devices: `contextmenu` is unreliable (iOS). Add a long-press fallback or document it as desktop-only for now.

## Depends on
- `PipelineStore.move()` issue (for move actions)
- Undo / redo issue (recommended before shipping delete/move from the menu)

## Acceptance criteria
- [ ] Menu opens only on component or near-line right-clicks
- [ ] Actions call existing store methods; one `components:change` each
- [ ] Pump actions hidden
- [ ] Keyboard and outside-click dismissal work; no conflict with zoom/pan
EOF
)"

# ---- 5. Drag to reorder ------------------------------------------------------
mk "Drag components on the canvas to reorder" "enhancement,v2" "$(cat <<'EOF'
## Scope
Reuse the existing `ondragover` / `ondrop` and drop indicator.

- Make placed components draggable (not the pump).
- `ondrop` currently only knows `CatalogManager._pendingDrags`. Add a branch: dropped id already in the store -> `pipelineStore.move(id, dropIdx)`.
- Resolve the conflict with `handleComponentResize` handles (they use `mousedown`).
- Drop indicator must reflect the post-move layout (elbows change direction).

## Depends on
- `PipelineStore.move()`

Lower priority: the context-menu move actions cover the same need with less risk (and work on touch).
EOF
)"

# ---- 6. Label click to pin ---------------------------------------------------
mk "Make hover tooltips persistent on click" "enhancement,v1" "$(cat <<'EOF'
## Current
`renderer/tooltip-manager.js` shows data on `mouseenter` only.

## Expected
Clicking a component pins its tooltip (stays visible after the pointer leaves) until clicked again, another component is pinned, or Escape is pressed.

## Notes
- Needs a small piece of state (pinned component id) in `TooltipManager`.
- Pinned tooltip must keep updating from snapshots and survive `rebind()` / re-render.
- Unpin if the pinned component is removed.
- Keep the NaN-safe formatting.
EOF
)"

# ---- 7. Pause / continue -----------------------------------------------------
mk "Pause / Continue simulation" "enhancement,v1" "$(cat <<'EOF'
## Current
Only START / STOP; STOP resets time and volume.

## Expected
A PAUSED state that freezes `t`, volume and the tick loop while keeping the last snapshot, charts and tooltips visible; CONTINUE resumes from the same state (no pump re-ramp).

## Notes
- Extends the system state machine (`IDLE -> RUNNING -> ALARM`); decide how PAUSED interacts with ALARM.
- Flow animation: freeze particles (blade inertia should not restart).
- Editing while paused: either block or force a re-solve on resume.
- Update the HUD button and ARCHITECTURE.md state-machine section.
EOF
)"

# ---- 8. Pump flow rate -------------------------------------------------------
mk "Adjustable flow rate at the pump outlet" "enhancement,v1" "$(cat <<'EOF'
## Original roadmap item
"Initial flow rate at the pump outlet should be adjustable."

## Open question (needs a decision before implementation)
Flow is currently the operating point of the H-Q curve against the system curve (bisection), so it is not a free input. Clarify what "adjustable" should mean:
1. Adjust `Q_nom` / `Q_max` on the pump panel (already possible) and make the UI clearer, or
2. A speed / throttle control (relative speed `s`, affinity laws) that shifts the operating point, or
3. A fixed-flow mode (user sets Q, engine solves required head).

Option 2 fits the existing ramp model (`H(Q, s) = a0*s^2 + a1*s*Q + a2*Q^2`) with the least change.
EOF
)"

# ---- 9. Elbow orientation ----------------------------------------------------
mk "Automatic elbow orientation" "refactor,v1" "$(cat <<'EOF'
## Current
Elbow entry / exit directions come from the subtype (`rd`, `ru`, `ur`, `dr`) in `components/elbow.js`. The user must pick the right subtype for the current flow direction.

## Expected
When an elbow is placed, entry direction follows the previous element's exit direction, and the exit direction is chosen by the user (up/down/left/right) or a simple default. Engine and UI stay consistent (layout, height_m of following pipes).

## Notes
- Interacts with insert-after-selected and move(): inserting or moving an elbow changes the direction of everything downstream.
- Update ARCHITECTURE.md (layout section) if the contract changes.
EOF
)"

# ---- 10. Prop panel preview --------------------------------------------------
mk "Properties panel: default preview when nothing is selected" "polish,v1" "$(cat <<'EOF'
## Current
With no selection the panel shows only "SELECT A COMPONENT" (`UI.renderProps`).

## Expected
Show something useful instead: system defaults (`SystemConfig`: fluid, default diameter, pump defaults) or a short pipeline summary, with a hint to select a component.

## Notes
Read-only; no new overrides.
EOF
)"

# ---- 11. PRV animation -------------------------------------------------------
mk "Visual animation for the PRV component" "polish,v1" "$(cat <<'EOF'
## Current
`renderer/flow-animator.js` only keeps particle speed from freezing when the PRV is active. The PRV shape itself is static.

## Expected
Visible state feedback on the PRV (e.g. valve plug / spring movement or highlight) driven by `prvState` ('active' | 'inactive') and the K it is holding.

## Notes
Use snapshot data only; no engine changes.
EOF
)"

echo "Done. Open: https://github.com/$REPO/issues"
