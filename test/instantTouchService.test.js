'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const InstantTouchService = require('../js/instantTouchService.js');

test('InstantTouchService exports all expected methods', () => {
  assert.strictEqual(typeof InstantTouchService.init, 'function');
  assert.strictEqual(typeof InstantTouchService.destroy, 'function');
  assert.strictEqual(typeof InstantTouchService.findInteractiveTarget, 'function');
  assert.strictEqual(typeof InstantTouchService.triggerInstantHaptic, 'function');
  assert.strictEqual(typeof InstantTouchService.clearPressedState, 'function');
  assert.strictEqual(typeof InstantTouchService.shouldCancelPress, 'function');
});

test('InstantTouchService.shouldCancelPress drops the press on the first horizontal pixels', () => {
  assert.strictEqual(InstantTouchService.shouldCancelPress(0, 0), false);
  assert.strictEqual(InstantTouchService.shouldCancelPress(4, 1), false, 'finger jitter keeps the press');
  assert.strictEqual(InstantTouchService.shouldCancelPress(8, 1), true, 'a horizontal swipe (month pager) cancels early');
  assert.strictEqual(InstantTouchService.shouldCancelPress(-9, 2), true, 'both swipe directions cancel early');
  assert.strictEqual(InstantTouchService.shouldCancelPress(0, 12), false, 'vertical scrolling keeps its 20px tolerance');
  assert.strictEqual(InstantTouchService.shouldCancelPress(0, 25), true, 'a real scroll still cancels the press');
});

test('InstantTouchService.findInteractiveTarget identifies buttons, icons, tabs, FAB and cards', () => {
  function createMockElement(tagName, className, isExcluded) {
    return {
      tagName: tagName.toUpperCase(),
      className: className || '',
      closest: (sel) => {
        if (isExcluded) return {};
        const selectors = sel.split(',').map(s => s.trim());
        if (selectors.includes(tagName.toLowerCase())) return { tagName, className };
        if (className && selectors.includes('.' + className)) return { tagName, className };
        return null;
      }
    };
  }

  const btn = createMockElement('button', 'btn-primary');
  assert.ok(InstantTouchService.findInteractiveTarget(btn));

  const iconBtn = createMockElement('i', 'icon-btn');
  assert.ok(InstantTouchService.findInteractiveTarget(iconBtn));

  const navItem = createMockElement('div', 'nav-item');
  assert.ok(InstantTouchService.findInteractiveTarget(navItem));

  const fab = createMockElement('button', 'fab');
  assert.ok(InstantTouchService.findInteractiveTarget(fab));

  const calcKey = createMockElement('button', 'calc-key-btn');
  assert.ok(InstantTouchService.findInteractiveTarget(calcKey));

  const txItem = createMockElement('div', 'transaction-item');
  assert.ok(InstantTouchService.findInteractiveTarget(txItem));

  // Non-interactive plain div
  const plainDiv = createMockElement('div', '');
  assert.strictEqual(InstantTouchService.findInteractiveTarget(plainDiv), null);

  // Excluded inputs
  const inputEl = createMockElement('input', '', true);
  assert.strictEqual(InstantTouchService.findInteractiveTarget(inputEl), null);
});

test('InstantTouchService.clearPressedState removes is-pressed class', () => {
  const classes = new Set(['is-pressed']);
  const mockEl = {
    classList: {
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    }
  };

  // No second argument: release is always immediate (the CSS rebound handles the feel)
  InstantTouchService.clearPressedState(mockEl);
  assert.strictEqual(classes.has('is-pressed'), false);
});

test('InstantTouchService.triggerInstantHaptic invokes haptics safely', () => {
  let hapticCalled = false;
  const originalWindow = global.window;
  global.window = {
    triggerHaptic: (type) => {
      hapticCalled = true;
      assert.strictEqual(type, 'selection');
    }
  };

  try {
    InstantTouchService.triggerInstantHaptic();
    assert.strictEqual(hapticCalled, true);
  } finally {
    global.window = originalWindow;
  }
});

test('InstantTouchService: tab bar items get the visual press but no vibration; other buttons still vibrate', async () => {
  const originalWindow = global.window;
  let hapticCount = 0;
  global.window = { triggerHaptic: () => { hapticCount++; } };
  function pressable(className) {
    const classes = new Set();
    const el = {
      className,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      matches: (sel) => sel.split(',').map(s => s.trim()).includes('.' + className),
      closest: (sel) => {
        const parts = sel.split(',').map(s => s.trim());
        if (parts.includes('.' + className)) return el;
        return null;
      }
    };
    return el;
  }
  try {
    const tab = pressable('nav-item');
    InstantTouchService.handlePointerDown({ pointerType: 'touch', target: tab, clientX: 10, clientY: 10 });
    assert.strictEqual(tab.classList.contains('is-pressed'), true);
    assert.strictEqual(hapticCount, 0);

    // Haptics are throttled to one per 40ms; wait past that window.
    await new Promise(r => setTimeout(r, 60));
    const fab = pressable('fab');
    InstantTouchService.handlePointerDown({ pointerType: 'touch', target: fab, clientX: 10, clientY: 10 });
    assert.strictEqual(hapticCount, 1);
  } finally {
    global.window = originalWindow;
  }
});
