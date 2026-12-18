import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('release validation accepts five matching packages and rejects partial or corrupt releases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'snailjob-candidates-'));
  try {
    const targets = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'];
    const manifest = { id: 'local.snailjob', name: 'SnailJob', publisher: 'test', version: '0.2.3' };
    const revision = 'a'.repeat(40);
    const input = join(dir, 'candidates');
    mkdirSync(input);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
    function createCandidate(target, includeBackend = true) {
      const folder = join(input, 'dbx-plugin-' + target);
      mkdirSync(folder, { recursive: true });
      const name = target + '.dbxp';
      const file = join(folder, name);
      const executable = 'bin/' + target + '/snailjob' + (target === 'windows-x64' ? '.exe' : '');
      const staging = join(dir, target);
      mkdirSync(join(staging, 'bin', target), { recursive: true });
      writeFileSync(join(staging, 'manifest.json'), JSON.stringify({
        ...manifest, entrypoints: { backend: { executable } },
      }));
      writeFileSync(join(staging, executable), 'fixture');
      const entries = includeBackend ? ['manifest.json', executable] : ['manifest.json'];
      const archive = join(staging, 'candidate.zip');
      rmSync(file, { force: true });
      if (process.platform === 'win32') {
        execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-acf', archive, ...entries], { cwd: staging });
      } else {
        execFileSync('zip', ['-q', archive, ...entries], { cwd: staging });
      }
      renameSync(archive, file);
      const bytes = readFileSync(file);
      writeFileSync(join(folder, 'candidate.artifact.json'), JSON.stringify({
        target, url: name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
        source: { revision, dirty: false },
      }));
    }
    for (const target of targets) createCandidate(target);
    const run = (output, sha = revision) => spawnSync(process.execPath, [
      resolve('scripts/dbx-release-candidates.mjs'), input, join(dir, 'manifest.json'), join(dir, output),
    ], { encoding: 'utf8', env: { ...process.env, GITHUB_SHA: sha } });
    const ok = run('validated');
    assert.equal(ok.status, 0, ok.stderr);
    const summary = JSON.parse(readFileSync(join(dir, 'validated', 'release-candidates.json'), 'utf8'));
    assert.equal(summary.plugin.version, manifest.version);
    assert.deepEqual(summary.artifacts.map(({ target }) => target), targets);
    assert.notEqual(run('validated').status, 0);
    assert.match(run('wrong-source', 'b'.repeat(40)).stderr, /Candidate source does not match/);
    createCandidate('linux-x64', false);
    assert.match(run('missing-binary').stderr, /Candidate backend mismatch/);
    createCandidate('linux-x64');
    const file = join(input, 'dbx-plugin-linux-x64', 'linux-x64.dbxp');
    const bytes = readFileSync(file);
    bytes[0] ^= 1;
    writeFileSync(file, bytes);
    assert.match(run('corrupt').stderr, /Candidate integrity mismatch/);
    rmSync(join(input, 'dbx-plugin-linux-x64'), { recursive: true });
    assert.match(run('partial').stderr, /Expected exactly five/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
