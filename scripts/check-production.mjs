// Execute the activation script's embedded JS with offline dependencies only.
import fs from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = await fs.readFile(new URL('./activate-production.sh', import.meta.url), 'utf8');
const extract = name => {
  const start = source.indexOf(`${name}=$(cat <<'JS'\n`);
  assert.ok(start >= 0);
  const body = start + `${name}=$(cat <<'JS'\n`.length;
  return source.slice(body, source.indexOf('\nJS\n)', body));
};

async function idle(status, loginOk = true) {
  const calls = [], output = [];
  const process = { env: { ADMIN_PASSWORD: 'PRIVATE_PASSWORD' }, exitCode: 0 };
  const context = vm.createContext({ process, AbortSignal,
    console: { log: value => output.push(value), error: value => output.push(value) },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: calls.length === 1 ? loginOk : true, json: async () => calls.length === 1 ? { token: 'PRIVATE_TOKEN' } : status };
    },
  });
  await vm.runInContext(extract('idle_code'), context);
  assert.ok(calls.every(call => call.url.startsWith('http://127.0.0.1:3000/api/')));
  assert.ok(!output.join('').includes('PRIVATE'));
  return process.exitCode;
}
assert.equal(await idle({ sessions: 0, waStatus: 'open' }), 0);
for (const status of [{ sessions: 1, waStatus: 'open' }, { sessions: 0, waStatus: 'close' }, {}]) {
  assert.equal(await idle(status), 1);
}
assert.equal(await idle({ sessions: 0, waStatus: 'open' }, false), 1);

async function site({ loginFails = false, hasEntry = true } = {}) {
  const calls = [], output = [];
  const context = vm.createContext({ process: { exitCode: 0 },
    console: { log: line => output.push(line), warn() {}, error() {} },
    document: { querySelectorAll: () => hasEntry ? [{ href: 'https://www.amcannunci.it/inserisci' }] : [] },
  });
  const helpers = new vm.SyntheticModule(['ensureBrowser', 'login', 'closeBrowser'], function () {
    this.setExport('ensureBrowser', async () => {
      calls.push('browser');
      return { evaluate: fn => fn() };
    });
    this.setExport('login', async () => {
      calls.push('login');
      if (loginFails) throw Error('PRIVATE_SERVER_ERROR');
    });
    this.setExport('closeBrowser', async () => { calls.push('close'); });
  }, { context });
  await helpers.link(() => { throw Error('Unexpected dependency'); });
  await helpers.evaluate();
  const code = new vm.SourceTextModule(extract('site_code'), {
    context,
    importModuleDynamically: async specifier => {
      assert.equal(specifier, './dist/browser/helpers.js');
      return helpers;
    },
  });
  await code.link(() => { throw Error('Unexpected dependency'); });
  await code.evaluate();
  assert.deepEqual(calls, ['browser', 'login', 'close']);
  assert.ok(!output.join('').includes('PRIVATE'));
  return context.process.exitCode;
}
assert.equal(await site(), 0);
assert.equal(await site({ loginFails: true }), 1);
assert.equal(await site({ hasEntry: false }), 1);
assert.ok(source.indexOf('node --input-type=module -e "$site_code"') < source.indexOf('stopped=1'));
assert.ok(source.indexOf('node -e "$idle_code"', source.indexOf('trap recover ERR')) < source.indexOf('stopped=1'));
console.log('Production preflights: idle/login/connection and site login failure cases checked offline; no form submission or secrets printed.');
