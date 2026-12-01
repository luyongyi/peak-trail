# Website hand cursors

The two hand SVGs adapt the user's supplied white PEAK four-digit hand silhouette
to small website cursors. They are vector drawings, not renders of the player mesh.
Both are 64 × 64 pixels, retaining the requested double-size cursors.

- `point.svg`: extended index finger, roughly 18° left of vertical; hotspot 24, 4.
- `hand.svg`: extended middle finger; hotspot 33, 5.
- Both contain three long fingers and one tucked thumb, with no fifth finger,
  fingernails, glove cuff or cuff button.
- White silhouettes and transparent fold details match the supplied reference;
  there is no colored outline, shading or background rectangle.

## Local game references checked

- `data/avatar-assets/26155610/customization/Passport_Hand-sharedassets3-assets-321.png`:
  original four-digit palm silhouette, rounded fingertips.
- Installed build 26542162, `resources.assets`, player `MainMesh` (Mesh 1105,
  SkinnedMeshRenderer 24915): Thumb, Index, Middle and Pinky bone chains, no Ring.
- Build 26542162, `sharedassets1.assets`, Texture2D 24 `Cursor2`: UI palette and outline.
- `resources.assets`, Mesh 1254 `chubby hand pioint`: checked as an additional
  shape reference; not shipped because it includes the forearm and has no
  matching middle-finger pose.

`M_Scout skin` / `M_PingHand` use runtime skin-tone overrides. Their serialized
material color is not a universal player skin color. The user selected the white
silhouette reference instead of a particular player skin tone or the `Cursor2` palette.

The browser loads the SVGs as native CSS cursors only on fine-pointer devices.
There is no pointer-tracking script or 3D renderer attached to the cursor.
