# Follow occlusion: preserve continuous terrain

The 2026-12-01 shore recording exposed rectangular holes down to the water and
vegetation left floating above them. The old nine-ray footprint grew to nine
metres with camera distance. Any hit removed the entire original renderer and
all of its material primitives. Native generated terrain chunks therefore
disappeared along with ordinary foreground rocks.

The fix keeps whole-object hiding for bounded, independent foreground objects:

- Compute each source instance's bounds from its actual drawn index ranges,
  unioning its material primitives. Ignore unused positions in shared Unity
  static-batch buffers. Cache this work per primitive during loading.
- Preserve sources with missing/invalid bounds or either native horizontal
  extent over 12 metres. Height alone does not protect narrow foreground tree
  trunks. This is a conservative limit on whole-renderer removal, not a
  claim that every renderer represents one physical object.
- Preserve every primitive of a source within 1.5 metres of the followed
  position. Restore a hidden source immediately when it enters this contact
  region, even between the usual 15 Hz occlusion updates.
- Limit the nine-ray footprint to 1.25 metres around the avatar. Camera
  distance, position and heading are unchanged.
- Alpha-cutout, alpha-hashed, translucent and verified foliage surfaces cannot
  independently trigger removal: a triangle hit cannot distinguish a visible
  leaf from a transparent texture pixel. Their material slots still disappear
  together with a confirmed solid owner.

The original Kiln facade and half-section policies remain separate. Large
terrain stays visible; this policy deliberately does not promise to expose
every path through a merged terrain renderer by deleting it.

## Validation

Using build 26542162 / Level_118, the same 983 recorded positions and fixed
follow camera were run against the original and modified geometry pipelines.
The original code hid sources wider than 20 metres in 983/983 samples and
contact sources in 875/983 samples. The fix did neither, and no solid geometry
remaining after hiding blocked the centre ray in these samples.
Representative original removals included 31.75 × 14.03 × 54.11 metre and
30.46 × 8.74 × 32.67 metre native generated rock chunks. Thirty-six samples
still hid eligible narrow foreground objects, at most two per sample.

A separate cached Level_109 shore check used 464 synthetic standing positions
on real triangles. The old policy produced 1,415 oversized and 873 contact
module removals (categories can overlap); the preliminary conservative policy
produced neither. This secondary check is synthetic coverage, not the user's
exact camera view; the final horizontal-only limit was checked on all 983
recorded Level_118 positions and visually at the narrow-tree obstruction.

Regression tests cover a broad sand base, a shared floor/lip source, unrelated
side rocks, a small solid with a translucent slot, shared protection, immediate
contact restoration, coordinate transforms and missing metadata. Loader tests
include unused faraway vertices, multiple material primitives and reflected
instances. Terrain-query tests retain side-culling/near-plane checks and verify
that transparent foliage cards do not trigger whole-renderer hiding.
