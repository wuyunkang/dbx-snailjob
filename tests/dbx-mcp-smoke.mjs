// Exercise the packaged binary with the installed DBX MCP host, in its own profile.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createCipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url)));
const target = (process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch;
const artifact = resolve(process.argv[2] || 'dist/' + manifest.id + '-' + manifest.version + '-' + target + '.dbxp');
const directory = await mkdtemp(join(tmpdir(), 'dbx-snail-smoke-'));
const testKey = randomBytes(32);
const connectionId = 'snail-fixture';
const namespace = 'test-namespace';
const toolMap = manifest.contributions.find(c => c.type === 'mcp').tools;
const live = process.env.SNAIL_MCP_ACCEPTANCE === '1';
const seen = [];
const fixture = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  seen.push(path);
  let result = { status: 0, message: 'Unexpected fixture request' };
  if (path === '/snail-job/auth/login' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const credentials = JSON.parse(body);
    if (credentials.username === 'fixture' && credentials.password === 'c8bb92c7cea0c507b569cf2ddc73896c') {
      result = { status: 1, data: { token: 'fixture-token', namespaceIds: [{ uniqueId: namespace, name: '集成测试' }] } };
    }
  }
  if (path === '/snail-job/job/page/list' && req.method === 'GET' &&
      req.headers['snail-job-auth'] === 'fixture-token' && req.headers['snail-job-namespace-id'] === namespace) {
    result = { status: 1, total: 1, data: [{ id: '9007199254740993', jobName: '工单同步', jobStatus: 1 }] };
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
});

async function withHost(run) {
  // Clear inherited transport/connection overrides so all traffic stays in the disposable profile.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('DBX_')));
  Object.assign(env, { DBX_DATA_DIR: directory, DBX_MCP_PLUGIN_TOOLS: 'flat', DBX_SECRET_KEY: testKey.toString('base64url') });
  const child = spawn(process.env.DBX_MCP_BIN || 'dbx-mcp', ['--stdio'], { env, windowsHide: true });
  const closed = once(child, 'close');
  const pending = new Map();
  let seq = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
  });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  const send = payload => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  async function request(method, params) {
    const id = ++seq;
    const reply = new Promise(resolve => pending.set(id, resolve));
    const timeout = new AbortController();
    try {
      send({ id, method, params });
      const msg = await Promise.race([reply, closed.then(() => { throw Error('dbx-mcp 已退出'); }),
        delay(25000, undefined, { signal: timeout.signal }).then(() => { throw Error(method + ' 超时'); })]);
      if (msg.error) throw Error(JSON.stringify(msg.error));
      return msg.result;
    } finally { pending.delete(id); timeout.abort(); }
  }
  try {
    const hello = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'snailjob-smoke', version: '1' } });
    send({ method: 'notifications/initialized' });
    await run(request, hello.serverInfo.version);
  } finally {
    child.stdin.end();
    const killer = setTimeout(() => child.kill(), 3500);
    try { await closed; } finally { clearTimeout(killer); lines.close(); }
  }
}

try {
  const install = join(directory, 'plugins', manifest.id);
  await mkdir(install, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('tar', ['-xf', artifact, '-C', install], { windowsHide: true });
  } else {
    execFileSync('unzip', ['-q', artifact, '-d', install]);
  }
  if (!live) {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
  }
  await withHost(async (_, version) => console.log('DBX MCP', version));
  const db = new DatabaseSync(join(directory, 'dbx.db'));
  try {
    const connection = {
      id: connectionId, name: 'SnailJob 集成测试', db_type: 'plugin', plugin_id: manifest.id,
      plugin_connection_provider: 'local.snailjob.connection', plugin_connection_type: 'snailjob',
      host: '127.0.0.1', port: live ? Number(process.env.SNAIL_BASE_PORT) : fixture.address().port,
      username: live ? process.env.SNAIL_USER : 'fixture', password: '', save_password: true,
      database: null, read_only: !live, external_config: { scheme: 'http', base_path: '/snail-job' },
    };
    db.prepare('INSERT INTO connections(id, config_json) VALUES (?, ?)').run(connectionId, JSON.stringify(connection));
    // A new DBX profile requires the same authenticated envelope used by its Secret Store.
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', testKey, nonce);
    cipher.setAAD(Buffer.from(['dbx-secret-v1', connectionId, 'password'].join('\0')));
    const password = live ? (await readFile(process.env.SNAIL_PASSWORD_FILE,'utf8')).trimEnd() : 'fixture-password';
    const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    const envelope = ['dbxenc1', nonce.toString('base64url'), encrypted.toString('base64url')].join('.');
    db.prepare("INSERT INTO connection_secrets(connection_id,key,secret,secret_enc) VALUES(?,'password','',?)").run(connectionId, envelope);
    db.prepare('INSERT OR REPLACE INTO app_settings(id,settings_json) VALUES(1,?)').run(JSON.stringify({
      mcp_global_policy: { readOnly: false, allowDangerousSql:live, allowedConnectionIds: [connectionId] },
      plugin_mcp_grants: { [manifest.id]: { external: true, ceiling: 'full', approvedTools:
        Object.fromEntries(Object.entries(toolMap).map(([name,meta])=>[name,meta.access]))
      } },
    }));
  } finally { db.close(); }
  await withHost(async request => {
    const { tools } = await request('tools/list', {});
    const prefix = 'dbx_snailjob__';
    const names = tools.map(tool => tool.name).filter(name => name.startsWith(prefix));
    assert.deepEqual(names.sort(), Object.keys(toolMap).map(name => prefix + name).sort());
    assert.equal(seen.length, 0, '工具发现不应访问 SnailJob');
    const call = (tool, args) => request('tools/call', { name: prefix + tool, arguments: { dbx_connection: connectionId, ...args } });
    const discovery = await call('list_namespaces', {});
    assert.ok(!discovery.isError, discovery.content[0]?.text);
    const namespaceId = JSON.parse(discovery.content[0].text).items[0].id;
    if (live) {
      const groupName=process.env.SNAIL_GROUP;
      const invoke=async(name,args={})=>{
        const res=await call(name,{namespaceId,...args});
        assert.ok(!res.isError,name+' '+res.content[0]?.text);
        return JSON.parse(res.content[0].text);
      };
      const groups=await invoke('list_groups');
      assert.ok(groups.items.includes(groupName),'验收分组必须存在于独立的本机环境');
      const jobName='mcpqa-'+randomBytes(6).toString('hex');
      const id=await invoke('create_job',{definition:{groupName,jobName,executorInfo:'DBXAcceptance',triggerType:2,triggerInterval:'86400'},confirmed:true});
      assert.equal(typeof id,'string','任务 ID 应保留精度');
      try {
        await invoke('update_job',{jobId:id,definition:{executorTimeout:71},confirmed:true});
        assert.equal((await invoke('get_job',{id})).executorTimeout,71);
        await invoke('set_job_status',{id,status:1,confirmed:true});
        await invoke('trigger_job',{id,confirmed:true});
        const deadline=Date.now()+90000;
        let task,batch;
        while(Date.now()<deadline && !task) {
          const runs=await invoke('list_runs',{jobId:id});
          batch=runs.items.find(row=>Number(row.taskBatchStatus)===3);
          if(batch)task=(await invoke('list_tasks',{jobId:id,taskBatchId:batch.id})).items[0];
          if(!task) await delay(1200);
        }
        assert.ok(task,'执行器未在期限内返回成功批次');
        assert.match(task.resultMessage,/DBX/);
        for(const tool of ['list_workflows','list_retry_scenes','list_alert_rules','get_monitor_summary'])await invoke(tool);
        console.log('真实 DBX MCP 已完成查询、建任务、改配置、触发、回查执行器结果及跨模块读取。');
      } finally {
        await invoke('set_job_status',{id,status:0,confirmed:true});
        await invoke('delete_job',{jobId:id,confirmed:true});
      }
      return;
    }
    assert.equal(namespaceId, namespace);
    const listed = await call('list_jobs', { namespaceId });
    assert.ok(!listed.isError, listed.content[0]?.text);
    const page = JSON.parse(listed.content[0].text);
    assert.equal(page.items[0].id, '9007199254740993');
    assert.equal(page.items[0].jobName, '工单同步');
    assert.equal(page.total, 1);
    const writesBefore = seen.length;
    const denied = await call('trigger_job', { namespaceId, id: page.items[0].id, confirmed: true });
    assert.equal(denied.isError, true, '只读连接必须拒绝执行');
    assert.equal(seen.length, writesBefore, '只读拒绝应发生在调度请求之前');
    const wrongScope=await call('list_jobs',{namespaceId:'unavailable'});
    assert.equal(wrongScope.isError,true,'账号未授权的环境必须拒绝');
    assert.ok(seen.slice(writesBefore).every(path=>path==='/snail-job/auth/login'));
    const escalation=await call('inspect_operations',{namespaceId,action:'recipientEdit'});
    assert.equal(escalation.isError,true,'查询工具不能调用渠道写入操作');
    console.log('已验证', names.length, '个原生 MCP 工具、连接绑定、长整型任务 ID 和只读拦截。');
  });
} finally {
  if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
