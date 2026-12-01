# Native game hand cursors

The website uses the original PEAK cursor textures, with their decoded RGBA pixels
unchanged. Both PNGs are 64 × 64 pixels and use the game's hotspot at 32, 32.
There is no recoloring, silhouette redrawing, cropping or enlargement.

| Website asset | Game source, build 26542162 | Native state |
| --- | --- | --- |
| `web/src/cursors/hand-open.png` | `globalgamemanagers.assets`, Texture2D 57 `Cursor` | Default and mouse released |
| `web/src/cursors/hand-closed.png` | `sharedassets1.assets`, Texture2D 24 `Cursor2` | Left mouse button pressed |

## Verified source behavior

The installed `Assembly-CSharp.dll` class `CursorAnimation` passes these textures
directly to `Cursor.SetCursor(texture, new Vector2(32f, 32f), CursorMode.Auto)`.
`Start` selects `cursorOpen`; `Input.GetMouseButtonDown(0)` selects `curserClosed`;
`Input.GetMouseButtonUp(0)` restores `cursorOpen`. This code does not multiply a
color, scale or modify the texture. The serialized `CursorAnimation` components
in `level1` (path ID 49931) and `level3` (path ID 19615) confirm both bindings.

[Source evidence](cursor-source-evidence.json) records the assembly, serialized
objects, PNG files and decoded-pixel SHA-256 values. This identifies the actual
cursor assets rather than the separate passport hand icon or player hand meshes.

## Browser integration

`cursors.css` applies the open hand to default and clickable surfaces on
fine-pointer devices. `:root:active` switches both cursor variables to the closed
hand for the press; release restores the open hand. The cursor remains a native
CSS cursor, with no pointer-tracking script, overlay element or 3D renderer.
Text entry, waiting and unavailable states retain their separate semantic cursors.
The textures use absolute same-origin URLs so variables work across stylesheets.
