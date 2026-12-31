import test from 'node:test';
import assert from 'node:assert/strict';
import { makeIndex, lookup } from '../src/search-index.js';
import { searchRows } from '../library.cjs';

test('global search follows long renamed parents, distinguishes identical names and ranks the matching path', () => {
  const parent = '目录'.repeat(55) + '项目';
  const source = [
    {id:'root',title:'目录',searchText:'# ' + parent},
    {id:'page',content:'# Research\n\n- [ ] 校对'},
    {id:'sticky',content:'# Research\n\nfield notes'},
    {id:'copy',conflictOf:'page',content:'# Research\n\nsole old phrase',updated:101}
  ];
  const board = {id:'b',name:'Editorial',columns:[{name:'Drafts',id:'d',cardIds:['page']}]};
  const data = {items:{root:{isPage:true},page:{isPage:true,parentId:'root',boardId:'b'}}, boards:{b:board}};
  const build = () => makeIndex({notes:searchRows(source,data),boards:[board]});
  const index = build();
  assert.equal(lookup(index,'Research').length,2);
  assert.equal(lookup(index,'Sticky research')[0].paths[0].path,'Sticky / Research');
  const first = lookup(index,'项目 校对')[0];
  assert.equal(first.paths[0].path,'Notes / '+parent+' / Research');
  assert.equal(first.paths.length,2);
  assert.equal(lookup(index,'Boards/Editorial/Drafts/Research')[0].paths[0].boardId,'b');
  assert.equal(lookup(index,'ＤＲＡＦＴＳ Research')[0].paths[0].path,'Boards / Editorial / Drafts / Research');
  assert.equal(lookup(index,'Editorial old phrase')[0].version.id,'copy');
  source[0].searchText = '# Changed';
  assert.equal(lookup(build(),'项目 校对').length,0);
  assert.equal(lookup(build(),'Changed 校对')[0].paths[0].noteId,'page');
});

test('archived items retain the group from which they were removed', () => {
  const index = makeIndex({notes:[{id:'x',title:'Memo',archived:true}],
    items:{x:{boardId:'b',props:{state:'done'}}},
    boards:[{id:'b',name:'Writing',groupBy:'state',columns:[{id:'new',name:'New'},{id:'done',name:'Complete'}]}]});
  const p = lookup(index,'Memo')[0].paths[0];
  assert.equal(p.archive,true);
  assert.equal(p.path,'Archive / Boards / Writing / Complete / Memo');
});

test('Refer paths retain the containing board hierarchy, column and card identity', () => {
  const index = makeIndex({notes:[],boards:[],referBoards:[
    {id:'parent',name:'Library'},
    {id:'sub',name:'Visual',parentId:'parent',cards:{
      c:{id:'c',type:'column',title:'Ideas'},
      a:{id:'a',type:'todo',columnId:'c',title:'List',items:[{text:'Sketch'}]}
    }}
  ]});
  assert.deepEqual(lookup(index,'Library sketch')[0].paths[0],
    {path:'Refer / Library / Visual / Ideas / List',referId:'sub',cardId:'a'});
});
