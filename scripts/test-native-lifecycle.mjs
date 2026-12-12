import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Run the actual document-start bridge without WebKit, an app bundle or a helper.
const source = readFileSync(new URL('../shell/mac/Sources/App/AppDelegate.swift', import.meta.url), 'utf8');
const bridge = source.match(/let contractJS = """\n([\s\S]*?)\n"""/)[1];

test('only active coordinator turns request sleep protection, without sending call content', () => {
  const messages = [];
  const window = { webkit: { messageHandlers: { cueShell: { postMessage(m) { messages.push({ ...m }); } } } } };
  runInNewContext(bridge, { window });
  for (const kind of ['coordinator', 'chat', 'puck', undefined]) {
    for (const state of ['idle', 'preparing', 'connecting', 'listening', 'hearing', 'working', 'speaking', 'error', undefined]) {
      window.cueShell.setVoiceState(kind, state);
      const active = kind === 'coordinator' && ['hearing', 'working', 'speaking'].includes(state);
      assert.deepEqual(messages.shift(), { op: 'voiceTurn', active }, `${kind} ${state}`);
    }
  }
  assert.equal(messages.length, 0);
});

test('system wake dispatches cue-wake on the window', () => {
  assert.match(source, /NSWorkspace\.didWakeNotification/);
  const script = source.match(/evaluateJavaScript\("([^"]*cue-wake[^"]*)"\)/)?.[1];
  assert.ok(script);
  const window = new EventTarget();
  let wakes = 0;
  window.addEventListener('cue-wake', () => wakes++);
  runInNewContext(script, { window, Event });
  assert.equal(wakes, 1);
});

// Structural guard only: AppKit, power assertions and launchd need the Mac checks.
test('quit records interruption and releases idle holds before either exit path; hiding does neither', () => {
  const quit = source.split('func applicationShouldTerminate(')[1].split('func stopHelperAndQuit(')[0];
  assert.match(quit, /quitPending = true[^]*if !turns\.isEmpty[^]*shellLog\("quit: interrupted[^]*endActivity\(token\)[^]*turns\.removeAll\(\)[^]*--no-helper[^]*if !starting \{ stopHelperAndQuit\(\) \}/);
  const hide = source.split('func windowShouldClose(')[1].split('func windowWillClose(')[0];
  assert.match(hide, /main\.orderOut\(nil\); return false/);
  assert.doesNotMatch(hide, /setTurn|endActivity|stopHelperAndQuit/);
  assert.match(source, /guard !quitPending, turns\[id\] == nil[^]*beginActivity\(options: \.idleSystemSleepDisabled,/);
  for (const callback of ['func windowWillClose(', 'didCommit n:', 'func webViewWebContentProcessDidTerminate(']) {
    assert.match(source.split(callback)[1].split('\n  }')[0], /setTurn\(\w+, active: false\)/);
  }
});
