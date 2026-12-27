import { loadPlatformGraph, graphGuide } from "./platform-graph.js";

// A worker owns exactly one stage, discarded as a unit on chapter change.
let pending, graph, previous, epoch;
self.onmessage=async ({data})=>{
  try {
    if (data.spec) {
      if (pending) throw new Error("Stage already selected");
      pending=loadPlatformGraph(data.base,data.spec,data.sha);
      graph=await pending;
      self.postMessage({ready:true});
      return;
    }
    if (!graph) return;
    if (epoch!==data.epoch) { previous=null; epoch=data.epoch; }
    previous=graphGuide(graph,data.pos,{...data.state,previous});
    self.postMessage({epoch,guide:previous,pos:data.pos,movement:data.state.movement});
  } catch {
    self.postMessage({unavailable:true});
  }
};
