import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const manifest = () => JSON.parse(readFileSync(new URL('manifest.json', root)));

test('商店候选保留插件 ID，登记发布者并打包项目许可证', () => {
  const plugin = manifest();
  assert.equal(plugin.id, 'local.snailjob');
  assert.equal(plugin.publisher, 'wuyunkang');

  const project = JSON.parse(readFileSync(new URL('package.json', root)));
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', root))).packages[''];
  assert.equal(project.license, 'MIT');
  assert.equal(lock.license, project.license);
  assert.equal(lock.version, plugin.version);
  const packaging = readFileSync(new URL('dbx-plugin.toml', root), 'utf8');
  const included = JSON.parse(packaging.match(/^include\s*=\s*(\[.*\])$/m)[1]);
  assert.ok(included.includes('LICENSE'));
  assert.ok(included.includes('licenses'));
  assert.match(readFileSync(new URL('LICENSE', root), 'utf8'), /^MIT License\r?\n/);
});

test('连接表单、工作台与后端使用同一份插件契约', () => {
  const plugin = manifest();
  const provider = plugin.contributions.find(item => item.type === 'connection-provider');
  const workbench = plugin.contributions.find(item => item.type === 'workbench');
  assert.equal(provider.workbench, workbench.id);
  assert.equal(provider.database_type, 'snailjob');
  assert.equal(provider.fields.find(field => field.key === 'password').binding, 'password');
  assert.ok(provider.fields.every(field => field.key !== 'read_only'), '只读开关由 DBX 的标准连接字段提供');
  assert.match(plugin.entrypoints.backend.executable, /^bin\/snailjob$/);
  assert.equal(plugin.entrypoints.ui.entry, 'ui/index.html');
  assert.ok(readFileSync(new URL(plugin.icon, root)).length);
});

test('DBX MCP 默认可授权查询，启停和触发按各自的访问级别授权', () => {
  const mcp = manifest().contributions.find(item => item.type === 'mcp');
  assert.equal(mcp.external_tools, true);
  assert.equal(mcp.ai_tools, true);
  const expected = {
    list_namespaces: 'read', list_groups: 'read', list_jobs: 'read', get_job: 'read',
    list_runs: 'read', list_tasks: 'read', set_job_status: 'write', trigger_job: 'full',
  };
  for (const [name,access] of Object.entries(expected)) assert.equal(mcp.tools[name].access,access);
  for (const name of ['create_job','save_workflow','rollback_dead_letters','get_monitor_summary','list_alert_rules','read_retry_log']) assert.ok(mcp.tools[name],name);
  assert.equal(mcp.scope.argument,'namespaceId');
  assert.ok(Object.keys(mcp.tools).length <= 64);
  const groups = new Set(mcp.toolsets.map(item => item.id));
  for (const tool of Object.values(mcp.tools)) assert.ok(groups.has(tool.toolset));
});

test('安装包的导航模块与版本一致',()=>{
  const plugin=manifest();
  const sidecar=readFileSync(new URL('backend/main.go',root),'utf8');
  assert.equal(sidecar.match(/const pluginVersion = "([^"]+)"/)?.[1],plugin.version);
  for(const file of ['package.json','package-lock.json'])assert.equal(JSON.parse(readFileSync(new URL(file,root))).version,plugin.version);
  const html=readFileSync(new URL('ui/index.html',root),'utf8');
  for(const [,asset] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) assert.ok(readFileSync(new URL('ui/'+asset,root)).length,asset);
  for(const view of ['jobs','runs','workflows','retry','monitor','alerts']) assert.ok(html.includes('data-view="'+view+'"'));
});
