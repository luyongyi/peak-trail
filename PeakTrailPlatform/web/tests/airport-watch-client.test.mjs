import test from "node:test";
import assert from "node:assert/strict";
import { PacketWatchClient } from "../src/packet-watch-client.js";

const id = "PDPM62M9.7C2EAE886FDF3D73AFD5";
const row = (sequence, playerId = "p1") => ({ sequence, record: { type: "sample", playerId, t: sequence * 100, pos: [1, 2, 3] } });
const payload = fields => ({ capture: { roomCode: "PDPM62M9", featureCode: id.split(".")[1], status: "recording" },
  live: { sceneEpoch: 3, sceneName: "Airport", gameBuildId: "26542162", positionProjectionSupported: true,
    airportParticipants: [{ playerId: "p1", nickname: "Climber" }], manifest: null,
    delivery: "snapshot", lastSequence: 1, records: [row(1)], lastMotionSequence: 1,
    motion: [["p1", null, [[1, 100, -5.5, 1.2, 72.3, 0]]]], ...fields } });

test("airport forwards snapshots, incremental motion and roster independently from map manifests", () => {
  const updates = [], snapshots = [], motions = [];
  const client = new PacketWatchClient({ captureId: id, onAirport: update => updates.push(update),
    onSnapshot: update => snapshots.push(update), onMotion: update => motions.push(update) });
  client.consume(payload());
  assert.equal(updates[0].reset, true);
  assert.deepEqual(updates[0].samples[0].pos, [-5.5, 1.2, 72.3]);
  assert.equal(updates[0].samples[0].t, .1);
  assert.equal(snapshots[0].manifest, null); assert.deepEqual(motions[0].samples, []);
  client.consume(payload({ delivery: "delta", baseSequence: 1, lastSequence: 2, records: [row(2)],
    baseMotionSequence: 1, lastMotionSequence: 2, motion: [["p1", null, [[2, 200, 3, 1, 75, 0]]]] }));
  assert.equal(updates[1].reset, false); assert.equal(updates[1].records.length, 1);
  assert.equal(updates[1].samples[0].t, .2);
  client.consume(payload({ sceneEpoch: 4, sceneName: "MainMenu", airportParticipants: undefined }));
  assert.deepEqual(updates.at(-1), { epoch: 4, reset: true, participants: [], records: [], samples: [] });
  client.stop();
});

test("airport rejects invalid rosters before callbacks and excludes observations of absent actors", () => {
  const updates = [];
  const client = new PacketWatchClient({ captureId: id, onAirport: value => updates.push(value) });
  assert.throws(() => client.consume(payload({ airportParticipants: [{ playerId: "private", nickname: "" }] })), /airport participants/);
  assert.equal(updates.length, 0);
  client.consume(payload({ records: [row(1, "p2")], motion: [["p2", null, [[1, 100, 0, 0, 0, 0]]]] }));
  assert.deepEqual(updates[0].records, []); assert.deepEqual(updates[0].samples, []);
  client.stop();
});

test("airport distinguishes same-scene roster snapshots from committed sequence rollbacks", () => {
  const updates = [];
  const client = new PacketWatchClient({ captureId: id, onAirport: value => updates.push(value) });
  const snapshot = (lastSequence, lastMotionSequence, fields = {}) => client.consume(payload({
    lastSequence, lastMotionSequence, records: [], motion: [], ...fields,
  }));
  snapshot(10, 30);
  snapshot(10, 30, { airportParticipants: [] });
  snapshot(11, 31);
  snapshot(11, 20);
  snapshot(8, 20);
  snapshot(1, 1, { sceneEpoch: 4 });
  assert.deepEqual(updates.map(update => update.reset), Array(6).fill(true));
  assert.deepEqual(updates.map(update => update.rewind), [false, false, false, true, true, false]);
  client.stop();
});
