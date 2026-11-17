import {test} from 'node:test';
import assert from 'node:assert/strict';
import {worktreeCleaned,sessionActions,canForgetSession} from '../../apps/web/src/Sessions.tsx';
import type {AgentSession} from './src/index.ts';
test('cleaned worktree UI is terminal and Forget requires closure and cleanup',()=>{
 const session={workspaceMode:'worktree',status:'closed',managedWorktree:{path:'/workspace/worktree',branch:'clawdraw/id',ownership:'owner'}} as AgentSession;
 assert.equal(worktreeCleaned(session),false);assert.equal(canForgetSession(session),false);assert.ok(sessionActions(session).includes('cleanup-worktree'));
 const cleaned={...session,managedWorktree:undefined};assert.equal(worktreeCleaned(cleaned),true);assert.equal(canForgetSession(cleaned),true);for(const action of ['connect','fork','interrupt','close','cleanup-worktree'])assert.ok(!sessionActions(cleaned).includes(action));
 assert.equal(canForgetSession({...cleaned,status:'idle'}),false);assert.equal(canForgetSession({...cleaned,workspaceMode:'shared'}),true);
});
