import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEnv } from "../src/environment.ts";
import { isOwn, isOwnRequest, isPlace, outsideLink, placeWindow, readState } from "../src/guard.ts";
import { readFromService, readToService } from "../src/messages.ts";

test("only the service's own address counts as the app", () => {
  assert.equal(isOwn("http://127.0.0.1:4321/chats/1", 4321), true);
  assert.equal(isOwn("http://127.0.0.1:4322/", 4321), false);
  assert.equal(isOwn("http://localhost:4321/", 4321), false);
  assert.equal(isOwn("https://127.0.0.1:4321/", 4321), false);
  assert.equal(isOwn("http://user:pass@127.0.0.1:4321/", 4321), false);
  assert.equal(isOwn("file:///etc/hosts", 4321), false);
  assert.equal(isOwn("not an address", 4321), false);
});

test("the page may only reach the service, including its live updates", () => {
  assert.equal(isOwnRequest("http://127.0.0.1:4321/assets/app.js", 4321), true);
  assert.equal(isOwnRequest("ws://127.0.0.1:4321/live", 4321), true);
  assert.equal(isOwnRequest("https://fonts.example.com/a.woff2", 4321), false);
  assert.equal(isOwnRequest("ws://127.0.0.1:9999/", 4321), false);
  assert.equal(isOwnRequest("data:text/html,hi", 4321), false);
});

test("only http and https links go to the default browser", () => {
  assert.equal(outsideLink("https://example.com/docs"), "https://example.com/docs");
  assert.equal(outsideLink("http://example.com"), "http://example.com/");
  assert.equal(outsideLink("file:///Applications/Calculator.app"), null);
  assert.equal(outsideLink("javascript:alert(1)"), null);
  assert.equal(outsideLink("smb://server/share"), null);
  assert.equal(outsideLink("https://user:pass@example.com"), null);
  assert.equal(outsideLink(""), null);
});

test("menus can only send the page to known places", () => {
  assert.equal(isPlace("/connections"), true);
  assert.equal(isPlace("/"), true);
  assert.equal(isPlace("https://example.com"), false);
  assert.equal(isPlace(7), false);
});

const main = { x: 0, y: 25, width: 1512, height: 920 };

test("a saved window comes back where it was", () => {
  const saved = { x: 100, y: 80, width: 1200, height: 800, maximized: true };
  assert.deepEqual(placeWindow(saved, [main], main), saved);
});

test("a window left on an unplugged screen comes back to the main one, at least the smallest size", () => {
  const placed = placeWindow({ x: 4000, y: 100, width: 300, height: 200, maximized: false }, [main], main);
  assert.ok(placed.x >= main.x && placed.x + placed.width <= main.x + main.width);
  assert.ok(placed.width >= 820 && placed.height >= 560);
});

test("damaged window settings are ignored", () => {
  assert.equal(readState(null), null);
  assert.equal(readState({ x: "1", y: 0, width: 10, height: 10, maximized: false }), null);
  assert.equal(readState({ x: 0, y: 0, width: 0, height: 10, maximized: false }), null);
  assert.deepEqual(readState({ x: 1, y: 2, width: 900, height: 600, maximized: false }), { x: 1, y: 2, width: 900, height: 600, maximized: false });
});

test("messages between the processes are checked", () => {
  assert.equal(readToService({ type: "start", secret: "s", port: -1, data: "/d", web: "/w" }), null);
  assert.deepEqual(readToService({ type: "stop", extra: 1 }), { type: "stop" });
  assert.equal(readFromService({ type: "ready", port: 0 }), null);
  assert.deepEqual(readFromService({ type: "ready", port: 5000 }), { type: "ready", port: 5000 });
  assert.equal(readFromService("ready"), null);
});

test("the login shell's settings are read between markers, ignoring what its startup files print", () => {
  const output = "Welcome back!\nMARKPATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/me\0WEIRD=a=b\0MARK";
  assert.deepEqual(parseEnv(output, "MARK"), { PATH: "/opt/homebrew/bin:/usr/bin", HOME: "/Users/me", WEIRD: "a=b" });
  assert.equal(parseEnv("no markers here", "MARK"), null);
  assert.equal(parseEnv("MARKHOME=/Users/me\0MARK", "MARK"), null);
});

test("only a six-digit code from the service becomes a notification", () => {
  assert.deepEqual(readFromService({ type: "code", code: "123456", minutes: 10 }), { type: "code", code: "123456", minutes: 10 });
  for (const code of ["12345", "1234567", "12345a", "", 123456, null, "123456\n"]) assert.equal(readFromService({ type: "code", code, minutes: 10 }), null);
  for (const minutes of [0, -1, 61, 1.5, "10", undefined]) assert.equal(readFromService({ type: "code", code: "123456", minutes }), null);
  // The window never takes a code from anyone: the service only listens for start and stop.
  assert.equal(readToService({ type: "code", code: "123456", minutes: 10 }), null);
});
