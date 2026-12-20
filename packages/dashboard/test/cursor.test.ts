import assert from "node:assert/strict";
import { test } from "node:test";
import { grow, holds, lean, overlap, radius, step, tuck, wraps } from "../web/src/cursor.ts";

const box = { x: 10, y: 20, w: 100, h: 40 };

test("a corner radius is read the way the browser draws it", () => {
  assert.equal(radius("11px", box), 11);
  assert.equal(radius("999px", box), 20, "a pill is half its height");
  assert.equal(radius("50%", { x: 0, y: 0, w: 38, h: 38 }), 19);
  assert.equal(radius("", box), 0);
});

test("buttons are wrapped and full-width rows are not", () => {
  assert.equal(wraps(box), true);
  assert.equal(wraps({ x: 0, y: 0, w: 900, h: 54 }), false);
  assert.equal(wraps({ x: 0, y: 0, w: 200, h: 160 }), false);
});

test("a half-scrolled target keeps only the part you can see", () => {
  assert.deepEqual(overlap(box, { x: 0, y: 40, w: 60, h: 100 }), { x: 10, y: 40, w: 50, h: 20 });
  assert.equal(overlap(box, { x: 0, y: 100, w: 60, h: 100 }).h, 0);
});

test("the first row of a rounded list takes the list's top corners, and only those", () => {
  const list = { x: 0, y: 0, w: 900, h: 300 };
  const round = [18, 18, 18, 18] as [number, number, number, number];
  assert.deepEqual(tuck({ x: 1, y: 1, w: 898, h: 54 }, [0, 0, 0, 0], list, round), [17, 17, 0, 0]);
  assert.deepEqual(tuck({ x: 1, y: 100, w: 898, h: 54 }, [0, 0, 0, 0], list, round), [0, 0, 0, 0]);
});

test("a box knows what's inside it, and grows evenly", () => {
  assert.equal(holds(box, 10, 60), true);
  assert.equal(holds(box, 9, 30), false);
  assert.equal(holds(grow(box, 2), 9, 30), true);
});

test("the glow leans towards the mouse by two pixels at most", () => {
  assert.deepEqual(lean(box, 60, 40), [0, 0]);
  assert.deepEqual(lean(box, 110, 20), [2, -2]);
  assert.deepEqual(lean(box, 900, 40), [2, 0]);
});

test("easing covers the same ground at any frame rate", () => {
  const twice = 1 - (1 - step(8, 40)) ** 2;
  assert.ok(Math.abs(twice - step(16, 40)) < 1e-9);
});
