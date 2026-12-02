import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const ops=require('../ui/operations-model.js');
test('操作对象保留大整数且批量分组必须一致',()=>{
 const rows=[{id:'9007199254740993',groupName:'a'},{id:'2',groupName:'a'}];
 assert.deepEqual(ops.selectionParams(rows,true),{ids:['9007199254740993','2'],groupName:'a'});
 assert.throws(()=>ops.selectionParams([rows[0],{id:'2',groupName:'b'}],true),/相同分组|同一分组/);
});
test('接收人编辑时空白渠道留给 sidecar 保留，不能传现有私密属性',()=>{
 const body=ops.recipientBody({recipientName:'qa',notifyType:1,description:''},{webhookUrl:'',secret:'',ats:''},true);
 assert.equal(body.notifyAttribute,undefined);
 const mail=ops.recipientBody({recipientName:'qa',notifyType:2},{tos:'a@example.test, b@example.test'},false);
 assert.deepEqual(JSON.parse(mail.notifyAttribute),{tos:['a@example.test','b@example.test']});
 assert.throws(()=>ops.recipientBody({recipientName:'qa',notifyType:1},{webhookUrl:''},false),/地址/);
});
test('概览指标和趋势取自上游，零值不替换为占位',()=>{
 assert.equal(ops.summaryCards({jobTask:{totalNum:0},retryTask:{runningNum:4},onLineService:{clientTotal:2}}).find(x=>x.label==='调度任务').value,0);
 assert.equal(ops.summaryCards({}).find(x=>x.label==='调度任务').value,null);
 assert.deepEqual(ops.lineRows({dashboardLineResponseDOList:[{createDt:'00',successNum:4, runningNum:2,maxCountNum:1,suspendNum:0}]},'retry')[0],{time:'00',success:4,failed:1,running:2,stopped:0});
});
test('表单 ID 数组接受长整数字符串，并拒绝小数和不合法 ID',()=>{
 assert.deepEqual(ops.idList('9007199254740993,8'),['9007199254740993','8']);
 assert.throws(()=>ops.idList('8.2'),/ID/);
});
test('分组重试的备用统计明确区分执行失败与达到上限',()=>{
 const v={metric:'retryExecutions',points:[{time:'12:00',success:5,failed:2,running:0,stopped:0}]};
 assert.deepEqual(ops.lineRows(v,'retry')[0],v.points[0]);
});
test('批量操作分别记录每个目标的回执，失败项不会自动重复提交',async()=>{
 const calls=[];const rows=[{id:'1'},{id:'2'},{id:'3'}];
 const result=await ops.runBatch(rows,async row=>{calls.push(row.id);if(row.id==='2')throw Error('SnailJob（0）：拒绝');return true;},()=>true);
 assert.deepEqual(calls,['1','2','3']);
 assert.deepEqual(result.map(x=>x.state),['已受理','失败','已受理']);assert.ok(result[1].message.includes('拒绝'));
});
test('切换作用域后尚未开始的批量目标跳过，断线目标标记未确认',async()=>{
 let active=true;const results=await ops.runBatch([{id:'7'},{id:'8'}],async()=>{active=false;throw Error('请求超时')},()=>active);
 assert.deepEqual(results.map(x=>x.state),['未确认','未提交']);
});
