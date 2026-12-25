'use strict';
const ROGUE_STAGES=10,ROGUE_HANDS=12;
let rewardDismissed=false;
let rewardTarget=null;
function createRogue(seed){let id=0;return {version:1,stage:1,hands:ROGUE_HANDS,progress:'0',phase:'play',deck:[1,1,1,1,1,2,2,2,2,3,3,3].map(exp=>({id:++id,exp,type:'number'})),nextId:id+1,pile:[],bombRate:8,rewardRng:seedHash('reward:'+seed),offers:[],upgrades:[],handBonus:0};}
function validateRogue(r){if(Array.isArray(r?.offers))r.offers=[...new Set(r.offers.map(kind=>kind==="doubleValue"?"double3":kind))];if(r&&r.handBonus===undefined)r.handBonus=0;if(!r||r.version!==1||!Number.isInteger(r.stage)||r.stage<1||r.stage>ROGUE_STAGES||!['play','reward','win','fail'].includes(r.phase)||!Number.isInteger(r.hands)||r.hands<0||r.hands>ROGUE_HANDS+(r.handBonus||0)||!/^\d+$/.test(r.progress)||!Array.isArray(r.deck)||r.deck.length<4||r.deck.length>40||new Set(r.deck.map(c=>c.id)).size!==r.deck.length||r.deck.some(c=>!Number.isInteger(c.id)||!Number.isInteger(c.exp)||c.exp<1||c.exp>256||!['number','rainbow'].includes(c.type))||!r.deck.some(c=>c.type==='number')||!Array.isArray(r.pile)||r.pile.some(id=>!r.deck.some(c=>c.id===id))||r.bombRate<0||r.bombRate>40)throw Error('ローグライトの保存形式が不正');}
function rogueGoal(stage=run.rogue.stage){return 1n<<BigInt(stage+6);}
function rewardRandom(){const r=run.rogue;r.rewardRng=(Math.imul(r.rewardRng,1664525)+1013904223)>>>0;return r.rewardRng/4294967296;}
function rogueShuffle(){const r=run.rogue;r.pile=r.deck.map(c=>c.id);for(let i=r.pile.length-1;i>0;i--){const j=Math.floor(dealRandom()*(i+1));[r.pile[i],r.pile[j]]=[r.pile[j],r.pile[i]];}}
function rogueDraw(){const r=run.rogue;if(!r.pile.length)rogueShuffle();const id=r.pile.pop(),card=r.deck.find(c=>c.id===id),roll=dealRandom();return {value:1n<<BigInt(card.exp),type:card.type==='rainbow'?'rainbow':roll<r.bombRate/100?'bomb':null};}
const rewardTypes={
 double2:{title:'同じ数字を2枚まで2倍',description:'選んだ数字を、デッキから最大2枚だけ倍にします。'},
 double3:{title:'同じ数字を3枚まで2倍',description:'選んだ数字を、デッキから最大3枚だけ倍にします。'},
 defuse:{title:'導火線カット',description:'盤面の爆弾を1個選んで解除します。数字はそのままです。'},
 eraseTile:{title:'任意の1タイル消去',description:'盤面のタイルを1枚選び、手数を消費せずに消去します。'},
 extraHands:{title:'手数＋2',description:'次のステージから、各ステージの手数が2手増えます。重ねて取得できます。'},
 add:{title:'新しい数字を追加',description:'デッキの最大の数字の2倍を、1枚追加します。'},
 rainbow:{title:'虹を1枚追加',description:'ルートの穴を埋める虹を山札に追加します。'},
 remove:{title:'カードを1枚削除',description:'選んだ数字を1枚抜きます。残りのカードの割合が上がります。'},
 double:{title:'1枚を2倍',description:'選んだ数字カード1枚を2倍にします。'},
 half:{title:'1枚を半分',description:'選んだ数字カード1枚を半分にします。'},
 doubleAll:{title:'数字をすべて2倍',description:'デッキの数字をすべて2倍にします。盤面の数字はそのまま。'},
 halfAll:{title:'数字をすべて半分',description:'デッキの数字をすべて半分にします。2は2のままです。'},
 bombDown:{title:'爆弾率 −3ポイント',description:'数字タイルに爆弾が付く確率を下げます。下限0%。'},
 bombUp:{title:'爆弾率 ＋4ポイント',description:'爆弾で盤面を大きく動かす構築に。巻き添え減点には注意。'}
};
const doublingCounts={double:1,double2:2,double3:3};
const rewardRanks=[
 {label:'コモン',weight:65,kinds:['remove','double','half','halfAll','bombUp','defuse']},
 {label:'レア',weight:25,kinds:['add','double2','bombDown','eraseTile']},
 {label:'エピック',weight:10,kinds:['double3','doubleAll','extraHands','rainbow']}
];
function rewardCards(kind){return run.rogue.deck.filter(c=>c.type==='number'&&(kind!=='half'||c.exp>1)&&(!doublingCounts[kind]||c.exp<256));}
function makeRewards(){const r=run.rogue,numbers=r.deck.filter(c=>c.type==='number'),pool=['rainbow','extraHands','eraseTile'];if(specials.includes('bomb'))pool.push('defuse');if(rewardCards('double').length)pool.push('double2','double3');if(r.deck.length>=40)pool.splice(pool.indexOf('rainbow'),1);if(r.deck.length<40&&Math.max(...numbers.map(c=>c.exp))<256)pool.push('add');if(r.deck.length>4&&numbers.length>1)pool.push('remove');if(rewardCards('double').length)pool.push('double');if(rewardCards('half').length)pool.push('half');if(numbers.every(c=>c.exp<256))pool.push('doubleAll');if(numbers.some(c=>c.exp>1))pool.push('halfAll');if(r.bombRate>0)pool.push('bombDown');if(r.bombRate<40)pool.push('bombUp');const offers=[];
 while(offers.length<3&&pool.length){
  const available=rewardRanks.map(rank=>({...rank,choices:rank.kinds.filter(kind=>pool.includes(kind))})).filter(rank=>rank.choices.length);
  let roll=rewardRandom()*available.reduce((total,rank)=>total+rank.weight,0);
  const rank=available.find(entry=>(roll-=entry.weight)<0);
  const kind=rank.choices[Math.floor(rewardRandom()*rank.choices.length)];
  offers.push(kind);
  pool.splice(pool.indexOf(kind),1);
 }
 return offers;
}
function rogueAfterMove(gain){const r=run.rogue;if(r.phase!=='play')return;r.hands--;r.progress=String(BigInt(r.progress)+gain<0n?0n:BigInt(r.progress)+gain);if(BigInt(r.progress)>=rogueGoal()){if(r.stage===ROGUE_STAGES)r.phase='win';else{r.phase='reward';r.offers=makeRewards();rewardDismissed=false;}}else if(r.hands<=0)r.phase='fail';}
function rewardDescription(kind){const r=run.rogue;if(kind==='add')return formatTile(1n<<BigInt(Math.max(...r.deck.filter(c=>c.type==='number').map(c=>c.exp))+1))+'を1枚追加。'+rewardTypes[kind].description;if(kind==='bombDown')return `爆弾率 ${r.bombRate}% → ${Math.max(0,r.bombRate-3)}%。数字の出現割合は変わりません。`;if(kind==='bombUp')return `爆弾率 ${r.bombRate}% → ${Math.min(40,r.bombRate+4)}%。`+rewardTypes[kind].description;return rewardTypes[kind].description;}
function rewardTargetIndex(value){if(value===null||value===undefined||value==='')return -1;const i=Number(value);return Number.isInteger(i)&&i>=0&&i<N?i:-1;}
function chooseReward(kind,cardId){const r=run.rogue;if(busy||run.status!=='playing'||r?.phase!=='reward'||!r.offers.includes(kind))return false;let detail=rewardTypes[kind].title;const card=r.deck.find(c=>c.id===Number(cardId));
 if(deckTargetKinds.has(kind)&&!rewardCards(kind).some(c=>c.id===card?.id))return false;
 const boardOnly=kind==='defuse'||kind==='eraseTile';
 const index=boardOnly?rewardTargetIndex(cardId):null;
 if(boardOnly&&(index<0||(kind==='defuse'&&specials[index]!=='bomb')))return false;
 const observation=observeReward(kind,card,index,rewardTarget);
 let fall=observedFall(null),rescue=null;
 if(kind==='defuse'){
  specials[index]=null;
  detail=`導火線カット：${Math.floor(index/5)+1}行${index%5+1}列`;
 }
 if(kind==='eraseTile'){
  const beforeLabel=specials[index]==='rainbow'?'虹':formatTile(board[index]);
  const plan=planFall(board,[],undefined,rand,specials,new Set([index]));
  fall=observedFall(plan);
  board=plan.board;specials=plan.specials;rescue=ensureMoves();
  detail=`${beforeLabel}を消去：${Math.floor(index/5)+1}行${index%5+1}列`;
 }
 if(kind==='extraHands')r.handBonus=(r.handBonus||0)+2;
 if(kind==='double2'||kind==='double3'){
  const exp=card.exp;
  const targets=r.deck.filter(c=>c.type==='number'&&c.exp===exp).slice(0,doublingCounts[kind]);
  targets.forEach(c=>c.exp++);
  detail=`${formatTile(1n<<BigInt(exp))}を${targets.length}枚2倍`;
 }
 if(kind==='add'){const exp=Math.max(...r.deck.filter(c=>c.type==='number').map(c=>c.exp))+1;r.deck.push({id:r.nextId++,exp,type:'number'});detail=formatTile(1n<<BigInt(exp))+'を追加';}
 if(kind==='rainbow')r.deck.push({id:r.nextId++,exp:1,type:'rainbow'});
 if(kind==='remove'){detail=formatTile(1n<<BigInt(card.exp))+'を1枚削除';r.deck=r.deck.filter(c=>c.id!==card.id);}
 if(kind==='double'||kind==='half'){const before=card.exp;card.exp+=kind==='double'?1:-1;detail=`${formatTile(1n<<BigInt(before))} → ${formatTile(1n<<BigInt(card.exp))}（1枚）`;}
 if(kind==='doubleAll'||kind==='halfAll')r.deck.forEach(c=>{if(c.type==='number')c.exp=Math.max(1,c.exp+(kind==='doubleAll'?1:-1));});
 if(kind==='bombDown')r.bombRate=Math.max(0,r.bombRate-3);
 if(kind==='bombUp')r.bombRate=Math.min(40,r.bombRate+4);
 const applied=observedState();
 r.upgrades.push({stage:r.stage+1,detail});r.stage++;r.hands=ROGUE_HANDS+(r.handBonus||0);r.progress='0';r.phase='play';r.offers=[];r.pile=[];logReward(observation,applied,fall,rescue);rewardDismissed=false;endRewardTarget();previous=null;$('rewardDialog').close();render();updateRunUI();save();banner('LEVEL UP!',detail);return true;
}
const deckTargetKinds=new Set(['remove','double','half','double2','double3']);
const boardTargetKinds=new Set([...deckTargetKinds,'defuse','eraseTile']);

function rewardTargetExp(index){
 return specials[index]==='rainbow'?null:exponent(board[index]);
}
function rewardBoardEligible(kind,index){
 if(!Number.isInteger(index)||index<0||index>=N)return false;
 if(kind==='eraseTile')return true;
 if(kind==='defuse')return specials[index]==='bomb';
 return rewardCards(kind).some(card=>card.exp===rewardTargetExp(index));
}
function rewardTargetClass(index){
 if(!rewardTarget)return '';
 const {kind,selectedIndex}=rewardTarget;
 if(selectedIndex!==null&&(index===selectedIndex||
  ((kind==='double2'||kind==='double3')&&rewardTargetExp(index)===rewardTargetExp(selectedIndex)))){
  return ' reward-target-selected';
 }
 return rewardBoardEligible(kind,index)?' reward-target':'';
}
function updateRewardTargetUI(){
 const {kind,selectedIndex,cardId}=rewardTarget;
 const card=deckTargetKinds.has(kind)?run.rogue.deck.find(card=>card.id===cardId):null;
 const count=card?Math.min(doublingCounts[kind]||1,rewardCards(kind).filter(c=>c.exp===card.exp).length):1;
 $('rewardTargetConfirm').disabled=selectedIndex===null&&cardId===null;
 if(card){
  $('rewardTargetStatus').textContent=`${formatTile(1n<<BigInt(card.exp))}を選択中（デッキの${count}枚に適用）`;
 }else if(selectedIndex!==null){
  const type=specials[selectedIndex];
  const label=type==='rainbow'?'虹':formatTile(board[selectedIndex])+(type==='bomb'?' 爆弾':'');
  $('rewardTargetStatus').textContent=`${Math.floor(selectedIndex/COLS)+1}行${selectedIndex%COLS+1}列の${label}を選択中`;
 }else{
  $('rewardTargetStatus').textContent=$('rewardTargetAbsent').hidden?'光っているタイルをタップして選択':'光っているタイルか、下の数字を選択';
 }
 for(const button of $('rewardTargetAbsentValues').children){
  button.setAttribute('aria-pressed',selectedIndex===null&&Number(button.dataset.cardId)===cardId);
 }
}
function showAbsentRewardTargets(kind){
 const options=$('rewardTargetAbsentValues');
 options.replaceChildren();
 if(deckTargetKinds.has(kind)){
  const visible=new Set(board.map((_,index)=>rewardTargetExp(index)));
  const groups=new Map();
  for(const card of rewardCards(kind)){
   if(!visible.has(card.exp)&&!groups.has(card.exp))groups.set(card.exp,card.id);
  }
  for(const [exp,id] of [...groups].sort((a,b)=>a[0]-b[0])){
   const button=document.createElement('button');
   button.textContent=formatTile(1n<<BigInt(exp));
   button.dataset.cardId=id;
   button.onclick=()=>{
    rewardTarget.cardId=id;
    rewardTarget.selectedIndex=null;
    updateRewardTargetUI();
    render();
   };
   options.append(button);
  }
 }
 $('rewardTargetAbsent').hidden=!options.children.length;
}
function beginRewardTarget(kind){
 rewardTarget={kind,cardId:null,selectedIndex:null,selectionId:logRewardSelection(kind)};
 save();
 rewardDismissed=true;
 $('rewardDialog').close();
 $('rewardTargetPanel').hidden=false;
 $('rewardTargetHeading').textContent=rewardTypes[kind].title;
 showAbsentRewardTargets(kind);
 updateRewardTargetUI();
 updateRogueUI();
 render();
 const first=board.findIndex((_,index)=>rewardBoardEligible(kind,index));
 const focus=first>=0?$('grid').children[first]:$('rewardTargetAbsentValues').children[0];
 (focus||$('rewardTargetCancel')).focus();
}
function rewardTargetTap(index){
 if(!rewardTarget||!rewardBoardEligible(rewardTarget.kind,index))return;
 rewardTarget.selectedIndex=index;
 if(deckTargetKinds.has(rewardTarget.kind)){
  const exp=rewardTargetExp(index);
  rewardTarget.cardId=rewardCards(rewardTarget.kind).find(card=>card.exp===exp).id;
 }
 updateRewardTargetUI();
 render();
 $('grid').children[index].focus({preventScroll:true});
}
function endRewardTarget(){
 if(!rewardTarget)return;
 rewardTarget=null;
 rewardDismissed=false;
 $('rewardTargetPanel').hidden=true;
}
function showRewards(){
 const r=run.rogue;
 if(r.phase!=='reward'||run.status!=='playing'||rewardTarget)return;
 rewardDismissed=false;
 $('rewardHeading').textContent='STAGE '+r.stage+' CLEAR!';
 $('rewardIntro').textContent=`レベル${r.stage+1}へ。3つから1つ選んで次へ。次のノルマは${formatScore(rogueGoal(r.stage+1))}点 / ${ROGUE_HANDS+(r.handBonus||0)}手。`;
 $('rewardChoices').replaceChildren();
 for(const kind of r.offers){
  const card=document.createElement('section');
  card.className='rewardcard';
  const title=document.createElement('h3');
  title.textContent=rewardRanks.find(rank=>rank.kinds.includes(kind)).label+' · '+rewardTypes[kind].title;
  const desc=document.createElement('p');
  desc.textContent=rewardDescription(kind);
  const button=document.createElement('button');
  button.textContent='この報酬を選ぶ';
  button.onclick=()=>boardTargetKinds.has(kind)?beginRewardTarget(kind):chooseReward(kind);
  card.append(title,desc,button);
  $('rewardChoices').append(card);
 }
 if(!$('rewardDialog').open)$('rewardDialog').showModal();
 if(run.playLogShownStage!==r.stage){
  run.playLogShownStage=r.stage;
  const state=observedState();
  playLog.append([playLog.event('reward_offered',{
   offerId:'stage-'+r.stage, offers:[...r.offers], remainingHands:r.hands, maxExponent:state.maxExponent
  },state)]);
  save();
 }
}
function showDeck(){const r=run.rogue;$('deckStats').textContent=`${r.deck.length}枚 / 数字に爆弾 ${r.bombRate}% / 虹 ${r.deck.filter(c=>c.type==='rainbow').length}枚`;$('deckCards').replaceChildren();const groups=new Map();for(const c of r.deck){const key=c.type==='rainbow'?'rainbow':c.exp;groups.set(key,(groups.get(key)||0)+1);}for(const [key,count]of groups){const chip=document.createElement('span');chip.className='deckchip'+(key==='rainbow'?' rainbowchip':'');chip.textContent=key==='rainbow'?'✦ 虹':formatTile(1n<<BigInt(key));const small=document.createElement('small');small.textContent=` ×${count} / ${(100*count/r.deck.length).toFixed(1)}%`;chip.append(small);$('deckCards').append(chip);}$('deckPile').textContent=`今の山札は残り${r.pile.length}枚。順番は非公開です。ステージクリア報酬を選ぶと、新しいデッキを混ぜ直します。`;$('upgradeLog').replaceChildren();for(const u of r.upgrades){const line=document.createElement('p');line.textContent=`Lv.${u.stage}：${u.detail}`;$('upgradeLog').append(line);}if(!$('deckDialog').open)$('deckDialog').showModal();}
function updateRogueUI(){const active=run.mode==='rogue';$('rogueHUD').hidden=!active;if(!active)return;const r=run.rogue;$('rogueStage').textContent=`STAGE ${r.stage} / ${ROGUE_STAGES}`;$('rogueProgress').textContent=`${formatScore(r.progress)} / ${formatScore(rogueGoal())} 点`;$('rogueMoves').textContent=`残り ${r.hands} 手`;$('rogueBar').style.width=Number(BigInt(r.progress)*100n/rogueGoal()>100n?100n:BigInt(r.progress)*100n/rogueGoal())+'%';$('rogueDeckSummary').textContent=`デッキ ${r.deck.length}枚 · 虹 ${r.deck.filter(c=>c.type==='rainbow').length}枚 · 爆弾率 ${r.bombRate}%`;$('clock').textContent=r.phase==='reward'?'報酬選択':r.phase==='win'?'踏破！':r.phase==='fail'?'終了':`${ROGUE_HANDS+(r.handBonus||0)}手勝負`;$('runState').textContent='ローグライト / 時間制限なし';$('rewardResume').hidden=r.phase!=='reward'||Boolean(rewardTarget);}
function rogueSettle(){if(run.status!=='playing')return;const r=run.rogue;if(r.phase==='win'||r.phase==='fail'){finishRun(r.phase==='win'?'complete':'abandoned',elapsed());return;}if(r.phase==='reward'&&!rewardDismissed&&!document.querySelector('dialog[open]'))showRewards();}
$('rewardTargetConfirm').onclick=()=>{
 if(!rewardTarget)return;
 const {kind,selectedIndex,cardId}=rewardTarget;
 const target=deckTargetKinds.has(kind)?cardId:selectedIndex;
 if(target!==null)chooseReward(kind,target);
};
$('rewardTargetCancel').onclick=()=>{
 if(rewardTarget){
  const {kind,selectionId}=rewardTarget;
  const state=observedState();
  playLog.append([playLog.event('reward_selection_cancelled',{kind,selectionId},state)]);
  save();
 }
 endRewardTarget();
 render();
 updateRogueUI();
 showRewards();
};
$('deckButton').onclick=showDeck;$('rewardDeck').onclick=showDeck;$('closeDeck').onclick=()=>$('deckDialog').close();$('rewardLater').onclick=()=>{rewardDismissed=true;$('rewardDialog').close();};$('rewardDialog').addEventListener('cancel',()=>{rewardDismissed=true;});$('rewardResume').onclick=showRewards;
$('resumeRogue').onclick=()=>{if(busy||!rogueSave||rogueSave.run.status!=='playing')return;if(run.mode==='normal')normalSave=snapshot();else if(run.mode!=='rogue'&&run.status==='playing')finishRun('abandoned',elapsed(),false);applySnapshot(rogueSave);rewardDismissed=false;$('setupDialog').close();render();updateRunUI();save();settleRun();};
load();
telemetry.start();
