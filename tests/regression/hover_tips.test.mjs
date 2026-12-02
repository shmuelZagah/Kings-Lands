import test from 'node:test';
import assert from 'node:assert/strict';
import { installHoverTips } from '../../src/tools/units_buildings/hoverTips.js';

test('hover tips: appear after the delay on a data-tip element, vanish on leave / click, install once', async () => {
  const body = { children: [], appendChild(el) { this.children.push(el); el.remove = () => { this.children = this.children.filter((c) => c !== el); }; el.offsetWidth = 100; el.offsetHeight = 30; } };
  globalThis.document = { body, createElement: () => ({ style: {}, setAttribute() {} }) };
  globalThis.window = { innerWidth: 800, innerHeight: 600 };
  const handlers = {};
  const target = { getAttribute: () => 'Walking speed of the unit.', getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 30 }), contains: () => false };
  const root = { addEventListener: (t, fn) => { (handlers[t] ||= []).push(fn); }, contains: () => true };
  installHoverTips(root, 20);
  installHoverTips(root, 20);
  assert.equal(handlers.mouseover.length, 1, 'installed once');
  const ev = { target: { closest: () => target } };
  handlers.mouseover[0](ev);
  assert.equal(body.children.length, 0, 'not yet');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].textContent, 'Walking speed of the unit.');
  handlers.mousedown[0]();
  assert.equal(body.children.length, 0, 'click hides it');
  handlers.mouseover[0](ev);
  handlers.mouseout[0]({ target: { closest: () => target }, relatedTarget: null });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(body.children.length, 0, 'leaving before the delay cancels it');
  delete globalThis.document; delete globalThis.window;
});
