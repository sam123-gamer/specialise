import {test} from "node:test";
import assert from "node:assert/strict";
import {processes,listeners,DockerAction,ServiceAction,switchContainer,deviceServices} from "../server/device.ts";
import {Store} from "../server/store.ts";

test("Mac process output omits paths and sorts CPU, TCP data groups listeners by process", () => {
  const data = processes(" 9 1.5 200 /Users/fixture/My Program\n 21 9.0 12 /bin/foo");
  assert.deepEqual(data, [{pid:21,cpu:9,memory:12288,name:"foo"},{pid:9,cpu:1.5,memory:204800,name:"My Program"}]);
  assert.deepEqual(listeners("p42\ncnode\nn*:80\nn[::1]:82\n"),[
    {pid:42,name:"node",address:"*:80"},{pid:42,name:"node",address:"[::1]:82"}
  ]);
});
test("Docker actions require confirmation and recheck full ID and current state", async () => {
  const id = "a".repeat(64);
  const seen:string[][]=[];
  let state="running";
  const run=async (args:string[])=>{
    seen.push(args);
    return JSON.stringify({ID:id,Names:"test",Image:"fixture",State:state,Ports:""});
  };
  assert.equal(DockerAction.safeParse({id,action:"stop"}).success,false);
  const stop = DockerAction.parse({id,action:"stop",confirmed:true});
  await assert.rejects(switchContainer({...stop,id:"b".repeat(64)},run));
  await assert.rejects(switchContainer({...stop,action:"start"},run));
  await switchContainer(stop,run);
  state="exited";
  await switchContainer({...stop, action:"start"},run);
  assert.deepEqual(seen.filter(a=>a[0]!=="ps"),[["stop",id],["start",id]]);
});
test("service commands reject arbitrary scripts, unregistered projects and external process IDs",async t=>{
  const store=new Store(":memory:");
  t.after(()=>store.close());
  const jobs=deviceServices(store);
  assert.equal(ServiceAction.safeParse({action:"start",folder:"/",script:"dev; echo",confirmed:true}).success,false);
  assert.equal(ServiceAction.safeParse({action:"stop",id:42,confirmed:true}).success,false);
  await assert.rejects(jobs.change({action:"stop",id:crypto.randomUUID(),confirmed:true}),/no longer running/);
  await assert.rejects(jobs.change({action:"start",folder:"/",script:"dev",confirmed:true}),/Open the project/);
});
