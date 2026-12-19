import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { Calendar } from '../calendar.cjs';
import { GoogleCalendar } from '../google-calendar.cjs';
import { segments, dayKey, rangeOf, atDay, offset, monday } from '../src/schedule-layout.js';

const day='2026-12-14';
const timed=(start,end,id='x')=>({id,title:'Review',start:new Date(day+'T'+start).toISOString(),end:new Date(day+'T'+end).toISOString()});
test('Day, three days and Monday weeks handle year boundaries / 跨年日历范围',()=>{
  assert.equal(monday('2027-01-03'),'2026-12-28');
  assert.equal(rangeOf('2027-01-01',7).days.at(-1),'2027-01-03');
  for(const n of [1,3,7]){
    const range=rangeOf(day,n);
    assert.equal(range.days.length,n);
    assert.equal(dayKey(new Date(range.end)),offset(day,n));
  }
});
test('Overlaps share lanes and adjacent events reuse them / 时间重叠分栏和相邻复用',()=>{
  const {timed:items}=segments([timed('09:00','11:00'),timed('10:30','11:00'),timed('09:30','10:30'),timed('11:00','11:08')],day);
  assert.deepEqual(items.map(e=>[e.lane,e.columns]),[[0,2],[1,2],[1,2],[0,1]]);
  assert.equal(items[3].bottom-items[3].y,22);
});
test('Midnight clipping and exclusive all-day ends / 午夜切分及全天结束日',()=>{
  const overnight={...timed('23:30','23:59'),end:new Date('2026-12-15T01:00').toISOString()};
  const all={id:'d',start:day,end:'2026-12-15'};
  const events=[overnight,all];
  assert.equal(segments(events,day).timed[0].bottom,1440);
  assert.equal(segments(events,day).all.length,1);
  const tomorrow=segments(events,'2026-12-15');
  assert.equal(tomorrow.all.length,0);
  assert.equal(tomorrow.timed[0].label,'00:00 – 01:00');
  assert.equal(segments([{...overnight,end:atDay('2026-12-15').toISOString()}],'2026-12-15').timed.length,0);
});
function fixture(list, extra = {}) {
  const account={sub:'owner'};
  const data={account,links:{n:{owner:account.sub,eventId:'linked'},foreign:{owner:'else',eventId:'guest'}}};
  return new Calendar({storage:{read:()=>data},active:()=>true,changed:()=>{},google:()=>({list,...extra})});
}
test('Overview includes view-only events, returns description, hides attendees, checks links and range / 查看日程正文、隐藏参与者并限制范围',async()=>{
  const event={summary:'Demo',start:{date:day},end:{date:'2026-12-15'},description:'Meeting agenda'};
  const cal=fixture(async(a,b,overview)=>{
    assert.equal(overview,true);
    return [
      {...event,id:'linked',etag:'"1"',organizer:{self:true},eventType:'default'},
      {...event,id:'guest',attendees:[{email:'hidden'}],organizer:{self:false},locked:true},
      {...event,id:'repeat',recurringEventId:'repeating'},
      {...event,id:'gone',status:'cancelled'}, {id:'broken'},
    ];
  });
  const {start,end}=rangeOf(day,7);
  const items=await cal.overview(start,end);
  assert.deepEqual(items.map(e=>e.linked),[true,false,false]);
  assert.equal(items[0].description,'Meeting agenda');
  assert.equal(items[0].editable,true);
  assert.equal(items[1].editable,false);
  assert.equal('href' in items[0],false);
  assert.ok(!JSON.stringify(items).includes('hidden'));
  await assert.rejects(cal.overview(start,'2027-01-01T00:00:00Z'),/week/);
});
test('Calendar.updateEventContent syncs description back to Google Calendar and retries on 412 / 日程正文回写 Google 日历及 412 重试',async()=>{
  const calls=[];
  const cal=fixture(async()=>[],{
    updateDescription:async(id,description,etag)=>{
      calls.push({id,description,etag});
      if(calls.length===1){const err=new Error('stale');err.status=412;throw err;}
      return {id,description,etag:'"2"'};
    },
  });
  const res=await cal.updateEventContent('ev-1','Prepare deck\nConfirm venue','"1"');
  assert.equal(res.description,'Prepare deck\nConfirm venue');
  assert.equal(res.etag,'"2"');
  assert.deepEqual(calls,[
    {id:'ev-1',description:'Prepare deck\nConfirm venue',etag:'"1"'},
    {id:'ev-1',description:'Prepare deck\nConfirm venue',etag:null},
  ]);
  await assert.rejects(cal.updateEventContent('ev-1','x'.repeat(8001)),/8,000/);
});
test('Account switch invalidates an in-flight query / 切换账号时丢弃旧结果', async()=>{
  let finish;
  const cal=fixture(()=>new Promise(resolve=>{finish=resolve;}));
  const {start,end}=rangeOf(day,1);
  const loading=cal.overview(start,end);
  cal.data.account={sub:'other'};
  finish([]);
  await assert.rejects(loading,/changed/);
});
test('Only overview requests expand beyond default event types / 仅浏览视图包含其他日程类型',async()=>{
  const api=new GoogleCalendar({});
  api.call=async(path,params)=>{
    assert.equal(params.singleEvents,'true');
    if(params.eventTypes) assert.equal(params.eventTypes,'default');
    else assert.equal(params.fields,'nextPageToken,items(id,etag,status,summary,description,start,end,organizer(self),locked,eventType)');
    return {items:[params.eventTypes||'all']};
  };
  assert.deepEqual(await api.list('a','b'),['default']);
  assert.deepEqual(await api.list('a','b',true),['all']);
});
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
function windowFixture(t,api) {
  const w=new JSDOM(fs.readFileSync('schedule.html','utf8'),{runScripts:'outside-only',pretendToBeVisual:true,url:'https://example.test/?theme=dark'}).window;
  t.after(()=>w.close());
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.schedule={onChange:()=>()=>{},...api};
  w.eval(fs.readFileSync('dist/schedule.js','utf8'));
  return w.document;
}
test('Schedule shows events safely, edits content back to Google Calendar, filters, navigates and opens linked notes / 安全显示、编辑日程正文回写、筛选、切换视图与打开便签',async t=>{
  let opened;
  const saved=[];
  const d=windowFixture(t,{range:async start=>{
    const key=dayKey(new Date(start));
    return {events:[
      {id:'one',title:'<b>text</b>',start:key,end:offset(key,1),linked:true,description:'Initial agenda',editable:true},
      {id:'two',title:'Other',start:new Date(key+'T09:00').toISOString(),end:new Date(key+'T09:30').toISOString(),description:'Read-only details',editable:false},
    ]};
  },note:async id=>{opened=id;return {ok:true};},saveContent:async(id,content)=>{saved.push({id,content});return {ok:true,description:content};}});
  await tick();
  assert.equal(d.documentElement.dataset.theme,'dark');
  assert.equal(d.querySelector('#google'),null);
  assert.equal(d.querySelectorAll('.column').length,7);
  assert.equal(d.querySelectorAll('.event').length,2);
  assert.equal(d.querySelectorAll('#mini button').length,42);
  assert.equal(d.querySelector('.event').textContent,'<b>text</b>');
  assert.ok(!d.querySelector('.event b'));
  // Open read-only event first
  d.querySelectorAll('.event')[1].click();
  assert.equal(d.querySelector('#eventContent').value,'Read-only details');
  assert.equal(d.querySelector('#eventContent').disabled,true);
  assert.equal(d.querySelector('#saveContent').hidden,true);
  d.querySelector('#dismiss').click();
  // Filter to linked and edit event content
  d.querySelector('#linked').click();
  assert.equal(d.querySelectorAll('.event').length,1);
  d.querySelector('.event').click();
  assert.equal(d.querySelector('#eventContent').value,'Initial agenda');
  assert.equal(d.querySelector('#eventContent').disabled,false);
  assert.equal(d.querySelector('#saveContent').hidden,false);
  d.querySelector('#eventContent').value='Updated plan\nStep 2';
  d.querySelector('#saveContent').click();await tick();
  assert.deepEqual(saved,[{id:'one',content:'Updated plan\nStep 2'}]);
  assert.match(d.querySelector('#detailMessage').textContent,/Synced to Google Calendar/);
  d.querySelector('#note').click();await tick();
  assert.equal(opened,'one');
  for(const n of [3,1,7]){
    d.querySelector('[data-days="'+n+'"]').click();await tick();
    assert.equal(d.querySelectorAll('.column').length,n);
  }
  d.querySelector('#next').click();await tick();
  assert.equal(d.querySelector('#now'),null);
  d.querySelector('#today').click();await tick();
  assert.ok(d.querySelector('#now'));
});
test('Late network results never replace the selected date / 过期结果不会覆盖当前日期',async t=>{
  const requests=[];
  const d=windowFixture(t,{range:()=>new Promise(resolve=>requests.push(resolve))});
  d.querySelector('#next').click();
  requests[1]({events:[]}); await tick();
  requests[0]({error:'stale'}); await tick();
  assert.equal(d.querySelector('#message').hidden,true);
  d.querySelector('#reload').click();
  requests[2]({error:'offline'});await tick();
  assert.match(d.querySelector('#message').textContent,/offline/);
});
