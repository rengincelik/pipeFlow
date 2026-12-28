# PipeFlow — Architecture

This document explains how PipeFlow is put together: the layers, how data moves through them, what the simulation does every tick, and the rules the code relies on. The README covers usage and the physics formulas; this file covers structure.

---

## 1. Overview

PipeFlow is a browser-only 1D hydraulics simulator for a **single series pipe line**: a pump, followed by pipes, elbows, transitions and valves, discharging to atmosphere. It is plain JavaScript (ES modules) with no framework, no bundler and no dependencies.

Three loops run independently:

| Loop | Driver | Rate | Work |
|---|---|---|---|
| Edit loop | user events → `PipelineStore` events | on demand | layout, SVG re-render, config diagnostics |
| Simulation loop | `setInterval` in `SimulationEngine` | 100 ms (`TICK_MS`) | solve operating point, build snapshot, alarms |
| Animation loop | `requestAnimationFrame` in `FlowAnimator` | display rate | particle animation from the latest snapshot |

Diagnostics ride on the simulation loop but are throttled to 500 ms.

---

## 2. Layers and dependency rules

```
┌───────────────────────────────────────────────────────────────┐
│ main.js — composition root: creates every object, wires events │
├──────────────┬───────────────┬──────────────┬─────────────────┤
│ ui/ input/   │ renderer/     │ diagnostics/ │ state/          │
│ panels, HUD, │ SVG canvas,   │ rules,       │ store, config,  │
│ catalog,     │ chart, flow   │ engine,      │ tabs, project   │
│ keys, zoom   │ animator,     │ panel        │ I/O             │
│              │ tooltip       │              │                 │
├──────────────┴───────────────┴──────────────┴─────────────────┤
│ components/ — component classes (params, geometry, prop panel) │
├───────────────────────────────────────────────────────────────┤
│ simulation/ — engine + pure physics (no DOM)                   │
├───────────────────────────────────────────────────────────────┤
│ core/ (EventEmitter, OverrideMixin)  data/ (catalogs, fluids,  │
│ units)  utils/ (H-Q math, layout, sanitize)                    │
└───────────────────────────────────────────────────────────────┘
```

Rules:

1. **`simulation/` has no DOM access.** `fluid-mechanics.js` and `component-calcs.js` are pure functions; `operating-point.js` is pure apart from calling `getSafeParams()` on components. `simulation-engine.js` holds the state and timer.
2. **The engine never imports renderers or UI.** It reports through callbacks (`onTick`, `onAlarm`, `onStateChange`). `main.js` connects them.
3. **Components describe themselves, they do not draw the page.** A component returns parameters (`getParams`), an SVG shape spec (`shapeSpec`) and properties HTML (`renderPropsHTML`). Renderers and panels decide where to place them.
4. **SI inside, display units at the edge.** All state and calculations use SI (Pa, m³/s, m, kg/m³, Pa·s; diameters in mm). Conversion to metric/imperial and gauge display happens only in `data/unit-system.js` callers.
5. **Pressure is absolute in the engine, gauge on screen.** Engine pressures start at `P_ATM`. The UI shows line pressures through `Units.gauge()` (bar(g) / psig). Pressure differences use `Units.pressure()`. User-entered pressures (PRV set point, suction tank) are gauge and are converted where they enter the engine.
6. **Shared physics helpers live in one place.** For example, `frictionFactorFullyRough` (Crane f_t) is in `fluid-mechanics.js` and is used by both elbows and the PRV.

---

## 3. Directory map

```
main.js                     composition root: DOM refs, Actions, UI, event wiring, boot
imports.js                  re-exports + side-effect imports that register component types

core/
  event-emitter.js          on / off / emit
  override-mixin.js         per-component overrides over SystemConfig defaults

state/
  system-config.js          global defaults (fluid, pipe, pump, suction, valve), emits 'change'
  pipeline-store.js         ordered component list, selection, layout, diameter propagation,
                            serialize / deserialize, mismatch warnings
  tab-manager.js            multiple projects as tabs, tab list in localStorage
  project-io.js             save / load / new / import / export JSON

components/
  base.js                   ComponentBase, type registry, createComponent, SVG helpers
  pump.js pipe.js elbow.js transition.js valve.js prv.js
  validation.js             getSafeParams sanitising: NaN, ranges, H-Q coefficient checks

simulation/
  simulation-engine.js      state machine, tick loop, snapshot, alarms
  operating-point.js        evaluateSystem (one pass along the line), bisection, PRV loop
  component-calcs.js        calcPump / calcPipe / calcElbow / calcTransition / calcValve / calcPRV
  fluid-mechanics.js        Re, friction factor, f_t, minor loss, valve K
  k-table.js                parse / look up the CFD K(Re) table for expanders
  engine-constants.js       tolerances, iteration caps, P_ATM, enums

diagnostics/
  diagnostic-rules.js       rule objects: component, system, advice
  diagnostic-engine.js      throttled evaluation, observers
  diagnostic-panel.js       renders results in the Analysis panel

renderer/
  svg-renderer.js           SVG layers, per-component <g> cache, labels, warning badges
  flow-animator.js          canvas particles, speed from snapshot velocities
  chart-renderer.js         dual-panel canvas chart (pressure / dP / velocity …)
  tooltip-manager.js        hover data per node
  svg-utils.js

ui/                         catalog, HUD updater, dropdowns, zoom
input/                      keyboard shortcuts
data/                       catalogs (fluids, DN list, materials, catalog groups),
                            fluid-model (ρ, μ, p_vap), unit-system
utils/                      hq-math (H-Q and NPSHr fits), layout, sanitize
css/                        one stylesheet per UI area, tokens.css for theme variables
```

---

## 4. Data model

### 4.1 Components

Every component extends `ComponentBase` (with `OverrideMixin` and `EventEmitter`) and is registered under `type:subtype`:

| type | subtypes | engine calc |
|---|---|---|
| `pump` | `centrifugal` | `calcPump` |
| `pipe` | `pipe` | `calcPipe` |
| `elbow` | `rd`, `ru`, `ur`, `dr` | `calcElbow` |
| `transition` | `reducer`, `expander` | `calcTransition` |
| `valve` | `gate`, `globe`, `ball`, `butterfly`, `check` | `calcValve` |
| `valve` | `prv` | `calcPRV` |

Contract of a component class:

- `static CONSTRAINTS`: min / max / step / unit per editable property (used by inputs).
- `getParams()`: the SI parameter object the engine needs. It may contain derived values (for example pump `hq_coeffs`, `npshr`, PRV `P_set_Pa`, `K_open`).
- `getSafeParams()`: `getParams()` passed through `validateParams()`. **The engine reads only this.**
- `shapeSpec(layout)`: SVG primitives plus label anchors, in local coordinates; `ComponentBase` rotates them by `entryDir`.
- `renderPropsHTML()`: properties panel markup. Inputs carry `data-prop`; `main.js` writes changes back with `override(prop, value, true)`.
- `outDiameter_mm`: the diameter handed to the next component (a transition returns `d_out_mm`).
- `serialize()` / `applySerializedData()`.

The first component is always the pump. `PipelineStore` keeps it at index 0, and `deserialize` refuses files that break this rule.

### 4.2 Overrides and SystemConfig

```
comp.resolve(key)  =  comp._overrides[key]  ??  SystemConfig.get(key)
```

- `override(key, value)` is a **system** override, for example when diameter propagation sets it.
- `override(key, value, true)` is a **user** override, recorded in `_userOverrides`.
- Diameter propagation (`PipelineStore._propagateDiameter`) copies each component's `outDiameter_mm` to the next component's `diameter_mm` (or to a transition's `d_in_mm`), and skips any component whose diameter is a user override.
- A change to `SystemConfig` emits `components:change`, so everything recomputes.

### 4.3 Layout

`utils/layout.js` (`computeLayout`) turns the ordered list into entries `{ comp, ix, iy, ox, oy }`. Each component advances the cursor by its pixel length in its exit direction. Elbows change direction. A pipe's elevation change (`height_m`) comes from its direction: up adds +length, down adds −length.

---

## 5. Events and wiring

```
user edit ──► component.override() ──► PipelineStore.emit('components:change')
                                            │
      ┌──────────────────┬──────────────────┼───────────────────┬────────────────────┐
      ▼                  ▼                  ▼                   ▼                    ▼
 UI.refreshCanvas   status bar,       animator.reset()    autosave to tab      DiagnosticEngine
 (SVGRenderer)      tooltip rebind    (if running)        (if idle)            .evaluate(null)
                                                                               config rules only

selection ──► PipelineStore.emit('selection:change') ──► canvas highlight, UI.renderProps(),
                                                          HUD live-element cache reset
unit toggle ──► Units.onChange ──► canvas, props panel, chart redraw

SimulationEngine._tick()
   └─► snapshot ──► DiagnosticEngine.evaluate(snapshot)   (throttled 500 ms)
                └─► onTick(snapshot) ──► FlowAnimator.update · ChartRenderer.draw · HUD · tooltip
                └─► onAlarm(alarms)  ──► status bar, toast, start button state
```

`main.js` is the only module that knows all of these objects. It holds three groups:

- `Actions`: start / stop / fluid change / zoom-to-fit.
- `UI`: render props, refresh canvas, toasts.
- `Interactions`: canvas click, drag and drop.

---

## 6. Simulation pipeline

### 6.1 State machines

```
System:  IDLE ──start()──► RUNNING ──significant alarm──► ALARM ──stop()──► IDLE
Pump:    STOPPED ──start()──► RAMPING (0–2 s) ──► RUNNING ──deadhead > 5 s──► OVERLOAD
```

Deadhead time is counted only in `RUNNING`, because during the ramp zero flow can be legitimate: the head grows with n².

### 6.2 One tick

```
_tick()                                          every 100 ms, t += 0.1 s
 ├─ guards: fluid valid, pump H-Q coefficients valid (a2 < 0)
 ├─ rampF = smoothstep(t / 2 s) = x²(3 − 2x)                  relative pump speed s = n / n_nom
 ├─ resolveOperatingPoint(components, pump, rampF, fluid, Q_prev)
 │    ├─ bisection on F(Q) = P_final(Q) − P_ATM over [1e-6, Q_hi]
 │    │     Q_hi = max(1.1·Q_max(true root of H-Q), 2·Q_prev, 0.01)
 │    │     each F(Q) is one evaluateSystem() pass
 │    └─ PRV outer loop (≤ 6): fix each PRV's K from its inlet pressure,
 │          re-solve until K and Q settle
 ├─ if not converged → Q = 0, evaluate once at Q = 0 for a pressure profile
 ├─ volume += Q·dt
 ├─ alarms (validation, convergence, deadhead, cavitation, velocity, PRV)
 ├─ snapshot → diagnostics → onTick
```

### 6.3 `evaluateSystem` — one pass along the line

```
P = P_ATM (suction tank reference), D = pump diameter
for each component i:
    if diameter jumps vs D without a transition → sudden expansion/contraction at the joint
    result = calc<Type>(params, P, Q, fluid)
    node   = { P_in, P_out, dP_major, dP_minor, v, Re, f, K, … }
    if a closed valve → every following node is DRY
    P = result.P_out ; D = result.D_out_mm
return { P_final = P, nodes, isBlocked }
```

Each calc function takes the inlet pressure and returns the outlet pressure. A component never sees another component, so the line is a fold over the list.

The pump is special: `calcPump` builds the suction pressure from tank pressure, static head and suction losses, adds `ρ·g·H(Q, s)`, and reports `NPSHa` / `NPSHr`. Its node's `P_in` is the flange suction pressure.

### 6.4 Snapshot

```js
{
  t, pumpState, sysState,
  Q_m3s, rampFactor, totalVolume_m3,
  fluid: { rho, mu, p_vap },
  nodes: [{
    id, type, subtype, name, nodeState,
    P_in, P_out,                      // absolute Pa
    dP_major, dP_minor, dP_junction, dP_total,
    v, Re, f, K, opening,
    H_actual, P_shaft, NPSHa, NPSHr,  // pump
    prvState, P_set_Pa,               // PRV
    negativePressure,                 // P below fluid vapour pressure
  }],
  alarms: [{ code, level, message, t }],
}
```

The last 600 snapshots (60 s) are kept for the chart.

### 6.5 Numerical settings (`engine-constants.js`)

| Constant | Value | Purpose |
|---|---|---|
| `TICK_MS` / `PHYS_DT` | 100 ms / 0.1 s | tick period, time step |
| `RAMP_DURATION` | 2 s | pump start-up |
| `OP_TOL`, `MAX_ITER_OP` | 1e-6 m³/s, 50 | bisection |
| `CW_TOL`, `MAX_ITER_CW` | 1e-8, 50 | Colebrook-White |
| `MAX_PRV_ITER`, `PRV_TOL`, `PRV_K_MAX` | 6, 1e-4, 1000 | PRV loop |
| `DEADHEAD_WARN` | 5 s | overload trip |

The model is quasi-steady: every tick is an independent steady-state solve (no fluid inertia, no water hammer).

---

### 6.6 Transition loss coefficient

`calcTransition` picks K in this order: the user's `K_manual`; the imported CFD table
(expander with cone angle above 45°, area ratio within 10 %, Re inside the table); the
built-in formula. The node reports which one as `K_source`. The table comes from the
`step_k` tool of the cfd-simulation project: a 2D laminar **planar** expansion, so for a
round pipe it is an approximation, not a validated value.

---

## 7. Fluids

`data/catalogs.js` holds `FLUID_DATA`: id, temperature range, and coefficients for

- density: a polynomial in T,
- viscosity: Vogel `μ = A·exp(B/(T + C))` in mPa·s,
- vapour pressure: `{ model: 'water_raoult', x_water }` or `{ model: 'none' }`.

`EmpiricalFluidModel.getProps(T)` returns `{ rho, mu_mPas, p_vap_Pa, … }`. `Actions.updateFluid` pushes `{ rho, mu, p_vap }` to the engine on every fluid or temperature change. The engine never reads the fluid catalog itself.

---

## 8. Diagnostics

`DiagnosticEngine` runs rules on three kinds of input:

| Kind | Signature | Runs | Examples |
|---|---|---|---|
| Component rules | `evaluate(comp, snapshot, allComps, node)` | per component | velocity, regime, NPSH, BEP, valve opening |
| System rules | `evaluate(snapshot, allComps)` | once | flash risk, pressure headroom, short pipe after pump |
| Advice rules | `evaluateAdvice(pass1Results, allComps)` | after pass 1 | larger DN, control valve, pump reselection |

Rules with `requiresSnapshot: true` are skipped when `evaluate(null)` is called (on edits while stopped); config-only rules run on every edit. Every result has the same shape (`{ id, category, severity, componentId, componentName, message, detail, advice, value, unit, threshold, timestamp }`), and `DiagnosticsPanel` and the tooltip both consume it.

Diagnostics never stop the simulation. Only the engine's own alarms (`_checkAlarms`) can move the system to `ALARM`.

---

## 9. Rendering

- **SVG canvas (`SVGRenderer`)**: fixed layers (spine, components, labels, nodes, overlay). Component `<g>` elements are cached by id and updated in place. Ids must be unique, which `PipelineStore.insert` enforces.
- **Flow canvas (`FlowAnimator`)**: transparent canvas over the SVG. Particle speed comes from the snapshot `v` times `rampFactor`; elbows use Bézier paths.
- **Chart (`ChartRenderer`)**: canvas, two panels, series per node or over time from the snapshot history. Units come from `Units`.
- **Tooltip and HUD**: read the latest snapshot. They use `Units.gauge` for line pressures and `Units.pressure` for differences.

---

## 10. Persistence

- **Project format** (`PipelineStore.serialize`, `version: 2`):
  ```js
  { version: 2, systemConfig: {…},
    components: [{ id, type, subtype, name, entryDir, exitDir,
                   overrides: {…}, userOverrides: [ … ] }] }
  ```
- **Storage**: tab list under `pf-tabs`, one project per tab under `pf-tab-{id}`. The old single-project key `pf-pipeline-v2` is read as a fallback.
- **Import and load are untrusted.** `deserialize` validates the whole file first and throws on anything invalid, leaving the current project untouched. Override and config values must be finite numbers, booleans or short plain strings. Unknown config keys are dropped. Names are stripped of HTML characters. Older saves without `userOverrides` treat a diameter that differs from its upstream component as user-set.

---

## 11. Invariants

- `components[0].type === 'pump'`.
- Component ids are unique within a project.
- The engine reads only `getSafeParams()`, never raw overrides.
- Engine pressures are absolute Pa; user pressures are gauge.
- Every calc function is pure: `(params, P_in, Q, fluid) → result`.
- The pump H-Q curve is concave (`a2 < 0`). Inconsistent inputs fall back to a parabola through `(0, H_shutoff)` and `(Q_max, 0)`, flagged with `hq_coeffs.fallback`.

---

## 12. Extension points

**New component type**
1. `components/<name>.js`: class with `CONSTRAINTS`, `getParams`, `shapeSpec`, `renderPropsHTML`; `registerComponentType(type, subtype, factory)`.
2. `components/validation.js`: a case in `validateParams` for its fields.
3. `simulation/component-calcs.js`: `calc<Name>(params, P_in, Q, fluid)` returning at least `P_out, D_out_mm, dP_major, dP_minor, v, Re, nodeState`.
4. `simulation/operating-point.js`: a case in the `evaluateSystem` switch.
5. `data/catalogs.js`: a catalog entry; `imports.js`: a side-effect import.
6. Optional: diagnostic rules, tooltip rows, CSS for its SVG classes.

**New fluid**: add an entry to `FLUID_DATA` with range, density polynomial, Vogel coefficients and a vapour pressure model.

**New diagnostic rule**: add an object to `diagnostic-rules.js` and list it in `COMPONENT_RULES`, `SYSTEM_RULES` or `ADVICE_RULES`.

---

## 13. Known limitations

- Single series line: no branches, loops or parallel pumps.
- Quasi-steady: no transient (water hammer, fluid inertia); the pump ramp only scales speed.
- One suction line in the pump diameter; the discharge end is atmospheric.
- Liquid column separation below vapour pressure is flagged but not modelled.
- Viscosity fits are extrapolated outside their data ranges (see README).
- Pump efficiency is constant; there is no efficiency curve and therefore no true BEP. `Q_nom` is used as the BEP reference.
