import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Calendar, schedule, fromGoogle } from '../calendar.cjs';
import { CalendarError, GoogleCalendar, parseClient, connect, SCOPE } from '../google-calendar.cjs';

const client = { client_id:'test.apps.googleusercontent.com', client_secret:'fixture' };
const account = { sub:'u', email:'user@example.test', refresh_token:'test', client };
const value = { title:'Design review', start:'2026-12-14T01:00:00.000Z', end:'2026-12-14T02:00:00.000Z' };
function event(changes = {}) {
  return { id:'event1', etag:'"1"', organizer:{self:true}, summary:value.title,
    start:{dateTime:value.start}, end:{dateTime:value.end}, ...changes };
}
function setup() {
  const box = { data:{account, links:{}}, remote:event(), calls:[], active:true };
  const api = {
    async get(id) { box.calls.push(['get',id]); return box.remote; },
    async create(id, body) { box.calls.push(['create',id,body]); return box.remote = event({ id, ...body }); },
    async patch(id, body, tag) { box.calls.push(['patch',id,body,tag]); return box.remote = { ...box.remote, ...body, etag:'"2"' }; },
    async list() { return [box.remote, event({ attendees:[{}] }), event({ recurringEventId:'repeat' })]; },
  };
  const options = {
    active:()=>box.active, google:()=>api, changed:()=>{}, storage:{read:()=>structuredClone(box.data),write:data=>{box.data=structuredClone(data);}},
  };
  const sync = new Calendar(options);
  const status = () => sync.status('n');
  const change = (action, data={}) => sync.change('n', action, {version:status().link?.version,...data});
  const link = () => change('link',{eventId:'event1'});
  return { sync, box, api, options, status, change, link };
}
test('Create sends only title and time, remote edits update the linked schedule / 创建仅传标题时间，远端改期回写',async()=>{
  const {change,box,status,sync}=setup();
  await change('save',{value:{...value,content:'private',description:'ignore'}});
  const [,id,body]=box.calls[0];
  assert.match(id,/^[0-9a-f]{32}$/);
  assert.deepEqual(body,{summary:value.title,start:{dateTime:value.start},end:{dateTime:value.end}});
  assert.equal(status().link.pending,false);
  box.remote={...box.remote,summary:'Moved',end:{dateTime:'2026-12-14T11:00:00+08:00'}};
  await sync.poll();
  assert.deepEqual(status().link.value,{...value,title:'Moved',end:'2026-12-14T03:00:00.000Z'});
  assert.equal(box.calls.length,2);
  assert.ok(!JSON.stringify(status()).includes('refresh_token'));
});
test('Link once and patch only changed fields with an ETag / 单次关联，按版本仅写入修改字段',async()=>{
  const {link,change,sync,box}=setup();
  const events=await sync.find(value.start,value.end);
  assert.equal(events.length,1);
  await link();
  await assert.rejects(sync.change('other','link',{eventId:'event1'}),/Already linked/);
  await change('save',{value:{...value,title:'New'}});
  assert.deepEqual(box.calls.at(-1),['patch','event1',{summary:'New'},'"1"']);
  await change('save',{value:{...value,title:'New',end:'2026-12-14T04:00:00.000Z'}});
  assert.deepEqual(box.calls.at(-1),['patch','event1',{start:{dateTime:value.start},end:{dateTime:'2026-12-14T04:00:00.000Z'}},'"2"']);
});
test('Offline queue survives restart, lost insert reply reuses ID / 离线改动重启后恢复，丢失响应不会重复创建',async()=>{
  const {api,change,status,options,box}=setup();
  const create=api.create;
  api.create=async(id,body)=>{await create(id,body);throw Error('offline');};
  await change('save',{value});
  assert.equal(status().link.pending,true);
  const id=box.remote.id;
  api.create=async retry=>{assert.equal(retry,id);throw new CalendarError('duplicate',409);};
  const restored=new Calendar(options);
  await restored.poll();
  assert.equal(restored.status('n').link.pending,false);
  assert.equal(box.calls.length,2);
});
for(const choice of ['local','remote']) test('Resolve concurrent edits / 处理双端冲突 '+choice, async()=>{
  const {link,box,status,change}=setup();
  await link();
  box.remote.summary='Google';
  await change('save',{value:{...value,title:'Local'}});
  assert.equal(status().link.conflict.title,'Google');
  assert.equal(status().link.value.title,'Local');
  assert.equal(box.calls.length,2);
  await change(choice);
  assert.equal(status().link.value.title,choice==='local'?'Local':'Google');
  assert.equal(box.remote.summary,status().link.value.title);
  assert.equal(status().link.conflict,undefined);
});
test('412 between read and write preserves both schedules / 读写间发生修改保留两版',async()=>{
  const {link,api,box,change,status,sync}=setup();
  await link();
  const ver=status().link.version;
  api.patch=async()=>{box.remote.summary='Last edit';throw new CalendarError('stale',412);};
  await change('save',{value:{...value,title:'Mine'}});
  assert.equal(status().link.conflict.title,'Last edit');
  await assert.rejects(sync.change('n','save',{version:ver,value}),/changed/);
});
test('Missing or shared event does not cause a write or recreation / 远端删除或添加访客时不改写',async()=>{
  const {box,link,change,status,sync}=setup();
  await link();
  box.remote.attendees=[{}];
  await change('save',{value:{...value,title:'Pending'}});
  assert.match(status().error,/guests/);
  box.remote={status:'cancelled'};
  await sync.poll();
  assert.ok(status().link.missing);
  await change('unlink');
  assert.equal(status().link,undefined);
  assert.ok(box.calls.every(([method])=>method==='get'));
});
test('Archive, disconnect and account isolation / 归档、断开连接及账号隔离',async()=>{
  const {link,sync,options,box,status}=setup();
  await link(); box.active=false;
  await sync.poll(); box.active=true;
  await sync.disconnect(); await sync.poll();
  assert.ok(!status().connected && !box.data.account);
  box.data.account={...account,sub:'new'};
  const other=new Calendar(options);
  await other.poll();
  assert.equal(other.status('n').otherAccount,true);
  assert.equal(box.calls.length,1);
});
test('Validates dates and private events / 验证日期与个人日程',()=>{
  assert.throws(()=>schedule({...value,end:value.start}));
  assert.throws(()=>schedule({...value,start:'2026-02-30',end:'2026-03-03'}));
  assert.throws(()=>fromGoogle(event({organizer:{self:false}})));
  assert.throws(()=>fromGoogle(event({recurrence:['RRULE']})));
  assert.deepEqual(fromGoogle(event({start:{date:'2026-12-14'},end:{date:'2026-12-15'}})),{title:value.title,start:'2026-12-14',end:'2026-12-15'});
});
test('Desktop JSON, loopback state and PKCE exchange / 本机回调校验与授权交换',async()=>{
  assert.deepEqual(parseClient(JSON.stringify({installed:{...client,token_uri:'bad'}})),client);
  assert.throws(()=>parseClient(JSON.stringify({web:client})));
  let params;
  const open=async url=>{
    const google=new URL(url);
    assert.equal(google.origin,'https://accounts.google.com');
    params=google.searchParams;
    const reply=new URL(params.get('redirect_uri'));
    assert.equal(reply.hostname,'127.0.0.1');
    assert.equal((await fetch(reply)).status,400);
    reply.searchParams.set('code','testcode');
    reply.searchParams.set('state',params.get('state'));
    assert.equal((await fetch(reply)).status,200);
  };
  const fake=async(url,init)=>{
    if(url.includes('userinfo')) return Response.json({sub:account.sub,email:account.email});
    assert.equal(init.body.get('code'),'testcode');
    assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),params.get('code_challenge'));
    return Response.json({scope:SCOPE,refresh_token:'test',access_token:'access'});
  };
  assert.deepEqual(await connect(client,open,AbortSignal.timeout(5000),fake),account);
});
test('HTTP refresh, pagination, ETag and restricted primary calendar / 刷新、分页、版本与主日历范围',async()=>{
  let refresh=0, calls=0;
  const google=new GoogleCalendar(account,async(url,init)=>{
    if(url.includes('oauth2')) return Response.json({access_token:'access'+ ++refresh,expires_in:3600});
    assert.ok(url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events'));
    if(++calls===1) return Response.json({},{status:401});
    assert.equal(init.headers.Authorization,'Bearer access2');
    if (init.method==='PATCH') {
      assert.equal(init.headers['If-Match'],'"abc"');
      return Response.json(event());
    }
    return Response.json({items:[event()],...(!url.includes('pageToken=')&&{nextPageToken:'next'})});
  });
  assert.equal((await google.list(value.start,value.end)).length,2);
  await google.patch('event1',{summary:'New'},'"abc"');
  assert.equal(refresh,2);
});
