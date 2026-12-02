// Opt-in acceptance test for a disposable loopback SnailJob server with a
// DBXAcceptance executor. The executor fails once for each unique wfqa-once
// argument and emits a remote log entry. Never run against a shared deployment.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

if (process.env.SNAIL_WORKFLOW_ACCEPTANCE !== '1') {
  console.log('工作流实链路验收未启用。');
} else {
  const env=process.env, port=Number(env.SNAIL_BASE_PORT), group=env.SNAIL_GROUP;
  assert(port>0&&port<65536&&group&&env.SNAIL_PASSWORD_FILE&&env.SNAIL_SIDECAR&&env.SNAIL_USER);
  const password=(await readFile(env.SNAIL_PASSWORD_FILE,'utf8')).trimEnd();
  const proc=spawn(env.SNAIL_SIDECAR,[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const pending=new Map();let sequence=0;
  const lines=createInterface({input:proc.stdout});
  lines.on('line',line=>{const msg=JSON.parse(line);pending.get(msg.id)?.(msg);});
  const rpc=(method,params)=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' RPC 超时'));},25000);
    pending.set(id,msg=>{clearTimeout(timer);pending.delete(id);if(msg.error)reject(Error(method+' '+msg.error.message));else resolve(msg.result);});
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
  let ns,createdJob,createdWorkflow,phase='连接';
  const base={connectionId:'workflow-acceptance'};
  const run=(method,p={})=>rpc('snail/'+method,{...base,namespaceId:ns,...p});
  const name='wfqa'+Date.now(),createdImports=[];
  const find=async()=> (await run('workflows',{groupName:group,workflowName:name,page:1,size:100})).items;
  async function poll(read,description,ms=90000){
    const until=Date.now()+ms;
    do{const item=await read();if(item)return item;await delay(1000);}while(Date.now()<until);
    throw Error('等待超时：'+description);
  }
  const walk=s=>!s?.conditionNodes?.length?[]:[...s.conditionNodes.flatMap(n=>[n,...walk(n.childNode)]),...walk(s.childNode)];
  try{
    await rpc('plugin/initialize',{host:{protocolVersions:[1]}});
    const connection={id:base.connectionId,host:'127.0.0.1',port,username:env.SNAIL_USER,password,external_config:{base_path:'/snail-job',read_only:false}};
    await rpc('connection/connect',{connection,runtime:{host:connection.host,port}});
    const spaces=await rpc('snail/namespaces',base);
    for(const item of spaces.items){
      ns=item.id;if((await run('groups')).items.includes(group))break;ns=null;
    }
    assert(ns,'验收分组不可用');
    phase='新增执行器任务';
    createdJob=await run('createJob',{definition:{groupName:group,jobName:name,executorInfo:env.SNAIL_EXECUTOR||'DBXAcceptance',jobStatus:1,triggerType:99,triggerInterval:'',argsStr:'wfqa-once-'+name,argsType:1},confirmed:true});
    const stage=()=>({nodeType:1,conditionNodes:[{nodeName:'处理',workflowNodeStatus:1,priorityLevel:1,failStrategy:2,jobTask:{jobId:createdJob}}]});
    const branch=(label,expression,priority,def)=>({nodeName:label,workflowNodeStatus:1,priorityLevel:priority,failStrategy:2,decision:{expressionType:1,nodeExpression:expression,defaultDecision:def},childNode:stage()});
    const callback=stage();callback.conditionNodes[0].nodeName='回调任务';
    const definition={groupName:group,workflowName:name,workflowStatus:0,triggerType:2,triggerInterval:'86400',blockStrategy:1,executorTimeout:120,wfContext:'{}',nodeConfig:{nodeType:2,conditionNodes:[branch('优先','true',1,0),branch('默认','true',2,1)],childNode:callback}};
    phase='创建、读取、编辑工作流';
    await run('workflow-save',{wfDefinition:definition,confirmed:true});
    createdWorkflow=(await find()).find(w=>w.workflowName===name)?.id;assert(createdWorkflow);
    const saved=await run('workflow',{id:createdWorkflow});assert.equal(saved.nodeConfig.conditionNodes.length,2);
    await run('workflow-save',{id:createdWorkflow,wfDefinition:{...saved,executorTimeout:121},confirmed:true});
    assert.equal((await run('workflow',{id:createdWorkflow})).executorTimeout,121);
    phase='校验表达式和导出导入';
    const checked=await run('workflow-expression',{wfExpression:{expressionType:1,nodeExpression:'true',checkContent:'{}'},confirmed:true});assert(checked);
    const exported=await run('workflow-export',{groupName:group,wfExportIds:[createdWorkflow]});assert.equal(JSON.parse(exported).length,1);
    await run('workflow-import',{groupName:group,wfContent:exported,confirmed:true});
    for(const w of await find())if(w.id!==createdWorkflow)createdImports.push(w.id);
    phase='启用并手动执行';
    await run('workflow-status',{id:createdWorkflow,status:1,confirmed:true});
    await run('workflow-trigger',{id:createdWorkflow,confirmed:true});
    const flowRun=await poll(async()=>(await run('workflow-runs',{workflowId:createdWorkflow,size:1})).items[0],'工作流批次');
    const scope={workflowId:createdWorkflow,workflowBatchId:flowRun.id};
    phase='失败节点与执行项';
    const failed=await poll(async()=>walk((await run('workflow-run',scope)).nodeConfig).find(n=>n.taskBatchStatus==4&&n.jobBatchList?.some(b=>String(b.jobId)===createdJob)),'节点失败');
    const batch=failed.jobBatchList.find(b=>String(b.jobId)===createdJob);
    const jobScope={...scope,nodeId:failed.id,jobId:createdJob,taskBatchId:batch.id};
    const tasks=await run('workflow-tasks',jobScope);assert(tasks.total>0);
    phase='读取失败执行项日志';
    const log=await poll(async()=>{
      const result=await run('jobLog',{...jobScope,taskId:tasks.items[0].id,offset:0,limit:100});
      return JSON.stringify(result).includes('DBX 验收日志')&&result;
    },'工作流节点日志',45000);assert(log);
    phase='重试失败节点';
    await run('workflow-node-action',{...scope,nodeId:failed.id,wfCommand:'retry',confirmed:true});
    await poll(async()=>walk((await run('workflow-run',scope)).nodeConfig).some(n=>n.id===failed.id&&n.jobBatchList?.some(b=>b.taskBatchStatus==3)),'节点重试成功');
    await poll(async()=>walk((await run('workflow-run',scope)).nodeConfig).some(n=>n.nodeName==='回调任务'&&n.jobBatchList?.some(b=>b.taskBatchStatus==3)),'后置回调任务成功');
    console.log(JSON.stringify({port,workflow:createdWorkflow,batch:flowRun.id,definition:true,run:true,failedNode:true,executionItems:tasks.total,remoteLog:true,retry:true,callback:true,importedCopies:createdImports.length}));
  } catch(e){console.error('工作流验收失败（'+phase+'）',e.message);process.exitCode=1;}
  finally{
    try{
      // Only names generated by this run are eligible for cleanup.
      if(ns)for(const row of await find())if(row.workflowName===name){await run('workflow-status',{id:row.id,status:0,confirmed:true});await run('workflow-delete',{id:row.id,confirmed:true});}
      if(createdJob){await run('status',{id:createdJob,status:0,confirmed:true});await run('deleteJob',{jobId:createdJob,confirmed:true});}
    }catch(e){console.error('清理专属测试记录失败',e.message);process.exitCode=1;}
    proc.stdin.end();lines.close();proc.kill();
  }
}
