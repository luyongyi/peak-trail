import { loadPlatformGraph, graphGuide } from "./platform-graph.js";
import { loadContacts } from "./platform-contacts.js";
import { createCampFollower } from "./platform-live-camp.js";

// A worker owns exactly one stage, discarded as a unit on chapter change.
let pending, graph, follower, previous, epoch;
self.onmessage=async ({data})=>{
  try {
    if (data.spec) {
      if (pending) throw new Error("Stage already selected");
      pending=data.footingSha
        ? loadContacts(data.base,data.spec,data.sha,data.footingSha)
        : loadPlatformGraph(data.base,data.spec,data.sha);
      graph=await pending;
      if (data.footingSha) follower=createCampFollower(graph,{kind:graph.kind,jumps:data.jumps || []});
      self.postMessage({ready:true});
      return;
    }
    if (!graph) return;
    if (epoch!==data.epoch) { previous=null; follower?.clear(); epoch=data.epoch; }
    previous=follower ? follower.follow(data.pos,data.state) : graphGuide(graph,data.pos,{...data.state,previous});
    self.postMessage({epoch,guide:previous,pos:data.pos,movement:data.state.movement,t:data.state.t});
  } catch {
    self.postMessage({unavailable:true});
  }
};
