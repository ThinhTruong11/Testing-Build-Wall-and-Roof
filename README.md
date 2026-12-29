# Testing-Build-Wall-and-Roof
New rule to build wall

A test app that rebuilds, in 3D, a house that already has drawings. It is not for designing a new
house, so walls and roof are not drawn or sized by hand. So far it reads the walls, doors and
windows, and the roof from its hatches or lines; the slab comes later.

## Run it

```
npm install
npm run dev
```

Then open the address it prints. `npm run build` runs the type check and makes the production build.

## What works

- **Open drawing** reads the walls from a DXF file. A DWG has to be saved as DXF first. Walls come from the lines on
  layer `GENERIC-WALL`, or from other wall layers when there is none, and brick from the `ANSI32` hatch. Doors and
  windows are the gaps in the lines: from text on layer `GENERIC-OPENING` (`W1, 1.0H, 1.2W`) and the door or opening
  schedule, then door and window blocks. Blocks ending in `_E1` to `_E8` are elevations and give the head heights. The rules are in `docs/quy-tac-tuong.md` (in Vietnamese).
- The panel on the right lists what was found and what to check. Click a wall for its type and layers. Click a
  door or window to change its type, height, sill or head, or its distance from the
  nearest corner; its width follows the wall lines. Changes are kept in this browser for the next time the same file is opened.
- **Show a sample house** shows a made-up house, to see what a rebuilt one will look like.
- The project or house name, top left: taken from the file name, click it to change it. It is not saved yet.
- **3D model** and **Floor plan** views, bottom left. Wheel zooms, wheel drag moves, right drag turns the 3D view.
- The **view cube**: click a face, edge or corner to look from there, drag it to turn the house, or click the
  small house for the starting view. The ring shows north.
- **Commands**: just start typing. The text shows in the small box at the bottom of the drawing area and beside
  the mouse, with the commands that match. Enter runs the marked one, the arrow keys move the mark, Esc
  cancels. Click the box to see them all. `SECTION F 2000` cuts 2000 mm from the front (H height, F front, S side).
- Click a wall or a roof face to see its sizes. The pitch of the roof can be changed there, for the whole roof or one
  face, and is kept in this browser for the next time the same file is opened. The rules for the roof are in `docs/quy-tac-mai.md` (in Vietnamese).
- The ticks at the bottom left: Roof, Walls and Slab show or hide those parts, See-through Wall & Roof turns the
  walls to glass, and Section cuts the house. For a section pick a horizontal or a vertical plane, type its
  height above the floor or its distance from the front or left side, and swap which side is kept.

The empty strip above the drawing is kept for the tools to come.

Sizes are for layout only. Nothing is design checked.

## Code

| File | What it does |
| --- | --- |
| `index.html`, `src/style.css` | The page and its look |
| `src/main.ts` | Joins the panels to the house and the drawing area |
| `src/dxf.ts` | Reads lines, hatches and text from a DXF file |
| `src/layers.ts` | Picks the wall layers |
| `src/walls.ts` | Finds the walls in the lines and builds the house |
| `src/openings.ts` | Tells doors, windows and doorways apart and finds their sizes |
| `src/schedule.ts` | Reads the door and opening schedules |
| `src/elevations.ts` | Checks the openings against the elevations |
| `src/levels.ts` | Wall height from the floor and ceiling levels |
| `src/roof.ts` | Finds the roof faces, their pitch and height |
| `src/saved.ts` | Keeps the changed pitches, doors and windows for the next time |
| `src/parapet.ts` | Closes the space between the outside walls and the roof |
| `src/house.ts` | What a house is made of, and the made-up sample |
| `src/command.ts` | The command line; the commands are listed in `src/main.ts` |
| `src/section.ts` | Section cuts: the plane and the solid faces it leaves |
| `src/cube.ts` | The view cube |
| `src/view.ts` | 3D and floor plan drawing, mouse, selection |
