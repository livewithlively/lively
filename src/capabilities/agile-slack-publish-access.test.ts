import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {LivelyUser} from '../context.js';
import {assertScrumSlackAccess,agileSlackPublishCapabilities} from './agile-slack-publish.js';
import {permissionOf} from './permission-map.js';
const member:LivelyUser={userId:'my-member',email:'me@example.test',projects:['*'],scopes:['memory'],grants:{content:'read',session:'write'}};
test('내 스크럼을 읽고 브라우저를 쓸 권한을 함께 요구하며 조회만으로 게시하지 못한다',()=>{
 for(const cap of agileSlackPublishCapabilities)assert.equal(permissionOf(cap.name,cap.scope),'session');
 assert.doesNotThrow(()=>assertScrumSlackAccess(member,true));
 assert.throws(()=>assertScrumSlackAccess({...member,grants:{content:'write'}},true),/권한/);
 assert.throws(()=>assertScrumSlackAccess({...member,grants:{session:'write'}},true),/권한/);
 const read={...member,grants:{content:'read' as const,session:'read' as const}};assert.doesNotThrow(()=>assertScrumSlackAccess(read));assert.throws(()=>assertScrumSlackAccess(read,true),/권한/);
 assert.doesNotThrow(()=>assertScrumSlackAccess({...member,grants:undefined},true));
});
test('앱 주체와 도구 상한이 있는 토큰은 본인 Slack 게시 경로를 쓸 수 없다',()=>{
 for(const extra of [{userId:''},{appId:'an-app'},{appServer:true},{toolCeiling:[]}])assert.throws(()=>assertScrumSlackAccess({...member,...extra},true),/본인 계정/);
});
