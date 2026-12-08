import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import * as nodeModule from 'node:module';
import * as crypto from 'node:crypto';
import * as asyncHooks from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../src/', import.meta.url)));
export async function sourceHarness(entry, mocks = {}, globals = {}) {
  mocks = { 'node:crypto': crypto, 'node:async_hooks': asyncHooks, ...mocks };
  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    Buffer, AbortController, Event, URL, URLSearchParams,
    console: { log() {}, warn() {}, error() {} },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    ...globals,
  });
  const cache = new Map();
  const loading = new Map();
  function getModule(filename) {
    if (cache.has(filename)) return Promise.resolve(cache.get(filename));
    if (!loading.has(filename)) loading.set(filename, loadModule(filename));
    return loading.get(filename);
  }
  async function loadModule(filename) {
    if (cache.has(filename)) return cache.get(filename);
    if (Object.hasOwn(mocks, filename)) {
      const value = mocks[filename];
      const mod = new vm.SyntheticModule(Object.keys(value), function () {
        for (const [key, item] of Object.entries(value)) this.setExport(key, item);
      }, { context, identifier: filename });
      cache.set(filename, mod);
      return mod;
    }
    if (!filename.startsWith(root + path.sep)) throw new Error('Unexpected real dependency: ' + filename);
    const typescript = await fs.readFile(filename, 'utf8');
    const source = nodeModule.stripTypeScriptTypes ? nodeModule.stripTypeScriptTypes(typescript)
      : (await import('typescript')).transpileModule(typescript, { compilerOptions: { module: 99, target: 9 } }).outputText;
    const mod = new vm.SourceTextModule(source, { context, identifier: filename });
    cache.set(filename, mod);
    return mod;
  }
  // Keys can be source-relative file paths or bare dependency names.
  mocks = Object.fromEntries(Object.entries(mocks).map(([key, value]) => [key.endsWith('.ts') ? path.resolve(root, key) : key, value]));
  const main = await getModule(path.resolve(root, entry));
  await main.link((specifier, from) => getModule(specifier.startsWith('.')
    ? path.resolve(path.dirname(from.identifier), specifier.replace(/\.js$/, '.ts')) : specifier));
  await main.evaluate();
  return { api: main.namespace, timers, module: file => cache.get(path.resolve(root, file))?.namespace };
}

export const sample = () => ({
  tipologia: 'partecipazione', cognome_defunto: 'Collaudo', nome_defunto: 'Prova',
  nome_visualizzato: 'PROVA', testo_apertura: 'Il gruppo è vicino alla famiglia per la scomparsa del caro',
  testo_chiusura: 'ricordandone con profonda stima il servizio per la comunità.\nCiao Prova, che la terra ti sia lieve.',
  localita: 'Nulvi',
});
export function original(data = sample()) {
  return `Fai una partecipazione per Prova Collaudo\n\n${data.testo_apertura}\n${data.nome_visualizzato}\n${data.testo_chiusura}\n${data.localita}`;
}
export const tick = () => new Promise(resolve => setImmediate(resolve));
