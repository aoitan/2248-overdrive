const test=require('node:test');
const assert=require('node:assert/strict');
const {game}=require('./harness.cjs');

test('normal item hand and drop order are seeded',()=>{
 const first=game();
 first.run("startGame('normal','ITEM-SEED'); const firstItems=encode(normalItemsState());");
 const second=game();
 second.run("startGame('normal','ITEM-SEED');");
 assert.equal(second.run('encode(normalItemsState())'),first.run('firstItems'));
 const draws='encode([normalItemState.hand[0], ...Array.from({length:8},normalItemsDraw)])';
 first.run("normalItemsStep(normalItemState,'swapRng'); dealRandom(); rescueRandom()");
 const sequence=JSON.parse(first.run(draws));
 assert.deepEqual(sequence,JSON.parse(second.run(draws)));
 for(let i=0;i<sequence.length;i+=3){
  assert.deepEqual(sequence.slice(i,i+3).sort(),['defuse','swap','undo']);
 }
});

test('swap previews only in-bounds neighbours and cancellation preserves the random stream',()=>{
 const a=game();
 a.run("startGame('normal','TRY1');$('item-swap').click()");
 assert.equal(a.run('inputAllowed()'),false);
 assert.equal(a.els.itemConfirm.disabled,true);
 for(const [index,count] of [[0,3],[2,5],[6,8]]){
  a.els.grid.children[index].click();
  assert.equal(a.els.grid.children.filter(tile=>tile.className.includes(' reward-target')).length,count+1);
 }
 const rng=a.run('normalItemState.swapRng');
 a.els.itemCancel.click();
 assert.equal(a.run('normalItemState.swapRng'),rng);
 assert.equal(a.run('normalItemState.hand.join()'),'swap');
 assert.equal(a.run('inputAllowed()'),true);
});

test('an undo dropped by the current chain cannot undo that chain',async()=>{
 const a=game();
 a.run("startGame('normal','TRY1');normalItemState.deck=['undo'];board=Array(N).fill(4n);specials=Array(N).fill(null);energy=90;path=[0,1]");
 await a.run('commit()');
 assert.equal(a.els.undo.disabled,true);
 assert.equal(a.run('normalItemsUndo()'),false);
 assert.equal(a.run('run.moves'),1);
});

test('a full hand keeps its pending drop across reload and resolves only once',async()=>{
 const a=game();
 a.run("startGame('normal','TRY1');normalItemState.hand=['swap','undo'];normalItemState.deck=['defuse'];board=Array(N).fill(4n);specials=Array(N).fill(null);energy=90;path=[0,1]");
 await a.run('commit()');
 const b=game(a.data);
 assert.equal(b.els.itemDialog.open,true);
 assert.equal(b.run('inputAllowed()'),false);
 assert.equal(b.els.itemDialogText.textContent,'入手候補：導火線カット\n手持ち：入れ替え・ひとつ戻す');
 assert.deepEqual(Array.from(b.els.itemDialogActions.children).map(button=>button.textContent),[
  '入れ替えを手放す\n交換後　導火線カット・ひとつ戻す',
  'ひとつ戻すを手放す\n交換後　入れ替え・導火線カット',
  '見送る'
 ]);
 b.els.itemDialogActions.children[0].click();
 assert.equal(b.run('normalItemState.hand.join()'),'defuse,undo');
 assert.equal(b.run('inputAllowed()'),true);
 assert.equal(game(b.data).els.itemDialog.open,false);
 a.els.itemDialogActions.children.at(-1).click();
 assert.equal(a.run('normalItemState.hand.join()'),'swap,undo');
 a.els.undo.click();
 assert.equal(a.run('normalItemState.hand.join()'),'swap');
 assert.equal(a.run('normalItemState.deck.join()'),'defuse');
 assert.equal(a.run('energy'),90);
});

test('full hand drop choices skip same-kind and duplicate discard options',()=>{
 const a=game();
 a.run("startGame('normal','CHOICES');normalItemState.hand=['swap','swap'];normalItemState.pendingDrop='swap';render()");
 assert.equal(a.els.itemDialogText.textContent,'入手候補：入れ替え\n手持ち：入れ替え ×2');
 assert.deepEqual(Array.from(a.els.itemDialogActions.children).map(button=>button.textContent),['見送る']);
 a.els.itemDialogActions.children[0].click();
 a.run("normalItemState.hand=['swap','swap'];normalItemState.pendingDrop='defuse';render()");
 assert.deepEqual(Array.from(a.els.itemDialogActions.children).map(button=>button.textContent),[
  '入れ替えを手放す\n交換後　入れ替え・導火線カット',
  '見送る'
 ]);
 a.els.itemDialogActions.children[0].click();
 assert.equal(a.run('normalItemState.hand.join()'),'defuse,swap');
 assert.equal(a.run('normalItemState.pendingDrop'),null);
});

test('repeated full hand exchanges use the displayed resulting hand once',()=>{
 const a=game();
 a.run("startGame('normal','REPEAT');normalItemState.hand=['swap','undo'];normalItemState.pendingDrop='defuse';render()");
 assert.deepEqual(Array.from(a.els.itemDialogActions.children).map(button=>button.textContent),[
  '入れ替えを手放す\n交換後　導火線カット・ひとつ戻す',
  'ひとつ戻すを手放す\n交換後　入れ替え・導火線カット',
  '見送る'
 ]);
 a.els.itemDialogActions.children[1].click();
 assert.equal(a.run('normalItemState.hand.join()'),'swap,defuse');
 assert.equal(a.run('normalItemState.pendingDrop'),null);
 a.run("normalItemState.pendingDrop='defuse';render()");
 assert.deepEqual(Array.from(a.els.itemDialogActions.children).map(button=>button.textContent),[
  '入れ替えを手放す\n交換後　導火線カット ×2',
  '見送る'
 ]);
 a.els.itemDialogActions.children[0].click();
 assert.equal(a.run('normalItemState.hand.join()'),'defuse,defuse');
 assert.equal(a.run('normalItemState.pendingDrop'),null);
});

test('swap chooses a seeded eight-neighbour and keeps item undo separate',async()=>{
 const a=game();
 a.run("startGame('normal','SWAP'); board=Array(N).fill(2n); specials=Array(N).fill(null); board[0]=4n; normalItemState.hand=['swap']; render(); const beforeSwap=normalItemState.swapRng; const choices=normalItemsNeighbors8(0); const next=(Math.imul(beforeSwap,1664525)+1013904223)>>>0; const expected=choices[Math.floor(next/4294967296*choices.length)]; normalItemsStart('swap'); normalItemsTargetTap(0); normalItemsConfirm();");
 assert.equal(a.run('board[expected]'),4n);
 assert.equal(a.run('board[0]'),2n);
 assert.equal(a.run('normalItemState.hand.length'),0);
 assert.equal(a.run('previous.itemAction'),true);
 assert.equal(a.run("$('undo').disabled"),true);
});

test('item use can be undone by consuming a pre-existing undo item',()=>{
 const a=game();
 a.run("startGame('normal','ITEM-UNDO'); board=Array(N).fill(2n); specials=Array(N).fill(null); board[0]=4n; normalItemState.hand=['swap','undo']; render(); normalItemsStart('swap'); normalItemsTargetTap(0); normalItemsConfirm(); const usedSwapRng=normalItemState.swapRng; $('undo').click();");
 const expected=Array(35).fill('2');expected[0]='4';
 assert.deepEqual(JSON.parse(a.run('encode({board,specials})')).board,expected);
 assert.equal(a.run('normalItemState.hand.length'),0);
 assert.equal(a.run('normalItemState.swapRng'),a.run('usedSwapRng'));
});

test('normal chain undo consumes the undo item and an overdrive grants one item',async()=>{
 const a=game();
 a.run("startGame('normal','MOVE-UNDO'); board=Array(N).fill(2n); specials=Array(N).fill(null); normalItemState.hand=['undo']; energy=95; path=[0,1]; render();");
 await a.run('commit()');
 assert.equal(a.run('fever'),5);
 assert.equal(a.run('normalItemState.hand.length'),2);
 // The newly dropped item cannot be used to undo the move that earned it.
 assert.equal(a.run("$('undo').disabled"),false);
 a.run("$('undo').click()");
 assert.equal(a.run('run.moves'),0);
 assert.equal(a.run('normalItemState.hand.length'),0);
});

test('defuse clears only the bomb marker',()=>{
 const a=game();
 a.run("startGame('normal','DEFUSE'); board=Array(N).fill(2n); specials=Array(N).fill(null); specials[6]='bomb'; normalItemState.hand=['defuse']; render(); normalItemsStart('defuse'); normalItemsTargetTap(6); normalItemsConfirm();");
 assert.equal(a.run('specials[6]'),null);
 assert.equal(a.run('board[6]'),2n);
 assert.equal(a.run('normalItemState.hand.length'),0);
});

test('legacy normal save receives its opening item',()=>{
 const legacy={board:Array(35).fill(4),specials:Array(35).fill(null),score:12345,best:50000,energy:25,fever:0};
 const a=game({'overdrive2248-v1':JSON.stringify(legacy)});
 assert.equal(a.run('run.seed'),'LEGACY');
 assert.equal(a.run('normalItemState.hand.length'),1);
});
