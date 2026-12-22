import { openFolder } from "./projects.ts";
import type { Store } from "./store.ts";
import { Terminals, type TerminalOptions } from "./terminal.ts";

/** Independent of chat lifetimes. Commands are always explicit user actions. */
export function workbench(store: Store, broadcast: TerminalOptions["broadcast"]) {
  const terminal = new Terminals({
    broadcast,
    mode: () => store.setting("shellMode", "standard"),
    // A project has no chat id. Don't persist shell input or output in History.
    log: (_kind, title, _detail, key) => {
      store.log("terminal", title.startsWith("Ran ") ? "Started project command" : "Finished project command", key.slice("project:".length));
    },
  });
  const key = (folder: string) => {
    if (!store.projects().some(project => project.path === folder)) throw new Error("Open this folder as a project first.");
    return "project:" + folder;
  };
  return {
    async run(folder: string, command: string) {
      if ((await openFolder(folder)).path !== folder) throw new Error("This project moved. Open it again.");
      return terminal.run(key(folder), folder, command);
    },
    latest: (folder: string) => terminal.latest(key(folder)),
    stop: (folder: string) => terminal.stop(key(folder)),
  };
}
