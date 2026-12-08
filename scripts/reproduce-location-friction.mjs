// The historical defect assertions are retained in commit e32af2e.
// Run the current offline acceptance regressions instead of expecting old bugs.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--test',
  'test/draft.test.mjs', 'test/flow.test.mjs', 'test/telemetry.test.mjs'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit',
});
process.exitCode = result.status ?? 1;
