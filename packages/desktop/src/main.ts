import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app, BrowserWindow, clipboard, dialog, Menu, nativeTheme, Notification, screen, session, shell, utilityProcess,
  type MenuItemConstructorOptions, type UtilityProcess, type WebContents,
} from "electron";
import { shellEnvironment } from "./environment.ts";
import {
  isOwn, isOwnRequest, MIN_HEIGHT, MIN_WIDTH, outsideLink, placeWindow, readState, serviceOrigin, type Place, type WindowState,
} from "./guard.ts";
import { codeLimit, linkLimit, listenToService } from "./limits.ts";
import { readFromService, type FromService, type ToService } from "./messages.ts";

const NAME = "SPECIALISE";
/** The page's ground in each theme, so the window never flashes another colour while it loads. */
const GROUND = { dark: "#000000", light: "#ffffff" };
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const mayNotify = codeLimit();
const mayOpen = linkLimit();

app.setName(NAME);
app.enableSandbox();
// A debugging port would let any program on the Mac read the page and its key, so the built app refuses one.
const debugging = ["remote-debugging-port", "remote-debugging-pipe", "inspect", "inspect-brk"].some((name) => app.commandLine.hasSwitch(name));

// One copy only: a second launch hands over to the first and leaves.
if (app.isPackaged && debugging) {
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("second-instance", () => show());
  void app.whenReady().then(start).catch((error: unknown) => fail("SPECIALISE couldn't start.", error));
}

let service: UtilityProcess | null = null;
let port = 0;
let window: BrowserWindow | null = null;
let quitting = false;
let stopped = false;
let dataFolder = "";

const here = app.getAppPath();
const stateFile = () => join(app.getPath("userData"), "window.json");
const portFile = () => join(app.getPath("userData"), "service.json");

async function start(): Promise<void> {
  harden();
  Menu.setApplicationMenu(menu());
  app.setAboutPanelOptions({ applicationName: NAME, applicationVersion: app.getVersion(), copyright: "Runs on this Mac. Your keys stay in the keychain." });

  // The window opens straight away on the page's own ground colour while the service starts.
  window = await createWindow();
  const env = await shellEnvironment(process.env);
  // The same folder as the terminal launcher, so both see the same chats and settings.
  const data = join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specialise");
  dataFolder = data;
  await mkdir(data, { recursive: true, mode: 0o700 });
  // A new secret on every launch. It only ever travels in the address after #, which is never sent or logged.
  const secret = randomBytes(32).toString("base64url");
  port = await startService({ type: "start", secret, port: await lastPort(), data, web: join(here, "web") }, env);
  void saveJson(portFile(), { port });

  await window.loadURL(`${serviceOrigin(port)}/#key=${secret}`);
}

/** Starts the service in Electron's own Node, so the app needs nothing else installed. */
function startService(message: ToService, env: Record<string, string>): Promise<number> {
  const child = utilityProcess.fork(join(here, "service", "service.mjs"), [], { env, serviceName: `${NAME} service`, stdio: "inherit" });
  service = child;
  child.on("exit", (code) => {
    service = null;
    if (!quitting) fail("SPECIALISE's service stopped unexpectedly.", new Error(`It ended with code ${code}.`));
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The service took too long to start.")), START_TIMEOUT_MS);
    // Kept for the service's whole life: sign-in codes arrive long after "ready".
    listenToService(child, {
      code: notifyCode,
      ready: (ready) => {
        clearTimeout(timer);
        resolve(ready);
      },
      failed: (message) => {
        clearTimeout(timer);
        reject(new Error(message));
      },
    });
    child.once("spawn", () => child.postMessage(message));
  });
}

/** Shows a sign-in code as a notification, and takes it away when the code stops working. */
function notifyCode(code: string, minutes: number): void {
  if (!Notification.isSupported() || !mayNotify()) return;
  const note = new Notification({ title: "SPECIALISE", body: `Your SPECIALISE code is ${code}`, silent: false, timeoutType: "never" });
  note.show();
  const timer = setTimeout(() => note.close(), minutes * 60_000);
  timer.unref();
}

/** Asks the service to stop its agents and connectors, and waits for it to finish. */
function stopService(): Promise<void> {
  const child = service;
  if (child === null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, STOP_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.on("message", (raw: unknown) => {
      const reply: FromService | null = readFromService(raw);
      if (reply?.type === "stopped") clearTimeout(timer);
    });
    const stop: ToService = { type: "stop" };
    child.postMessage(stop);
  });
}

app.on("before-quit", (event) => {
  if (stopped) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  void stopService().finally(() => {
    stopped = true;
    app.quit();
  });
});

// Closing the window keeps SPECIALISE running, so agents can carry on; the Dock icon brings it back.
app.on("window-all-closed", () => {});
app.on("activate", () => show());

function show(): void {
  if (window === null || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function createWindow(): Promise<BrowserWindow> {
  const saved = readState(await readJson(stateFile()));
  const display = screen.getPrimaryDisplay();
  const place = placeWindow(saved, screen.getAllDisplays().map(({ workArea }) => workArea), display.workArea);
  const win = new BrowserWindow({
    x: place.x, y: place.y, width: place.width, height: place.height, minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT,
    title: NAME, show: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: ground(),
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, navigateOnDragDrop: false, safeDialogs: true,
      devTools: !app.isPackaged, spellcheck: true,
    },
  });
  if (place.maximized) win.maximize();
  win.show();

  const remember = debounce(() => {
    if (win.isDestroyed() || win.isFullScreen()) return;
    const bounds = win.getNormalBounds();
    const state: WindowState = { ...bounds, maximized: win.isMaximized() };
    void saveJson(stateFile(), state);
  }, 400);
  for (const event of ["resize", "move", "maximize", "unmaximize"] as const) win.on(event as "resize", remember);

  const fullscreen = (on: boolean) => () => win.webContents.send("fullscreen", on);
  win.on("enter-full-screen", fullscreen(true));
  win.on("leave-full-screen", fullscreen(false));
  win.webContents.on("did-finish-load", () => win.webContents.send("fullscreen", win.isFullScreen()));

  win.on("close", (event) => {
    remember.now();
    if (quitting) return;
    event.preventDefault();
    if (!win.isFullScreen()) return win.hide();
    win.once("leave-full-screen", () => win.hide());
    win.setFullScreen(false);
  });
  nativeTheme.on("updated", () => {
    if (!win.isDestroyed()) win.setBackgroundColor(ground());
  });
  return win;
}

const ground = (): string => (nativeTheme.shouldUseDarkColors ? GROUND.dark : GROUND.light);

/** Everything the window may do is decided here, once, for every page Electron makes. */
function harden(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  ses.on("will-download", (event) => event.preventDefault());
  // Nothing outside the local service loads: no fonts, pictures or scripts from the internet.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const devtools = !app.isPackaged && details.url.startsWith("devtools://");
    callback({ cancel: !(port > 0 && isOwnRequest(details.url, port)) && !devtools });
  });

  app.on("web-contents-created", (_event, contents) => guard(contents));
}

function guard(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isOwn(url, port)) return;
    event.preventDefault();
    openOutside(url);
  });
  contents.on("will-frame-navigate", (event) => {
    if (!isOwn(event.url, port)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isOwn(url, port)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("context-menu", (_event, params) => {
    const items: MenuItemConstructorOptions[] = [];
    for (const word of params.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    if (params.misspelledWord) {
      items.push({ label: "Learn spelling", click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: "separator" });
    }
    const link = params.linkURL && !isOwn(params.linkURL, port) ? outsideLink(params.linkURL) : null;
    if (link !== null) {
      items.push({ label: "Open link in browser", click: () => openOutside(link) }, { label: "Copy link", click: () => clipboard.writeText(link) }, { type: "separator" });
    }
    const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags;
    if (params.isEditable) items.push({ role: "cut", enabled: canCut }, { role: "copy", enabled: canCopy }, { role: "paste", enabled: canPaste });
    else if (params.selectionText.trim() !== "") items.push({ role: "copy", enabled: canCopy });
    if (params.isEditable) items.push({ type: "separator" }, { role: "selectAll", enabled: canSelectAll });
    while (items.at(-1)?.type === "separator") items.pop();
    if (items.length > 0) Menu.buildFromTemplate(items).popup();
  });
}

/** Only http and https links leave the app, and only for the default browser. */
function openOutside(url: string): void {
  const link = outsideLink(url);
  if (link !== null && !isOwn(link, port) && mayOpen()) void shell.openExternal(link);
}

function go(place: Place): void {
  show();
  window?.webContents.send("go", place);
}

function menu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: NAME,
      submenu: [
        { role: "about", label: `About ${NAME}` },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => go("/connections") },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide", label: `Hide ${NAME}` },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit", label: `Quit ${NAME}` },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "Device", click: () => go("/device") },
        { label: "Workbench", click: () => go("/workbench") },
        { label: "Shared memory", click: () => go("/memory") },
        { label: "Tools", click: () => go("/tools") },
        { label: "Domains", click: () => go("/domains") },
        { label: "Deploys", click: () => go("/deploys") },
        { label: "Rules", click: () => go("/rules") },
        { label: "History", click: () => go("/history") },
        { label: "Needs you", click: () => go("/needs-you") },
        { label: "Dashboard", accelerator: "CmdOrCtrl+Shift+D", click: () => go("/") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Show data folder", click: () => void (dataFolder && shell.openPath(dataFolder)) },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function fail(title: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(title, detail);
  if (quitting) return;
  const choice = dialog.showMessageBoxSync({ type: "error", message: title, detail, buttons: ["Relaunch", "Quit"], defaultId: 0, cancelId: 1 });
  if (choice === 0) app.relaunch();
  quitting = true;
  void stopService().finally(() => app.exit(choice === 0 ? 0 : 1));
}

async function lastPort(): Promise<number> {
  // The same port each time keeps the page's own preferences, which are kept per address.
  const saved = await readJson(portFile());
  const value = typeof saved === "object" && saved !== null ? (saved as { port?: unknown }).port : undefined;
  return typeof value === "number" && Number.isInteger(value) && value > 1024 && value <= 65_535 ? value : 0;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function saveJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, path);
}

function debounce(run: () => void, ms: number): (() => void) & { now: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  };
  return Object.assign(later, {
    now: () => {
      clearTimeout(timer);
      run();
    },
  });
}
