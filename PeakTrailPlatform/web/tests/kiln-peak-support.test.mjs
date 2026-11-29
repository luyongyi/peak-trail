import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "../../vendor/three/0.180.0/build/three.module.js";
import { kilnPeakSupportData as source } from "../src/kiln-peak-support-data.js";
import { kilnPeakSupports, partitionKilnPeakSupport } from "../src/kiln-peak-support.js";

test("Kiln support identity is bound to native build, GLB digest, mesh and complete affine matrix", () => {
  const layer = { segment: 4, geometrySha256: source.geometrySha256[0] };
  const document = { nodes: [{ mesh: 0 }], meshes: [{ name: "Pillar" }] };
  const support = kilnPeakSupports(layer, source.buildId, document), matrix = new THREE.Matrix4().fromArray(source.templates[0].matrix);
  assert.equal(support.matches(0, matrix), true);
  matrix.elements[12] += 0.001;
  assert.equal(support.matches(0, matrix), false);
  assert.equal(support.matches(1, source.templates[0].matrix), false);
  assert.equal(kilnPeakSupports(layer, "future", document), null);
  assert.equal(kilnPeakSupports({ ...layer, segment: 3 }, source.buildId, document), null);
  assert.equal(kilnPeakSupports({ ...layer, geometrySha256: "0".repeat(64) }, source.buildId, document), null);
});

test("horizontal clipping preserves surface area, winding and UV interpolation without copying unused static vertices", () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, 0,1,0, 99999,99999,99999],3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0,0, 1,0, 0.5,1, 999,999],2));
  geometry.setIndex([0,1,2]);
  const matrix = new THREE.Matrix4().makeScale(-2,3,1).setPosition(0,10,0);
  const parts = partitionKilnPeakSupport(THREE, geometry, matrix,10);
  assert.equal(parts.length,2);
  const area = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let total = 0;
  for (const part of parts) {
    const p = part.geometry.getAttribute("position"), uv = part.geometry.getAttribute("uv"), index = part.geometry.index;
    assert.equal(p.count,5,"only 3 referenced originals and 2 edge intersections");
    assert.notEqual(p,geometry.getAttribute("position"));
    for (let i=0;i<index.count;i+=3) {
      a.fromBufferAttribute(p,index.getX(i));b.fromBufferAttribute(p,index.getX(i+1));c.fromBufferAttribute(p,index.getX(i+2));
      area.crossVectors(b.sub(a),c.sub(a)); assert.ok(area.z>0);total+=area.length()/2;
    }
    for (let i=0;i<index.count;i++) {
      const at=index.getX(i), y=p.getY(at);
      assert.ok(part.kilnPeakCollar ? y>=0 : y<=0);
      assert.ok(Math.abs(uv.getY(at)-(y+1)/2)<1e-7);
    }
  }
  assert.ok(Math.abs(total-2)<1e-7);
  assert.deepEqual([...geometry.index.array],[0,1,2]);
  assert.equal(geometry.getAttribute("position").count,4);
});

test("whole support pieces are reused and coplanar triangles belong only to the collar", () => {
  const geometry = new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute([0,0,0, 1,0,0, 0,0,1],3));
  geometry.setIndex([0,1,2]);
  const same=partitionKilnPeakSupport(THREE,geometry,new THREE.Matrix4(),0);
  assert.equal(same.length,1);assert.equal(same[0].kilnPeakCollar,true);assert.equal(same[0].geometry,geometry);
  const lower=partitionKilnPeakSupport(THREE,geometry,new THREE.Matrix4(),1);
  assert.equal(lower.length,1);assert.equal(lower[0].kilnPeakSupport,true);assert.equal(lower[0].geometry,geometry);
});

test("retained 104-map evidence covers each runtime digest and every native support exactly once", async () => {
  const audit=JSON.parse(await readFile(new URL("../../docs/kiln-peak-support-audit.26542162.json",import.meta.url)));
  assert.equal(audit.maps.length,104);assert.equal(audit.templates.length,11);
  assert.deepEqual(new Set(audit.maps.map(m=>m.geometrySha256)),new Set(source.geometrySha256));
  for (const map of audit.maps) {
    assert.equal(new Set(map.sourceInstances.map(x=>x.join(":"))).size,11);
    assert.ok(map.maxMatrixError<=0.0003);
    assert.equal(map.platform.minY,source.platformMinY);
  }
  assert.equal(audit.maps.some(m=>m.slot===116),true);
  assert.equal(audit.rule.cutY,source.platformMinY-15);
});
