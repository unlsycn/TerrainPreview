# Terrain Preview

Explore [FreeTerraForged](https://github.com/ETcodehome/FreeTerraForged) terrain in 3D without launching Minecraft. Fly over a landscape, inspect slopes and elevations, and compare two presets side by side.

![Terrain Preview showing snow-covered ridges above a coastal valley](docs/preview.png)

## Quick start

From the project root, run the viewer with Nix or Node.js 24.

```sh
nix run .#offline
```

```sh
npm ci
npm run build
npm start
```

Open [127.0.0.1:4173](http://127.0.0.1:4173) and click **EN** for English. Try **Compare** on the first example, then drag the divider to see how changing the mountain scale affects the ridges.

## Live sampling

To try your own presets, point the viewer at a local FreeTerraForged checkout.

```sh
nix run . -- --ftf ../FreeTerraForged
```

With Node.js and JDK 21, use `npm start -- --ftf ../FreeTerraForged` instead.

Under **Sample FTF**, choose a width and grid step, then select **Generate terrain**. Double-click to refine a spot. Zoom out or pan beyond the current area to load more terrain. **Lock sampling** pauses new requests.

**Compare** and **Export → Snapshot** use the grid at the camera focus. **Export → Scene** saves the camera and cached grids for offline viewing.
