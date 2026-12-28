const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const entry = path.join(__dirname, '..', 'index.js');
function invoke(args) {
  return spawnSync(process.execPath, [entry, ...args], {
    encoding: 'utf8',
    timeout: 5000,
  });
}

test('help prints the supported modes without logging in', () => {
  const result = invoke(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node index\.js <attendance\|post\|lottery>/);
  assert.equal(result.stderr, '');
});

test('missing, unsupported, or extra mode arguments fail before any login', () => {
  for (const args of [[], ['comment'], ['invalid'], ['post', '--unexpected']]) {
    const result = invoke(args);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: node index\.js <attendance\|post\|lottery>/);
    assert.equal(result.stdout, '');
  }
});
