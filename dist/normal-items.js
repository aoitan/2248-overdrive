'use strict';

// Normal-mode utility items share a small, seeded deck.  This file is loaded
// before competition.js so snapshots and the initial restore include the item
// state without changing rogue or timed modes.
const NORMAL_ITEM_KINDS=['swap','defuse','undo'];
const NORMAL_ITEM_LABELS={swap:'入れ替え',defuse:'導火線カット',undo:'ひとつ戻す'};
let normalItemState=null;


$('item-swap').onclick=()=>normalItemsStart('swap');
$('item-defuse').onclick=()=>normalItemsStart('defuse');
$('itemCancel').onclick=normalItemsCancelTarget;
$('itemConfirm').onclick=normalItemsConfirm;
$('itemDialog').addEventListener('cancel',event=>event.preventDefault());

function normalItemsClone(value){
 return value?JSON.parse(JSON.stringify(value)):null;
}
function normalItemsStep(state,key){
 state[key]=(Math.imul(state[key],1664525)+1013904223)>>>0;
 return state[key]/4294967296;
}
function normalItemsBlank(seed){
 return {seed:String(seed||''),dropRng:seedHash('items-drop:'+String(seed||'')),swapRng:seedHash('items-swap:'+String(seed||'')),deck:[],hand:[],pendingDrop:null,target:null};
}
function normalItemsShuffle(){
 if(!normalItemState)return;
 normalItemState.deck=NORMAL_ITEM_KINDS.slice();
 for(let i=normalItemState.deck.length-1;i>0;i--){
  const j=Math.floor(normalItemsStep(normalItemState,'dropRng')*(i+1));
  [normalItemState.deck[i],normalItemState.deck[j]]=[normalItemState.deck[j],normalItemState.deck[i]];
 }
}
function normalItemsDraw(){
 if(!normalItemState)return null;
 if(!normalItemState.deck.length)normalItemsShuffle();
 return normalItemState.deck.pop();
}
function normalItemsFresh(){
 if(run.mode!=='normal'){normalItemState=null;return;}
 normalItemState=normalItemsBlank(run.seed);
 normalItemState.hand.push(normalItemsDraw());
}
function normalItemsState(){
 return run.mode==='normal'&&normalItemState?normalItemsClone(normalItemState):null;
}
function normalItemsRestore(saved){
 if(run.mode!=='normal'){normalItemState=null;return;}
 const seed=run.seed||'';
 const fallback=normalItemsBlank(seed);
 if(saved&&saved.seed===seed&&Array.isArray(saved.hand)&&Array.isArray(saved.deck)){
  normalItemState={...fallback,...normalItemsClone(saved),target:null};
  normalItemState.hand=normalItemState.hand.filter(kind=>NORMAL_ITEM_KINDS.includes(kind)).slice(0,2);
  normalItemState.deck=normalItemState.deck.filter(kind=>NORMAL_ITEM_KINDS.includes(kind));
  normalItemState.pendingDrop=NORMAL_ITEM_KINDS.includes(normalItemState.pendingDrop)?normalItemState.pendingDrop:null;
  if(!Number.isInteger(normalItemState.dropRng))normalItemState.dropRng=fallback.dropRng;
  if(!Number.isInteger(normalItemState.swapRng))normalItemState.swapRng=fallback.swapRng;
  return;
 }
 // v1 and early v2 saves have no item state.  Give them the same one-item
 // opening hand that a fresh normal run receives, while preserving the board.
 normalItemState=fallback;
 normalItemState.hand.push(normalItemsDraw());
}
function normalItemsInputAllowed(){
 return run.mode!=='normal'||!normalItemState||(!normalItemState.target&&!normalItemState.pendingDrop);
}
function normalItemsTargeting(){return run.mode==='normal'&&Boolean(normalItemState?.target);}
function normalItemsNeighbors8(index){
 const row=Math.floor(index/COLS),col=index%COLS,found=[];
 for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++){
  if(!dr&&!dc)continue;
  const r=row+dr,c=col+dc;
  if(r>=0&&r<ROWS&&c>=0&&c<COLS)found.push(r*COLS+c);
 }
 return found;
}
function normalItemsTargetClass(index){
 if(!normalItemsTargeting())return '';
 const target=normalItemState.target;
 if(target.kind==='defuse'){
  if(specials[index]!=='bomb')return '';
  return index===target.source?' reward-target-selected':' reward-target';
 }
 if(target.kind==='swap'){
  if(target.source===null)return ' reward-target';
  if(index===target.source)return ' reward-target-selected';
  return normalItemsNeighbors8(target.source).includes(index)?' reward-target':'';
 }
 return '';
}
function normalItemsHandLabel(hand){
 const counts=new Map();
 for(const kind of hand)counts.set(kind,(counts.get(kind)||0)+1);
 return NORMAL_ITEM_KINDS.filter(kind=>counts.has(kind)).map(kind=>{
  const count=counts.get(kind);
  return count>1?`${NORMAL_ITEM_LABELS[kind]} ×${count}`:NORMAL_ITEM_LABELS[kind];
 }).join('・')||'なし';
}
function normalItemsDropChoices(){
 if(!normalItemState?.pendingDrop)return [];
 const dropped=normalItemState.pendingDrop;
 const seen=new Set();
 const choices=[];
 for(let index=0;index<normalItemState.hand.length;index++){
  const discard=normalItemState.hand[index];
  if(discard===dropped||seen.has(discard))continue;
  seen.add(discard);
  const after=normalItemState.hand.slice();
  after[index]=dropped;
  choices.push({discard,after});
 }
 return choices;
}
function normalItemsShowDrop(){
 const kind=normalItemState.pendingDrop;
 $('itemDialogText').textContent=`入手候補：${NORMAL_ITEM_LABELS[kind]}\n手持ち：${normalItemsHandLabel(normalItemState.hand)}`;
 const actions=$('itemDialogActions');
 actions.replaceChildren();
 for(const choice of normalItemsDropChoices()){
  const button=document.createElement('button');
  button.textContent=`${NORMAL_ITEM_LABELS[choice.discard]}を手放す\n交換後　${normalItemsHandLabel(choice.after)}`;
  button.onclick=()=>normalItemsReplace(choice.discard);
  actions.append(button);
 }
 const discard=document.createElement('button');
 discard.textContent='見送る';
 discard.onclick=normalItemsDiscard;
 actions.append(discard);
 $('itemDialog').showModal();
}
function normalItemsRender(){
 const active=run.mode==='normal'&&Boolean(normalItemState);
 $('itemPanel').hidden=!active;
 if(!active)return;
 const target=normalItemState.target;
 $('itemButtons').hidden=Boolean(target);
 $('itemActions').hidden=!target;
 for(const kind of NORMAL_ITEM_KINDS){
  const button=$(kind==='undo'?'undo':'item-'+kind);
  const count=normalItemState.hand.filter(item=>item===kind).length;
  button.disabled=busy||!normalItemsInputAllowed()||count===0||
   (kind==='undo'&&!previous?.normalItems?.hand.includes('undo'))||
   (kind==='defuse'&&!specials.includes('bomb'));
  button.textContent=`${NORMAL_ITEM_LABELS[kind]} ×${count}`;
 }
 if(normalItemState.pendingDrop&&!busy&&!$('itemDialog').open)normalItemsShowDrop();
 if(!target)return;
 $('itemConfirm').disabled=target.source===null;
 $('itemConfirm').textContent=NORMAL_ITEM_LABELS[target.kind]+'を実行';
}
function normalItemsStart(kind){
 if(run.mode!=='normal'||busy||!normalItemState||normalItemState.pendingDrop||normalItemState.target)return;
 if(!normalItemState.hand.includes(kind))return;
 if(kind==='defuse'&&!specials.includes('bomb'))return;
 normalItemState.target={kind,source:null};
 path=[];render();
}
function normalItemsTargetTap(index){
 if(!normalItemsTargeting()||busy)return;
 const target=normalItemState.target;
 if(target.kind==='defuse'){
  if(specials[index]==='bomb')target.source=index;
 }else if(target.kind==='swap'){
  // A second tap can retarget the source while the random-neighbour preview
  // is visible.  The highlighted neighbours are informational only.
  target.source=index;
 }
 render();
}
function normalItemsConsume(kind){
 const index=normalItemState.hand.indexOf(kind);
 if(index<0)return false;
 normalItemState.hand.splice(index,1);
 return true;
}
function normalItemsPrepareItemUndo(kind){
 previous={board:[...board],specials:[...specials],score,energy,fever,rngDeal,rngRescue,moves:run.moves,normalItems:normalItemsState(),itemAction:true,itemKind:kind};
}
function normalItemsConfirm(){
 if(!normalItemsTargeting()||busy)return;
 const target=normalItemState.target;
 if(target.source===null)return;
 const kind=target.kind;
 normalItemsPrepareItemUndo(kind);
 if(kind==='swap'){
  const choices=normalItemsNeighbors8(target.source);
  const selected=choices[Math.floor(normalItemsStep(normalItemState,'swapRng')*choices.length)];
  [board[target.source],board[selected]]=[board[selected],board[target.source]];
  [specials[target.source],specials[selected]]=[specials[selected],specials[target.source]];
  toast(`${Math.floor(target.source/COLS)+1}行${target.source%COLS+1}列を近傍タイルと入れ替えました`);
 }else{
  specials[target.source]=null;
  toast('導火線を切りました');
 }
 normalItemsConsume(kind);
 const repaired=ensureMoves();
 if(repaired)toast('手詰まり救済：つながる2枚を用意しました');
 normalItemState.target=null;
 render();save();
}
function normalItemsCancelTarget(){normalItemState.target=null;render();}
function normalItemsReplace(discard){
 const choice=normalItemsDropChoices().find(candidate=>candidate.discard===discard);
 if(!choice)return;
 normalItemState.hand=choice.after;
 normalItemState.pendingDrop=null;
 $('itemDialog').close();render();save();
}
function normalItemsDiscard(){
 normalItemState.pendingDrop=null;
 $('itemDialog').close();render();save();
}
function normalItemsOnCommit(entered){
 if(run.mode!=='normal'||!normalItemState||!entered)return;
 const kind=normalItemsDraw();
 if(normalItemState.hand.length<2)normalItemState.hand.push(kind);
 else normalItemState.pendingDrop=kind;
}
function normalItemsLogUndo(before,after,itemKind){
 if(typeof playLog==='undefined')return;
 playLog.append([playLog.event('item_undo',{item:itemKind,before,after},after)]);
}
function normalItemsUndo(){
 if(!normalItemsInputAllowed()||run.mode!=='normal'||busy||!previous||!normalItemState)return false;
 const saved=previous.normalItems;
 if(!saved||!saved.hand?.includes('undo')||!normalItemState.hand.includes('undo'))return false;
 const itemAction=Boolean(previous.itemAction);
 const itemKind=previous.itemKind||null;
 const currentSwapRng=normalItemState.swapRng;
 const currentRescueRng=rngRescue;
 const before=observedState();
 const restored=normalItemsClone(saved);
 restored.target=null;restored.pendingDrop=null;
 if(itemAction)restored.swapRng=currentSwapRng;
 const removeKinds=['undo'];
 if(itemAction)removeKinds.push(itemKind);
 for(const kind of removeKinds){const index=restored.hand.indexOf(kind);if(index>=0)restored.hand.splice(index,1);}
 const previousOverdrive=previous.overdriveId,undoneChainSeq=previous.chainSeq,previousMoves=previous.moves;
 ({board,specials,score,energy,fever,rngDeal,rngRescue}=previous);
 normalItemState=restored;
 if(itemAction)rngRescue=currentRescueRng;
 previous=null;path=[];
 if(!itemAction){run.moves=previousMoves;run.actions.pop();}
 if(itemAction){normalItemsLogUndo(before,observedState(),itemKind);}else{logUndo(before,previousOverdrive,undoneChainSeq);}
 render();save();toast('ひとつ前の盤面に戻しました');
 return true;
}
