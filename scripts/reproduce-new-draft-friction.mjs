// Historical defect assertions are preserved in commit 30ad45c.
// Run current conversational regressions; no real API, WhatsApp or publication.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--test', 'test/flow.test.mjs'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit',
});
process.exitCode = result.status ?? 1;
