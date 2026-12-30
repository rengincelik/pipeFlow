# PipeFlow

> **[▶ Open Live Demo](https://rengincelik.github.io/pipeFlow/)**

A real-time simulation app that runs entirely in the browser. You build a pipe system by drag and drop (pumps, pipes, valves, elbows, reducers), press start, and the engine recalculates pressures and flows every 100 ms while charts and diagnostics update live.

Plain JavaScript (ES modules): no framework, no dependencies, no build step.


---

## Highlights

- **Layered architecture** — the simulation layer has no DOM access: the physics is plain functions, run by a separate engine class. State changes are published through a custom `EventEmitter`, and the engine reports each tick to rendering and UI through callbacks.
- **Tick-based engine with a state machine** — `IDLE → RUNNING → ALARM`, with a pump start-up ramp and overload detection.
- **Iterative solvers every tick** — fixed-point iteration for pipe friction, bisection for the pump operating point, and an inner convergence loop for the pressure relief valve.
- **Rule engine** — 24 diagnostic rules run alongside the simulation without stopping it; each result has a severity, the affected component and advice.
- **Extensible components** — a new component type is a class plus a calc function and a catalog entry (see [Adding a New Component](#adding-a-new-component)).
- **Persistence** — JSON import/export and per-tab auto-save in `localStorage`.
- **SI internally, units at the edge** — all calculations in SI; metric/imperial conversion happens only in the display layer.

### Run locally

ES modules do not load from `file://`, so serve the folder with any static server:

```sh
python3 -m http.server 8000     # then open http://localhost:8000
```


---

## How It's Built

### Stack

- **Vanilla JS (ES Modules)** — no framework, no bundler, no build step
- **SVG** — pipeline canvas, component geometry, layer system
- **Canvas 2D** — chart rendering, flow particle animation
- **requestAnimationFrame** — particle animation loop
- **setInterval (100 ms)** — simulation tick loop

### Architecture

```
main.js
├── core/
│   ├── event-emitter.js      — publish/subscribe between modules
│   └── override-mixin.js     — user values over system defaults
├── state/
│   ├── pipeline-store.js     — component CRUD, layout, diameter propagation
│   ├── system-config.js      — global defaults, override system
│   ├── tab-manager.js        — multiple projects as tabs
│   └── project-io.js         — JSON import/export, localStorage auto-save
├── components/               — pump, pipe, elbow, transition, valve, prv
├── simulation/               — no DOM access; pure calculations + orchestration
│   ├── simulation-engine.js  — state machine, tick loop
│   ├── operating-point.js    — solves the system each tick (bisection)
│   ├── component-calcs.js    — pressure change per component type
│   ├── fluid-mechanics.js    — friction factor, Reynolds, minor losses
│   ├── k-table.js            — CFD K(Re) table: parse and look up
│   └── engine-constants.js   — tolerances, iteration caps, enums
├── diagnostics/
│   ├── diagnostic-rules.js   — 24 rule objects
│   ├── diagnostic-engine.js  — throttled evaluate(), observer pattern
│   └── diagnostic-panel.js   — runtime DOM patch into Analysis panel
├── renderer/
│   ├── svg-renderer.js       — layout calculation, SVG drawing, layer system
│   ├── chart-renderer.js     — dual-panel Canvas 2D chart
│   ├── flow-animator.js      — continuous particle system, Bézier elbows
│   └── tooltip-manager.js    — hover data, NaN-safe formatting
├── ui/, input/               — panels, catalog, zoom, keyboard shortcuts
└── data/
    ├── catalogs.js           — component catalog, DN list, materials
    ├── fluid-model.js        — empirical fluid models (ρ, μ, vapour pressure)
    └── unit-system.js        — metric / imperial display conversion
```

### Data Flow

```
User interaction
    ↓
PipelineStore  →  SVGRenderer · FlowAnimator · DiagnosticEngine (config rules)

SimulationEngine._tick()  [every 100 ms]
    ↓
DiagnosticEngine.evaluate(snapshot)   ← physics + pump rules
    ↓  onTick(snapshot)
    ├── FlowAnimator.update()
    ├── ChartRenderer.draw()
    └── UI.updateHUD()
```

### Simulation State Machine

```
          start()
IDLE ──────────────→ RUNNING
  ↑                      │ alarm
  └──────── stop() ───────┘
                     ALARM
              (deadhead > 5 s → OVERLOAD)

Pump: STOPPED → RAMPING (0–2 s) → RUNNING → OVERLOAD
```

### Adding a New Component

```javascript
// 1. components/myelem.js
import { ComponentBase, registerComponentType } from './base.js';

class MyElem extends ComponentBase {
  constructor() { super('myelem', 'default'); }

  static get CONSTRAINTS() {
    return { length_m: { min: 0.5, max: 200, step: 0.5, unit: 'm' } };
  }

  getParams() {
    return { type: 'myelem', diameter_mm: this.resolve('diameter_mm') };
  }

  shapeSpec(layout) { /* SVG shape definition */ }
  renderPropsHTML()  { /* Property panel HTML   */ }
}

registerComponentType('myelem', 'default', () => new MyElem());

// 2. Add a calc function in simulation/component-calcs.js
//    and a case in simulation/operating-point.js
// 3. Add entry to CATALOG_DEF in data/catalogs.js
// 4. Add import to imports.js (registration order matters)
```

### Override System

Every component falls back to `SystemConfig` defaults; per-element overrides are supported:

```javascript
comp.resolve('diameter_mm')           // override value, or SystemConfig default
comp.override('diameter_mm', 80)      // system-set (propagation)
comp.override('diameter_mm', 80, true)// user-set (from property panel)
comp.hasOverride('diameter_mm')       // any override present?
comp.hasUserOverride('diameter_mm')   // user-set specifically?
```

Diameter propagation (`propagateDiameterFrom`) skips components where `hasUserOverride('diameter_mm')` is true.


---

## Physics Model

The engine models 1D steady flow of a Newtonian fluid through components connected in series.

**Flow calculation** uses the continuity equation. Flow rate (Q) is conserved along the pipeline; velocity updates automatically at diameter changes.

**Major losses** — Darcy-Weisbach equation:

```
ΔP = f · (L/D) · ½ρv²
```

Friction factor (f): `f = 64/Re` in laminar flow (Re < 2300); Colebrook-White iteration in turbulent flow (Re ≥ 4000); linear interpolation between the two in the transitional band, so f(Re) stays continuous.

**Minor losses** — K-coefficient method:

```
ΔP = K · ½ρv²
```

K values: elbows use `K = f_t · (L/D)eq` with the fully turbulent friction factor `f_t = 0.25 / log10(3.7·D/ε)²` (Crane TP-410); valves use type + opening-dependent K tables with linear interpolation.

**Transitions (reducer / expander)** — Crane TP-410 conical correlations, K referenced to the small-pipe velocity, β = d_small / d_large, θ = total cone angle:

| | θ ≤ 45° | θ > 45° |
|---|---|---|
| Expansion | `2.6·sin(θ/2)·(1−β²)²` | `(1−β²)²` (Borda-Carnot) |
| Contraction | `0.8·sin(θ/2)·(1−β²)` | `0.5·(1−β²)·√sin(θ/2)` |

An expander or reducer can also take a user-set K, which wins over everything else. For expanders with a cone angle above 45° you can import a K(Re) table written by the `step_k` tool of [cfd-simulation](https://github.com/rengincelik/cfd-simulation). It is used when the area ratio is within 10 % and Re is inside the table; otherwise the formula applies. The table comes from a 2D laminar **planar** solver, so for a round pipe it is an approximation.

The Bernoulli term `½ρ(v₁² − v₂²)` is added in both cases. If the diameter changes between two components without a transition fitting (manual override), the joint is treated as a sudden expansion/contraction.

**Flow regime** by Reynolds number:

| Re | Regime |
|----|--------|
| < 2 300 | Laminar |
| 2 300 – 4 000 | Transitional |
| > 4 000 | Turbulent |

**Fluid model** — density (ρ) is a polynomial in temperature; dynamic viscosity uses the Vogel equation `μ = A·exp(B / (T + C))`, fitted to reference data; vapour pressure is used for the cavitation check.

| Fluid | Range | Viscosity fit (data range, max error) | Vapour pressure |
|-------|-------|------|------|
| Water | 0 – 150 °C | 0 – 100 °C, 0.5 % | Antoine |
| Ethylene Glycol 50 vol% | −30 – 120 °C | −18 – 93 °C, 2.4 % | Raoult (x_water = 0.756) |
| Glycerin | 0 – 100 °C | 0 – 100 °C, 4.3 % | negligible |
| Engine Oil SAE 30 | 0 – 120 °C | 0 – 100 °C, 1.1 % | negligible |

Outside the fitted data range the viscosity is extrapolated.

**Pump model** — H-Q curve fitted from three operating points (shutoff, nominal, max flow) using a 2nd-degree polynomial; inconsistent inputs fall back to a parabola through shutoff head and max flow and the pump panel shows a warning. Operating point solved each tick via bisection. Start-up ramp (2 s) follows the affinity laws: `H(Q, s) = a0·s² + a1·s·Q + a2·Q²`, s = n/n_nom. Deadhead protection: overload alarm after 5 s of zero flow. The line discharges to atmospheric pressure.

**Suction side and NPSH** — the pump draws from a tank with liquid level `z` relative to the pump centreline (+ flooded, − lift) and surface pressure `P_tank` (gauge), through a suction line of the pump diameter (length `L_s`, fittings `K_s`):

```
P_s   = P_atm + P_tank + ρ·g·z − (f·L_s/D + K_s)·½ρv²
NPSHa = (P_s − p_vap) / (ρ·g)
NPSHr = c0·s² + c2·Q²        fitted through NPSHr at Q_nom and at Q_max (pump datasheet)
```

Suction static head and losses also shift the operating point. Diagnostics flag NPSHa < NPSHr (critical) and a margin below `max(1.1·NPSHr, NPSHr + 0.5 m)` (warning, after ANSI/HI 9.6.1). No deadhead alarm is raised while the pump is still ramping up.

**PRV (Pressure Reducing Valve)** — set pressure is gauge. Inner convergence loop adjusts K to hold the downstream set pressure; K never drops below the open-body loss `K_open = 340·f_t` (globe-pattern body, Crane TP-410).

**Pressures** — the engine works in absolute pressure; line pressures are displayed as gauge (bar(g) / psig).

**Limitations** — steady state at every tick (no water hammer / fluid inertia); single series line, no branches; one suction line in the pump diameter; a column that drops below vapour pressure is flagged but liquid column separation is not modelled.

### Supported Components

| Component | Calculation Method |
|-----------|-------------------|
| Pump | H-Q polynomial → bisection operating point |
| Pipe | Darcy-Weisbach + Colebrook-White |
| Elbow | K-coefficient (angle-dependent: RD, RU, UR, DR) |
| Reducer | Contraction loss + Bernoulli |
| Expander | Crane TP-410 / Borda-Carnot (or imported CFD table) + Bernoulli |
| Gate Valve | Crane TP-410 K-table, partial opening |
| Ball Valve | Crane TP-410 K-table, partial opening |
| Butterfly Valve | Crane TP-410 K-table, partial opening |
| Globe Valve | Crane TP-410 K-table, partial opening |
| Check Valve | Fixed K, full-open only |
| PRV | Iterative K-model, set pressure target |

### Alarm System

| Code | Level | Trigger |
|------|-------|---------|
| `DEADHEAD` | warning → critical | Pump running, flow = 0 for > 5 s |
| `NEGATIVE_PRESSURE` | warning | Absolute pressure below the fluid vapour pressure at any node (cavitation) |
| `HIGH_VELOCITY` | info | Pipe velocity > 3 m/s |
| `CONVERGENCE_FAILURE` | warning | Bisection did not converge |

Warnings and critical alarms stop the simulation. Info alarms pass silently.

### Diagnostics System

Runs in parallel with the alarm system — analyses the hydraulic state without stopping the simulation.

**24 rules across 5 categories:**

| Category | Rules |
|----------|-------|
| A — Flow & Pressure | High/low velocity, laminar/transitional flow, negative pressure, nearly-closed valve, high minor loss |
| B — System Layout | Low pressure headroom, consecutive globe valves, short pipe after pump, flash risk |
| C — Pump Health | BEP deviation (warning / critical), low efficiency, NPSH insufficient / low margin, near deadhead, near shutoff |
| D — Configuration | Diameter mismatch, long pipe segment, steep transition |
| E — Advice | Suggest larger DN, suggest control valve, suggest pump reselection |

Results appear in the **Diagnostics** tab inside the Analysis panel. Clicking a result selects the relevant component on the canvas.

### Industry Thresholds

| Parameter | Green | Yellow | Red |
|-----------|-------|--------|-----|
| Pipe velocity (water) | 0.5 – 2.5 m/s | 2.5 – 3.5 m/s | > 3.5 m/s |
| Pipe velocity (viscous) | 0.3 – 1.5 m/s | 1.5 – 2.5 m/s | > 2.5 m/s |
| Reynolds number | > 10 000 | 4 000 – 10 000 | < 4 000 |
| Pump efficiency | > 70 % | 50 – 70 % | < 50 % |
| BEP deviation | ± 20 % | ± 30 % | > ± 30 % |
| Node pressure (absolute) | > p_vap + 0.5 bar | p_vap – p_vap + 0.5 bar | < p_vap |


---

## Using It

### Building a Pipeline

1. Select a component from the left panel (Catalog)
2. Drag and drop it onto the canvas — or double-click to append at the end
3. Components connect automatically; diameter mismatches are flagged with a `!` indicator
4. The pump is always at the start of the pipeline and cannot be removed

### Component Settings

Click any component to open its parameters in the Properties panel. Fields left blank use the system default. Only enter values where you need something different from the default.

### Running the Simulation

Press **START**. The pump ramps to full speed over 2 seconds.

While running you can:
- Adjust valve opening → results update on the next tick (100 ms)
- Click a component → its bar is highlighted in the chart
- Watch the Diagnostics tab for hydraulic advice in real time

Pressing **STOP** resets the timer and volume counter.

### Reading the Analysis Panel

**Chart tab** — two panels side by side:
- Left: stacked bar chart — pressure drop per component (major loss + minor loss)
- Right: 60-second time-series — selected metric over time

Available metrics: ΔP · Pressure · Velocity · Flow

**Diagnostics tab** — live hydraulic analysis. Each item shows severity (critical / warning / info), the affected component, and an advisory message. Click an item to expand detail and advice; click again to select the component on the canvas.

### Units

Toggle between **SI** and **Imperial** with the units button in the top bar. All internal calculations remain in SI; display conversion is applied at the UI layer only. Input fields always accept metric values.

### Import / Export

- **Export JSON** — saves the current pipeline to a `.json` file
- **Import JSON** — loads a previously exported pipeline
- Projects are also auto-saved to browser localStorage per tab


---

## License

MIT
