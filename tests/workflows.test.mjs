import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const graph = require('../ui/workflows-model.js');

test('编辑一个分支保留其他分支和汇合后的节点', () => {
  const root = graph.newStage(2);
  root.conditionNodes[0].childNode = graph.newStage(1);
  root.childNode = graph.newStage(1);
  root.childNode.conditionNodes[0].jobTask.jobId = '90071992547409931';
  const path = ['conditionNodes', 0, 'childNode', 'conditionNodes', 0];
  const updated = graph.edit(root,path,{nodeName:'构件归档'});
  assert.equal(graph.at(updated,path).nodeName,'构件归档');
  assert.equal(root.childNode.conditionNodes[0].jobTask.jobId,updated.childNode.conditionNodes[0].jobTask.jobId);
  assert.notEqual(graph.at(root,path).nodeName,'构件归档');
  assert.equal(graph.layout(updated).nodes.length,4);
});

test('删除和移动分支重新排序并保持默认分支最后', () => {
  let root = graph.newStage(2);
  root = graph.branch(root, [], 'add');
  root = graph.branch(root, [], 'up',1);
  root = graph.branch(root, [], 'remove',0);
  assert.deepEqual(root.conditionNodes.map(n=>n.priorityLevel), [1,2]);
  assert.equal(root.conditionNodes.at(-1).decision.defaultDecision,1);
});

test('后接回调任务生成原生可执行的任务节点并保留后续阶段',()=>{
  const root=graph.newStage(1);
  root.conditionNodes[0].childNode=graph.newStage(2);
  const next=graph.stageAfter(root,['conditionNodes',0],'callback');
  const callback=next.conditionNodes[0].childNode;
  assert.equal(callback.nodeType,1);
  assert.equal(callback.conditionNodes[0].nodeName,'回调任务');
  assert.deepEqual(callback.conditionNodes[0].jobTask,{jobId:''});
  assert.deepEqual(callback.childNode,root.conditionNodes[0].childNode);
});
