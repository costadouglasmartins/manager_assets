// Run the browser regression fixture with a minimal DOM, without microphone access.
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');

const bySelector = new Map();
class Element extends EventTarget {
  constructor() { super(); this.children = new Map(); this.dataset = {}; this.classList = { toggle() {} }; }
  setAttribute() {}
  removeAttribute() {}
  before() {}
  append() {}
  prepend(child) { bySelector.set('[data-record]', child); }
  pause() {}
  focus() {}
  click() { this.dispatchEvent(new Event('click')); }
  getClientRects() { return [1]; }
  querySelector(selector) {
    if (!bySelector.has(selector)) bySelector.set(selector, new Element());
    return bySelector.get(selector);
  }
}
const nodes = new Map();
const document = new EventTarget();
document.getElementById = (id) => {
  if (!nodes.has(id)) nodes.set(id, new Element());
  return nodes.get(id);
};
document.createElement = () => new Element();
const window = new EventTarget();
window.isSecureContext = true;
const sandbox = { window, document, navigator: {}, Event, EventTarget, DOMException, Blob, URL,
  setInterval, clearInterval, setTimeout, clearTimeout, queueMicrotask, console,
  MutationObserver: class { observe() {} } };
const html = readFileSync(__dirname + '/chat_audio_recording.html', 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
runInNewContext(scripts[0], sandbox);
sandbox.MediaRecorder = window.MediaRecorder;
runInNewContext(readFileSync(__dirname + '/../chat_audio/helpers/chat-audio.js', 'utf8'), sandbox);
sandbox.ManagerChatAudio = window.ManagerChatAudio;
runInNewContext(scripts[1], sandbox);
(async () => {
  await document.getElementById('run').onclick();
  const results = document.getElementById('results').textContent;
  console.log(results);
  assert.ok(results.endsWith('TODOS OS TESTES PASSARAM'));
})();
