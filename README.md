# Testing-Build-Wall-and-Roof
New rule to build wall

A test app that rebuilds, in 3D, a house that already has drawings. It is not for designing a new
house, so walls and roof are not drawn or sized by hand. So far it has the interface only: it cannot read
a drawing yet.

## Run it

```
npm install
npm run dev
```

Then open the address it prints. `npm run build` runs the type check and makes the production build.

## What works

- **Open drawing** picks a DXF or DWG file. Nothing is read from it yet.
- **Show a sample house** shows a made-up house, to see what a rebuilt one will look like.
- The project or house name, top left: taken from the file name, click it to change it. It is not saved yet.
- **3D model** and **Floor plan** views, bottom left. Wheel zooms, wheel drag moves, right drag turns the 3D view.
- The **view cube**: click a face, edge or corner to look from there, drag it to turn the house, or click the
  small house for the starting view. The ring shows north.
- **Commands**: just start typing. The text shows in the small box at the bottom of the drawing area and beside
  the mouse, with the commands that match. Enter runs the marked one, the arrow keys move the mark, Esc
  cancels. Click the box to see them all. `SECTION F 2000` cuts 2000 mm from the front (H height, F front, S side).
- Click a wall or the roof to see its sizes.
- The ticks at the bottom left: Roof, Walls and Slab show or hide those parts, See-through walls turns the
  walls to glass, and Section cuts the house. For a section pick a horizontal or a vertical plane, type its
  height above the floor or its distance from the front or left side, and swap which side is kept.

The empty strip above the drawing is kept for the tools to come.

Sizes are for layout only. Nothing is design checked.

## Code

| File | What it does |
| --- | --- |
| `index.html`, `src/style.css` | The page and its look |
| `src/main.ts` | Joins the panels to the house and the drawing area |
| `src/house.ts` | House sizes, the wall and roof shapes worked out from them, and the made-up sample |
| `src/command.ts` | The command line; the commands are listed in `src/main.ts` |
| `src/section.ts` | Section cuts: the plane and the solid faces it leaves |
| `src/cube.ts` | The view cube |
| `src/view.ts` | 3D and floor plan drawing, mouse, selection |
