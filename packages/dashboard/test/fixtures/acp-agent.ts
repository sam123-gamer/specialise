/** A small agent that speaks the Agent Client Protocol, for tests. */
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

let cancelled = Promise.withResolvers<void>();
acp.agent({ name: "fixture" })
  .onRequest(acp.methods.agent.initialize, () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} }))
  .onRequest(acp.methods.agent.session.new, () => ({ sessionId: "s1" }))
  .onNotification(acp.methods.agent.session.cancel, () => cancelled.resolve())
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    cancelled = Promise.withResolvers<void>();
    const [part] = params.prompt;
    const say = (text: string) => client.notify(acp.methods.client.session.update, { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
    if (part?.type === "text" && part.text === "wait") {
      await say("Waiting");
      await cancelled.promise;
      return { stopReason: "cancelled" };
    }
    const toolCall = { toolCallId: "t1", title: "Run tests", kind: "execute" as const, status: "pending" as const, rawInput: { command: "npm test" } };
    await client.notify(acp.methods.client.session.update, { sessionId: "s1", update: { sessionUpdate: "tool_call", ...toolCall } });
    const { outcome } = await client.request<acp.RequestPermissionResponse>(acp.methods.client.session.requestPermission, {
      sessionId: "s1", toolCall,
      options: [{ optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }],
    });
    const choice = outcome.outcome === "selected" ? outcome.optionId : "cancelled";
    await client.notify(acp.methods.client.session.update, {
      sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: choice === "yes" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: choice } }] },
    });
    await say(`Answer was ${choice}`);
    return { stopReason: "end_turn" };
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
