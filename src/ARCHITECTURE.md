# Code architecture guide

DOPPLER SHIFT is written in TypeScript for the jam. It will serve as the prototype
for a Unity game in C#. This guide sets the structure the code moves to so that
the port is a translation, not a redesign. New and rewritten code follows it now.
Existing code moves step by step (see Migration). The prototype is complete when
the whole game follows it.

## Components

- **Every game entity is a class** with its fields, properties and methods
  together: the encounter, a ship, a round, each installed unit, the CMS, each
  sensor, a contact. Plain records remain only for immutable data loaded from
  JSON (blueprints, catalogues) and for value objects (vectors, snapshots).
- **A ship is a component container.** It owns its units and calls them. A unit
  holds its hardware spec, its condition, its runtime state and the behaviour
  that changes that state, like a Unity component. Every installed unit
  inherits `SubSystem`.
- **Composition over inheritance**, the Unity practice the port follows:
  - Interfaces declare capabilities, for example `ISensor` or `IController`.
  - Base classes are flat, one level deep, and group similar components.
  - A base class holds only what every subclass shares by definition, such
    as `SubSystem`'s condition, power and effectiveness, and declares abstract
    methods.
  - Behaviour particular to a kind of component is never inherited. Two
    subclasses that need the same formula call the same static helper.
    `FlightModel` and `FlightPilot` are the precedent.
- **Pure formulas live in static helper classes**, the C# `static class`: a
  class with a private constructor and static methods, for example
  `RadarEquation.SignalToNoise(...)`.

## The update loop

- **The encounter owns the top-level objects**: ships, rounds, the environment
  and the fleet nets. It ticks damage effects before automatic repair, then
  orders, ship and round flight, space, energy, emissions, snapshot,
  sensing, weapons, communications and crew. In each phase call the same
  method on each participating object in id order. Existing rounds move using
  the last completed observation. Ships and rounds enter the snapshot
  at the same time. A launch in the weapons phase can receive an update
  immediately and first moves in the following interval.
  Each ship owns its section integrity. Each fitting owns its restart and
  restoration work. The bridge reads these balances without advancing them.
- **A ship's phase method calls its units in a documented order.** For example,
  `Ship.Sense(...)` calls `Cms.Update(...)`, and the CMS runs each sensor's
  `Observe(...)`, fuses the looks, identifies, interrogates and hands off to fire
  control.
- **Keep observations distinct from the bridge labels.** A look identifies
  its receiver with `eObservationChannel`. Its `eTrackSource` projects the
  public label, so search and fire control both contribute to R. The fire
  control unit holds one public number. Sensing can move it to the row
  carrying the measured echo. A manual order starts a new dwell cycle.
  The bridge follows the held row after simulation steps. Only automatic
  transfers carry matching queued orders and semi-active guidance.
  The bridge and execution check `LaunchChannel` on their own snapshots.
  `ContactQueries.DisplayedReference` maps a hidden selection to its
  shared row without transferring identity or spectrum history.
- **Separate the contact from its operator and behaviour.** The picture
  associates a reply with a single measured point. An FCR transfer can
  carry a tentative vessel outline. It carries no credentials.
  `ContactIdentity` owns the evidence for one lifetime. `ContactAffiliation`
  interprets that evidence relative to the observer. Current RWR warnings
  are separate. Captains apply their own risk policy to the same view as
  the player, without reading the hidden operator.
- **Inside a phase an object reads the snapshot taken for that phase, never
  another object's live state.** The order of objects within a phase therefore
  cannot change the result.
- **Naming.** A component's per-tick step is named `Update`; a ship's phase
  methods are named for their phase.
- **In Unity a ship's units become components of the ship.** Whether they are
  MonoBehaviours or plain classes driven by one is decided at the port. Either
  way the simulation must run headless at a fixed step and copy itself for
  forecasts, so the TypeScript keeps both properties. Rendering and UI read
  views and write into the simulation only through orders.

## Encapsulation

- Fields are private. Reads go through read-only properties, and changes go
  through methods (orders, commands). No module writes into another class's
  fields.
- Consumers outside the simulation (render, UI, AI) read interfaces and views,
  in the way `TrackView` works now, not internals.
- Exposed collections are `ReadonlyArray` and `ReadonlyMap` (C# `IReadOnlyList`
  and `IReadOnlyDictionary`).

## Style: C# conventions in TypeScript

- **Braces** follow Allman style: the opening brace goes on its own line for
  types, members and blocks. Indent by 4 spaces.
- **Names**:
  - PascalCase for classes, interfaces (with an `I` prefix), methods,
    properties, public fields, constants and static read-only values;
  - `_camelCase` for private and protected fields;
  - camelCase for parameters and locals;
  - enums keep the `e` prefix and PascalCase members ([enum guide](ENUMS.md));
  - unit suffixes keep their underscore (`Range_km`, `_range_km`), and JSON
    keys keep their data names.
- **Members** each have an explicit access modifier (`public`, `protected` or
  `private`) and an explicit return type. Use `readonly` wherever C# would.
- **Files** hold one public class each and are named after it, for example
  `ContactPicture.ts`.
- **TypeScript that ports cleanly**:
  - `null`, not `undefined`, for an absent value;
  - enums, not string unions;
  - classes, not structurally typed tagged unions;
  - `Map` for dictionaries;
  - no module-level mutable state;
  - an explicit `Clone()`, not an object spread, to copy an instance;
  - no generators;
  - numbers are doubles unless the name says count or index.

## Simulation rules

These project rules are unchanged:

- a fixed step;
- seeded RNG streams passed in through constructors;
- no DOM, canvas or audio in `src/sim`;
- tuning and catalogues in JSON, checked by `data.ts`.

## Migration

- Code moves when a task rewrites it. A pure move or restyle is its own commit,
  and its tests give identical results.
- Order:
  1. sensors and the CMS;
  2. the ship: `SpaceShip` becomes a `Ship` class over its units;
  3. the encounter's phases;
  4. weapons and rounds;
  5. AI captains and fleet command;
  6. the sector director and generator;
  7. the seams to render and UI.
- Inherited members keep their current names until their base class
  migrates: a migrated sensor still calls `effectiveness()` on `SubSystem`
  and overrides `copy()`. Lint accepts any name on an `override`.
- While consumers still use old record fields (`ship.sensors`, `ship.rwr`),
  those fields become getters onto the new classes' state. The getters go
  when their consumers migrate. `RadarControls` is such a seam: it is the
  `RadarState` record over `SearchRadar` and `FireControlRadar`.
- `npm run lint` (ESLint, part of `test:precommit`) checks every file under
  `src` whose name starts with a capital letter. The PascalCase file name marks
  a migrated file. Lint checks braces, indentation, names, access modifiers,
  return types, one class per file, generators and module-level `let`. The
  rules are in `eslint.config.js`.
