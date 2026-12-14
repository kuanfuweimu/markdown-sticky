import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const value = {title:'Review',start:'2026-12-14T02:00:00.000Z',end:'2026-12-14T03:00:00.000Z'};

async function fixture(t, initial) {
  const w = new JSDOM(fs.readFileSync('index.html','utf8'), { runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost' }).window;
  t.after(()=>w.close());
  w.HTMLDialogElement.prototype.showModal = function(){ this.open=true; };
  w.HTMLDialogElement.prototype.close = function(){ this.open=false; };
  w.Range.prototype.getClientRects=()=>[];
  w.Range.prototype.getBoundingClientRect=()=>({left:0,right:0,top:0,bottom:0,width:0,height:0});
  const $=id=>w.document.getElementById(id);
  const model={ state:initial, calls:[], saves:0 };
  w.notes={
    load:async()=>({id:'n',content:'# Review\n\nPrivate text',tone:0}),
    save:()=>{model.saves++;return {ok:true};},
    calendar:async(id,action,payload)=>{
      model.calls.push({id,action,payload});
      if(action==='save') model.state.link={value:payload.value,version:'saved'};
      if(action==='find') return {events:[{...value,id:'event1'}]};
      if(action==='link') model.state.link={value,version:'original'};
      return {state:structuredClone(model.state)};
    },
    onCalendar:fn=>{model.refresh=fn;},
    showSchedule:async()=>{model.opens=(model.opens||0)+1;},
  };
  w.eval(fs.readFileSync('dist/renderer.js','utf8'));
  await tick();
  $('calendarSettings').click(); await tick();
  assert.equal($('calendarDialog').open,true);
  return {w,$,model};
}
test('Calendar opens from note settings, toolbar and shortcut / 从设置、工具栏和快捷键打开日历',async t=>{
  const {$,w,model}=await fixture(t,{connected:true});
  assert.equal($('calView').hidden,false);
  $('calView').click(); await tick();
  assert.equal($('calendarDialog').open,false);
  $('scheduleOpen').click(); await tick();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'c',ctrlKey:true,altKey:true,bubbles:true}));
  await tick();
  assert.equal(model.opens,3);
});
test('Desktop setup and account connection / 桌面端连接入口',async t=>{
  const {$}=await fixture(t,{connected:false});
  assert.equal($('calImport').hidden,false);
  assert.equal($('calConnect').hidden,true);
  assert.equal($('calChoose').hidden,true);
  assert.equal($('calendarStrip').hidden,true);
});
test('Create all-day schedule, preserve Markdown, update from Google / 全天事件和回写不改正文',async t=>{
  const {$,model}=await fixture(t,{connected:true});
  $('calNew').click();
  assert.equal($('calName').value,'Review');
  $('calAll').click(); $('calStart').value='2026-12-31'; $('calEnd').value='2026-12-31';
  $('calSave').click(); await tick();
  assert.equal($('calendarDialog').open,false);
  const data=model.calls.find(c=>c.action==='save').payload;
  assert.equal(data.value.end,'2027-01-01');
  assert.ok(!JSON.stringify(data).includes('Private'));
  assert.equal($('calendarStrip').hidden,false);
  model.state.link={version:'changed',value}; await model.refresh();
  assert.match($('calendarWhen').textContent,/2026-12-14/);
  assert.equal(model.saves,0);
});
test('Link by date, preserve unsaved fields and show conflict / 按日期关联，保留编辑中内容并提示冲突',async t=>{
  const {$,w,model}=await fixture(t,{connected:true});
  $('calBrowse').click(); await tick();
  $('calResults').firstChild.click(); await tick();
  assert.equal(model.calls.find(c=>c.action==='link').payload.eventId,'event1');
  $('calendarStrip').click(); await tick();
  $('calName').value='Editing';
  $('calName').dispatchEvent(new w.Event('input',{bubbles:true}));
  model.state.link={version:'changed',value,conflict:{...value,title:'Updated'}};
  await model.refresh();
  assert.equal($('calName').value,'Editing');
  assert.match($('calNotice').textContent,/changed/);
  $('calCancel').click();await tick();
  assert.equal($('calConflict').hidden,false);
  assert.match($('calRemoteValue').textContent,/Updated/);
});
