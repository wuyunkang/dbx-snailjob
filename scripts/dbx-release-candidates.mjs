import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const targets = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64'];
const [input, manifestPath, output] = process.argv.slice(2);
if (!input || !manifestPath || !output) throw new Error('Expected input directory, manifest, and output directory');

const identity = (manifest) => ({
  id: manifest.id,
  name: manifest.name,
  description: manifest.description || '',
  publisher: manifest.publisher,
  version: manifest.version,
  permissions: [...(manifest.permissions || [])].sort(),
});
const plugin = identity(JSON.parse(readFileSync(manifestPath, 'utf8')));
if (!plugin.id || !plugin.name || !plugin.publisher || !plugin.version) throw new Error('Incomplete plugin identity');

const expectedFolders = targets.map((target) => 'dbx-plugin-' + target);
if (JSON.stringify(readdirSync(input).sort()) !== JSON.stringify(expectedFolders)) {
  throw new Error('Expected exactly five DBX target artifacts');
}
const result = [];
const names = new Set();
for (const target of targets) {
  const folder = join(input, 'dbx-plugin-' + target);
  const files = readdirSync(folder);
  const packages = files.filter((name) => name.endsWith('.dbxp'));
  const metadata = files.filter((name) => name.endsWith('.artifact.json'));
  if (packages.length !== 1 || metadata.length !== 1) throw new Error('Expected one package and one metadata file: ' + target);
  const [name] = packages;
  const artifact = JSON.parse(readFileSync(join(folder, metadata[0]), 'utf8'));
  if (artifact.target !== target || artifact.signingKeyId !== undefined ||
      basename(new URL(artifact.url, 'https://plugins.invalid/').pathname) !== name ||
      names.has(name)) throw new Error('Unexpected or duplicate candidate: ' + target);
  const file = join(folder, name);
  const bytes = readFileSync(file);
  if (artifact.size !== bytes.length || artifact.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    throw new Error('Candidate integrity mismatch: ' + target);
  }
  if (artifact.source && (artifact.source.dirty !== false || artifact.source.revision !== process.env.GITHUB_SHA)) {
    throw new Error('Candidate source does not match this run: ' + target);
  }
  const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' });
  const entries = unzip('-Z1', file).split(/\r?\n/);
  const packaged = JSON.parse(unzip('-p', file, 'manifest.json'));
  const executable = 'bin/' + target + '/snailjob' + (target === 'windows-x64' ? '.exe' : '');
  if (packaged.entrypoints?.backend?.executable !== executable ||
      entries.filter((entry) => entry === executable).length !== 1) {
    throw new Error('Candidate backend mismatch: ' + target);
  }
  if (entries.includes('signature.json') || entries.filter((entry) => entry === 'manifest.json').length !== 1 ||
      JSON.stringify(identity(packaged)) !== JSON.stringify(plugin)) {
    throw new Error('Candidate must be unsigned and match the source manifest: ' + target);
  }
  names.add(name);
  result.push({ artifact, file, name, metadataFile: join(folder, metadata[0]) });
}

mkdirSync(output, { recursive: false });
for (const { file, name, metadataFile } of result) {
  copyFileSync(file, join(output, name));
  copyFileSync(metadataFile, join(output, name.replace(/\.dbxp$/, '.artifact.json')));
}
writeFileSync(join(output, 'release-candidates.json'),
  JSON.stringify({ plugin, artifacts: result.map(({ artifact }) => artifact) }, null, 2) + '\n',
  { flag: 'wx' });
