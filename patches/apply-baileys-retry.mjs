import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const originalHash = 'f949a18ee1dfef50a00a767bc2fd5e696dc7b2c1af386a31b4ac7fbb167b6519';
const hash = text => createHash('sha256').update(text).digest('hex');
const guardFile = new URL('./baileys-retry-guard.mjs', import.meta.url);
const originalBlock = `                        retryMutex.mutex(async () => {
                            if (ws.isOpen) {
                                if (getBinaryNodeChild(node, 'unavailable')) {
                                    return;
                                }
                                const encNode = getBinaryNodeChild(node, 'enc');
                                await sendRetryRequest(node, !encNode);
                                if (retryRequestDelayMs) {
                                    await delay(retryRequestDelayMs);
                                }
                            }
                            else {
                                logger.debug({ node }, 'connection closed, ignoring retry req');
                            }
                        });`;
const patchedBlock = originalBlock
  .replace('retryMutex.mutex(async () => {', 'runRetryGuard(retryMutex, async () => {')
  .replace('                                    return;', "                                    return 'skipped_unavailable';")
  .replace("                                logger.debug({ node }, 'connection closed, ignoring retry req');",
    "                                return 'skipped_closed';");
const replacements = [
  ["import NodeCache from '@cacheable/node-cache';", "import { runRetryGuard, recordRetryAttempt } from './necro-retry-guard.mjs';\nimport NodeCache from '@cacheable/node-cache';"],
  [originalBlock, patchedBlock],
  ['        if (retryCount >= maxMsgRetryCount) {', '        if (retryCount >= maxMsgRetryCount) {\n            recordRetryAttempt(retryCount, maxMsgRetryCount, true);'],
  ['        msgRetryCache.set(key, retryCount);', '        msgRetryCache.set(key, retryCount);\n        recordRetryAttempt(retryCount, maxMsgRetryCount);'],
];

export function transform(original) {
  if (hash(original) !== originalHash) throw new Error('Baileys source checksum differs; review the patch before installing.');
  let patched = original;
  for (const [before, after] of replacements) {
    if (patched.split(before).length !== 2) throw new Error('Baileys patch target differs.');
    patched = patched.replace(before, after);
  }
  return patched;
}

export function install(root = process.cwd()) {
  const base = path.join(root, 'node_modules/@whiskeysockets/baileys');
  if (JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version !== '6.7.21') {
    throw new Error('Retry patch requires Baileys 6.7.21; no automatic dependency upgrade.');
  }
  const target = path.join(base, 'lib/Socket/messages-recv.js');
  const current = fs.readFileSync(target, 'utf8');
  // Idempotence only for the exact expected patched file, never a marker alone.
  let original = current;
  for (const [before, after] of [...replacements].reverse()) original = original.replace(after, before);
  const patched = transform(hash(current) === originalHash ? current : original);
  if (current !== original && current !== patched) throw new Error('Unexpected existing Baileys patch.');
  fs.writeFileSync(path.join(base, 'lib/Socket/necro-retry-guard.mjs'), fs.readFileSync(guardFile));
  fs.writeFileSync(target, patched);
  console.log('Verified Baileys 6.7.21 decryption retry guard: ' + hash(patched));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) install();
