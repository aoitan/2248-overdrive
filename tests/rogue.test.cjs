const assert=require('node:assert/strict');const {test}=require('node:test');const {game}=require('./harness.cjs');const g=game();
g.run("startGame('rogue','DECK-SEED')");assert.equal(g.run('run.rogue.deck.length'),12);assert.equal(g.run('run.rogue.bombRate'),8);assert.equal(g.run('board.length'),35);assert.equal(g.run('run.rogue.pile.length'),1);g.run('validateRogue(run.rogue)');
const first=g.run('encode({board,specials,rogue:run.rogue,rngDeal})');g.run("startGame('rogue','DECK-SEED')");assert.equal(g.run('encode({board,specials,rogue:run.rogue,rngDeal})'),first);
g.run('run.rogue.pile=[];const cycle=Array.from({length:12},rogueDraw)');assert.equal(g.run('cycle.filter(t=>t.value===2n).length'),5);assert.equal(g.run('cycle.filter(t=>t.value===4n).length'),4);assert.equal(g.run('cycle.filter(t=>t.value===8n).length'),3);
g.run('run.rogue.bombRate=0;run.rogue.pile=[];const clean=Array.from({length:120},rogueDraw)');assert.equal(g.run('clean.every(t=>t.type===null)'),true);
g.run('run.rogue.deck.push({id:run.rogue.nextId++,exp:1,type:"rainbow"});run.rogue.pile=[];const rainbowCycle=Array.from({length:13},rogueDraw)');assert.equal(g.run('rainbowCycle.filter(t=>t.type==="rainbow").length'),1);
g.run('rogueAfterMove(128n)');assert.equal(g.run('run.rogue.phase'),'reward');assert.equal(g.run('new Set(run.rogue.offers).size'),3);assert.equal(g.run('inputAllowed()'),false);const before=g.run('encode(board)');g.run("run.rogue.offers=['double'];const target=run.rogue.deck.find(c=>c.exp===2);chooseReward('double',target.id)");assert.equal(g.run('run.rogue.stage'),2);assert.equal(g.run('run.rogue.hands'),12);assert.equal(g.run('run.rogue.phase'),'play');assert.equal(g.run('encode(board)'),before);assert.equal(g.run('run.rogue.pile.length'),0);assert.equal(g.run('run.rogue.deck.filter(c=>c.exp===3).length'),4);
g.run("run.rogue.phase='reward';run.rogue.offers=['remove'];chooseReward('remove',run.rogue.deck[0].id)");assert.equal(g.run('run.rogue.deck.length'),12);assert.equal(g.run('run.rogue.bombRate'),0);
g.run("run.rogue.phase='reward';run.rogue.offers=['halfAll'];chooseReward('halfAll')");assert.equal(g.run('run.rogue.deck.every(c=>c.exp>=1)'),true);
g.run("run.rogue.phase='reward';run.rogue.offers=['bombUp'];chooseReward('bombUp')");assert.equal(g.run('run.rogue.bombRate'),4);
// Reward choices and deck position survive reload; normal mode is separately preserved.
g.run("run.rogue.phase='reward';run.rogue.offers=['rainbow','double','bombDown'];save()");const saved=g.run('encode(run.rogue)');const reloaded=game(g.data);assert.equal(reloaded.run('encode(run.rogue)'),saved);reloaded.run("startGame('normal','NORMAL');$('modeButton').onclick();$('resumeRogue').onclick()");assert.equal(reloaded.run('run.mode'),'rogue');assert.equal(reloaded.run('encode(run.rogue)'),saved);
// Budget failure, last-hand success, final clear, and persistence during settling.
const f=game();f.run("startGame('rogue','FAIL');run.rogue.hands=1;rogueAfterMove(2n);settleRun()");assert.equal(f.run('run.status'),'abandoned');assert.equal(f.run('records.at(-1).mode'),'rogue');assert.equal(f.run('cleanRecord(records.at(-1))!==null'),true);
const w=game();w.run("startGame('rogue','WIN');run.rogue.stage=10;run.rogue.hands=1;rogueAfterMove(rogueGoal());save()");const resumed=game(w.data);assert.equal(resumed.run('run.status'),'complete');assert.equal(resumed.run('records.at(-1).mode'),'rogue');
console.log('PASS: deck cycles/weights, isolated bombs/rainbows, seed replay, 3-choice upgrades, exact edits, rewards/reload/resume, 12-hand failure and 10-stage clear');

test('tile erasure participates in the rare reward draw',()=>{
 const a=game();
 a.run("startGame('rogue','RARE')");
 assert.equal(a.run("rewardRanks.find(rank=>rank.kinds.includes('eraseTile')).label"),'レア');
 assert.equal(a.run("Array.from({length:100},makeRewards).some(offers=>offers.includes('eraseTile'))"),true);
});

test('target selection highlights matching tiles and cancels to the same saved rewards',()=>{
 const a=game();
 a.run(`startGame('rogue','TARGETS');
  board=Array(N).fill(2n);specials=Array(N).fill(null);
  board[0]=4n;board[1]=4n;specials[1]='bomb';board[2]=4n;specials[2]='rainbow';
  run.rogue.phase='reward';run.rogue.offers=['double2','defuse','eraseTile'];
  showRewards();save();`);
 const rewardButton=a.els.rewardChoices.children[0].children.at(-1);
 const before=a.run('encode({board,specials,rogue:run.rogue,rngDeal,rngRescue})');
 rewardButton.onclick();
 assert.equal(a.els.rewardDialog.open,false);
 assert.equal(a.els.rewardTargetConfirm.disabled,true);
 assert.equal(a.run('inputAllowed()'),false);
 a.run('selectTap(1)');
 assert.equal(a.run('path.length'),0);
 a.els.grid.children[0].onclick();
 assert.equal(a.els.rewardTargetConfirm.disabled,false);
 assert.deepEqual(a.els.grid.children.slice(0,3).map(tile=>tile.getAttribute('aria-pressed')),['true','true','false']);
 a.els.rewardTargetCancel.onclick();
 assert.equal(a.els.rewardDialog.open,true);
 assert.equal(a.run('encode({board,specials,rogue:run.rogue,rngDeal,rngRescue})'),before);
 assert.deepEqual(a.els.grid.children.slice(0,3).map(tile=>tile.getAttribute('aria-pressed')),['false','false','false']);

 a.els.rewardChoices.children[0].children.at(-1).onclick();
 assert.equal(a.els.rewardTargetConfirm.disabled,true);
 a.els.grid.children[0].onclick();
 a.run("startGame('normal','OTHER-MODE');$('modeButton').onclick();$('resumeRogue').onclick()");
 assert.equal(a.els.rewardDialog.open,true);
 assert.equal(a.run('encode({board,specials,rogue:run.rogue,rngDeal,rngRescue})'),before);
 assert.deepEqual(a.els.grid.children.slice(0,3).map(tile=>tile.getAttribute('aria-pressed')),['false','false','false']);

 a.els.rewardChoices.children[0].children.at(-1).onclick();
 const absent=a.els.rewardTargetAbsentValues.children.find(button=>button.textContent==='8');
 assert.ok(absent);
 absent.onclick();
 assert.equal(absent.getAttribute('aria-pressed'),'true');
 const boardBefore=a.run('encode({board,specials})');
 a.els.rewardTargetConfirm.onclick();
 assert.equal(a.run('run.rogue.deck.filter(c=>c.exp===4).length'),2);
 assert.equal(a.run('encode({board,specials})'),boardBefore);
 assert.equal(a.els.rewardTargetPanel.hidden,true);
 assert.equal(a.run('inputAllowed()'),true);
});

for(const [label,index,type] of [['maximum tile with a bomb',15,'bomb'],['rainbow',15,'rainbow'],['first cell',0,null]]){
 test(`tile erasure removes ${label} and refills only its column`,()=>{
  const a=game();
  a.run(`startGame('rogue','ERASURE');
   board=Array(N).fill(2n);specials=Array(N).fill(null);
   board[${index}]=1024n;specials[${index}]=${JSON.stringify(type)};
   if(${index}!==0){board[0]=4n;specials[0]='rainbow';board[5]=8n;specials[5]='bomb';board[10]=16n;}
   board[${index}+1]=32n;specials[${index}+1]='bomb';
   score=90n;energy=70;fever=2;run.moves=5;
   run.rogue.phase='reward';run.rogue.hands=7;run.rogue.offers=['eraseTile'];
   run.rogue.pile=[run.rogue.deck.find(c=>c.exp===3).id];run.rogue.bombRate=0;
   const beforeErasure=encode({board,specials});`);
  for(const invalid of ['undefined','null','-1','N','1.5']){
   assert.equal(a.run(`chooseReward('eraseTile',${invalid})`),false);
  }
  assert.equal(a.run(`chooseReward('eraseTile',${index})`),true);
  const expected=JSON.parse(a.run('beforeErasure'));
  for(let i=index;i>0;i-=5){expected.board[i]=expected.board[i-5];expected.specials[i]=expected.specials[i-5];}
  expected.board[0]='8';expected.specials[0]=null;
  assert.deepEqual(JSON.parse(a.run('encode({board,specials})')),expected);
  assert.equal(a.run('encode({score,energy,fever,moves:run.moves,actions:run.actions})'),'{"score":"90","energy":70,"fever":2,"moves":5,"actions":[]}');
  assert.equal(a.run('run.rogue.stage'),2);
  assert.equal(a.run('run.rogue.hands'),12);
  assert.equal(a.run('run.rogue.pile.length'),0);
  assert.equal(game(a.data).run('encode({board,specials})'),a.run('encode({board,specials})'));
 });
}

test('tile erasure saves the usual rescue when it removes the only playable tile',()=>{
 const a=game();
 a.run(`startGame('rogue','ERASURE-RESCUE');
  board=Array.from({length:N},(_,i)=>1n<<BigInt(8+i*4));
  specials=Array(N).fill(null);specials[0]='rainbow';board[1]=8n;
  run.rogue.phase='reward';run.rogue.offers=['eraseTile'];
  run.rogue.pile=[run.rogue.deck[0].id];run.rogue.bombRate=0;
  const beforeRescue=rngRescue;`);
 assert.equal(a.run('validPath([1,0])'),true);
 assert.equal(a.run("chooseReward('eraseTile',0)"),true);
 assert.equal(a.run('rngRescue!==beforeRescue'),true);
 assert.equal(a.run('findHint().length>=2'),true);
 assert.equal(game(a.data).run('encode({board,specials,rngRescue})'),a.run('encode({board,specials,rngRescue})'));
});

(async()=>{
const a=game();a.run("startGame('rogue','MID-ANIMATION');board=Array(N).fill(2n);specials=Array(N).fill(null);path=[0,1];render();const beforeMove=encode(snapshot());let release;let firstAnimation=true;animateTile=()=>{if(firstAnimation){firstAnimation=false;return new Promise(r=>release=r)}return Promise.resolve()};");const moving=a.run('commit()');a.run('save()');const persisted=JSON.parse(a.data['overdrive2248-state-v2']).current;const prior=JSON.parse(a.run('beforeMove'));assert.deepEqual(persisted.run.rogue,prior.run.rogue);assert.equal(persisted.run.moves,prior.run.moves);assert.deepEqual(persisted.board,prior.board);a.run('release()');await moving;assert.equal(a.run('run.rogue.hands'),11);assert.equal(a.run('busy'),false);console.log('PASS: saving during merge retains an atomic board/deck/hand checkpoint');
})().catch(e=>{console.error(e);process.exitCode=1});
