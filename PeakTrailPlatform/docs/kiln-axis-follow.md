# Kiln central-axis follow correction — 2026-11-29

The user identified the narrow branching structure inside the Kiln as the
rotation centre. Level_116's native hierarchy and horizontal Pipe slices agree
with the authored axis at Unity X=0, Z=2047. This structure is part of the Pipe
geometry; it has no separate central-pillar Transform. The bottom LavaPillar
props and summit support Pillar are different objects and must not define the
follow pivot.

The previous camera used the player's opposite radial bearing and a fixed 12 m
orbit at the default zoom. Its sightline crossed the axis before reaching the
player, looking outward. Changing the pivot coordinates would not fix that.

For Kiln axis follow, the horizontal order is now **camera → player → axis**.
The camera stays on the player's radial side, beyond the player. At default
zoom its eye-to-player distance is 36 rendered metres, with 18 m elevation.
Radius changes along the climbing route change the camera's orbit radius,
not its distance to the player. Height follows the displayed player position.
The source axis receives the same origin/Z reflection as the marker.

The displayed marker is already interpolated. A second angular damping stage
would break radial alignment, so only angle unwrapping is applied. Within 2 m
of the axis the previous bearing is held; a reliable bearing is reacquired at
4 m. Teleports and mode/axis changes reset the framing. A true crossing of the
axis can therefore change the view side; the policy does not invent a radial
direction at the exact axis.

No collision query moves the camera closer. Existing whole-module occlusion
handles foreground obstructions. Axis follow cuts the camera-facing half of
the native Pipe, retaining its far-side interior. It must not reflect that
cut to retain the entire near wall: that rule belongs to the older inner-eye
view. The local player-footing patch remains available.

Local verification uses the native Level_116 chapter and Pipe with simulated
positions, comparing the old and new camera and the production section and
occlusion code. This is a camera/geometry check, not a live multiplayer test.
Automated regressions cover radial ordering, changing route radius, elevation,
zoom, angle wrapping, near-axis noise, discontinuities and scene cut wiring.

## Live-site correction: ordinary map orbit

The follow correction above did not change the ordinary map browser. A direct
check of production Level_116 reproduced the reported eccentric rotation:
dragging the map moved the central climbing structure across the viewport.
Production JS matched the released commit, excluding a missed deployment.

`applySurveyPreset` still used the whole chapter's projected framing target.
The offset summit and entrance influenced that target; the Pipe metadata only
controlled the section plane. Exiting follow also replaced the orbit target
with a point eight metres in front of the camera.

Ordinary Kiln chapter orbit must share the verified Pipe X/Z axis. Its initial
height can retain the chapter framing height, but fitting must recompute the
distance against all retained points after locking the target, including the
toolbar's reserved screen area. Setting target X/Z after the old fit without
recomputing distance can crop the summit or entrance.

This applies to chapter browsing and return paths from follow/free camera;
the separate summit, full-map and other-chapter views retain their own framing.
Horizontal orbit panning must not silently move the Kiln pivot away from the
axis. Free-camera movement remains independent.
