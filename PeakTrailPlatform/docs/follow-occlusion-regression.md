# Navigation foreground and player visibility

Navigation keeps distant terrain intact, even when it blocks a player. A player's DOM portrait remains visible above the canvas and uses 45% opacity when solid rendered terrain lies between that player and the camera.

## Current rendering policy

During packet-navigation follow, clear only the immediate camera foreground:

- Render with a near plane of min(6 metres, player view depth × 0.2), with a minimum of 0.08 metres. Close indoor views therefore retain their subject.
- Use GPU geometric clipping across the entire viewport. There is no sampled hole, edge fade, camera push, or deletion of a whole source renderer. A model crossing the near plane keeps its farther portion.
- Use the same temporary near plane for fog/water depth and the main pass. Restore the original projection in finally, including after rendering failures. Orbit, free camera, item-focus snapshots and DOM projections cannot inherit this temporary cut.
- Keep the existing Kiln facade and half-section policy independent.

TrailScene no longer instantiates FollowOcclusionModules or passes followOcclusion to geometry loading. Its old full-sight-line renderer masks and bounds work are not part of the navigation runtime. Section-only loading still needs its own geometry wrappers and source-module bounds.

## Portraits

Each screen-visible player is checked at most 10 times per second against the existing terrain BVH. This query only changes the portrait's opacity; it never changes geometry or camera placement. It respects actual rendered near depth (converted to distance along an oblique ray), sections, material culling and visibility. It stops 0.35 metres before the player to exclude immediate contact. Transparent and alpha-cutout foliage is not treated as a solid wall because a triangle hit cannot distinguish a leaf from a transparent texture pixel.

Clear portraits retain their original colour and opacity. Occluded portraits transition to 45% opacity; their labels remain mounted and clickable. Navigation portraits inside the foreground clip are also retained. Behind-camera, offscreen and beyond-far players still obey ordinary viewport limits. Existing overlapping portrait layout and per-member historical grouping are unchanged.

## Why full-source hiding was retired

The 2026-12-01 Level_118 shore recording exposed rectangular holes down to the water and vegetation left floating above them. The old footprint grew to nine metres with camera distance. Any ray hit removed the entire original renderer and all its material slots, including native generated terrain chunks.

At the same 983 recorded positions, the original code hid sources wider than 20 metres in every sample and contact sources in 875 samples. Typical removed chunks measured 31.75 × 14.03 × 54.11 metres and 30.46 × 8.74 × 32.67 metres. A conservative bounds/contact filter fixed those holes, but still relied on discrete rays and whole-renderer decisions. The selected approach replaces that mechanism with deterministic foreground clipping and persistent portraits.

Regression tests cover shared depth/main near planes, restoration after WebGL errors and follow exit, near/far clipping, close indoor views, fixed camera placement and the existing Kiln section. Portrait tests cover every player, oblique rays, near-clip survival, throttling, sections, source materials and independent opacity within historical groups.
