let firebaseConfig=null;
const el=id=>document.getElementById(id);
function status(message,kind='info'){for(const id of ['cloudStatus','cloudDialogStatus']){const target=el(id);if(target){target.textContent=message;target.dataset.state=kind;}}}
const dialog=document.createElement('dialog');dialog.id='cloudDialog';dialog.innerHTML='<h2>自分の記録を同期</h2><p id="cloudAccount"></p><p class="recordmeta">Firestoreの本番環境モードは最初すべて拒否します。初回は下のルールをコピーし、Firebaseコンソール → Firestore Database → ルールに貼り付けて公開してください。自分のUIDだけ許可します。</p><button id="copyRules">自分専用ルールをコピー</button><p id="cloudDialogStatus" class="syncfeedback" role="status" aria-live="polite">同期状況を確認しています…</p><button id="manualSync">同期する</button><label class="recordmeta"><input type="checkbox" id="playLogAutoSync"> 終了したプレイログを自動同期</label><p id="playLogSyncStatus" class="syncfeedback" role="status" aria-live="polite"></p><button id="logoutCloud" class="secondary">ログアウト</button><button id="closeCloud" class="secondary">閉じる</button><p class="recordmeta">プレイログの同期はオンにした後に開始するランに適用します。進行中の盤面・通常セーブは端末内に残ります。公開ランキングはありません。</p>';document.body.append(dialog);el('closeCloud').onclick=()=>dialog.close();
let auth,db,user,sdk,syncing=false,rerun=false;
const uploaded=new Set();
const PLAY_LOG_PREF='overdrive2248-play-log-autosync-v1:';
let syncingPlayLogs=false, rerunPlayLogs=false;

function logAccount(){
 const uid=user?.uid, projectId=firebaseConfig?.projectId;
 return uid&&projectId?{uid,owner:JSON.stringify([projectId,uid])}:null;
}
function playLogEnabled(owner){
 return localStorage.getItem(PLAY_LOG_PREF+owner)==='on';
}
function playLogStatus(message,kind='info'){
 const target=el('playLogSyncStatus');
 target.textContent=message;target.dataset.state=kind;
}
function refreshPlayLogPreference(){
 const account=logAccount(), checkbox=el('playLogAutoSync');
 checkbox.disabled=!account;
 try{
  checkbox.checked=Boolean(account&&playLogEnabled(account.owner));
  playLogStatus(checkbox.checked?'終了したランを自動同期します':'プレイログの自動同期はオフ');
 }catch{
  checkbox.checked=false;checkbox.disabled=true;
  playLogStatus('このブラウザーでは同期設定を保存できません','error');
 }
}
function reservePlayLog({detail:{id}}){
 try{
  const account=logAccount();
  if(account&&playLogEnabled(account.owner))window.playLogArchive.reserveUpload(id,account.owner);
 }catch{
  playLogStatus('このランを同期キューに保存できませんでした。プレイログの書き出しを利用できます','error');
 }
}
let loadPlayLogTransfer=()=>import('./play-log-transfer.mjs');
async function syncPlayLogs(){
 const account=logAccount(), archive=window.playLogArchive;
 if(!account||!archive)return;
 const {uid,owner}=account;
 const isAllowed=()=>logAccount()?.owner===owner&&(!auth||auth.currentUser?.uid===uid)&&playLogEnabled(owner);
 if(syncingPlayLogs){rerunPlayLogs=true;return;}
 syncingPlayLogs=true;
 try{
  if(!isAllowed())return;
  const {ready,incomplete}=archive.uploadQueue(owner);
  if(!ready.length){
   if(incomplete)playLogStatus(`欠損のあるログ ${incomplete}件が端末内にあります`,'error');
   return;
  }
  if(window.navigator?.onLine===false){
   playLogStatus(`オフライン · プレイログ ${ready.length}件が送信待ち`);
   return;
  }
  playLogStatus(`同期中 · プレイログ ${ready.length}件`,'busy');
  const [{f},{uploadRun}]=await Promise.all([setup(),loadPlayLogTransfer()]);
  let sent=0;
  for(const bundle of ready){
   if(!isAllowed())return;
   await uploadRun({db,f,uid,bundle,isAllowed});
   if(!isAllowed())return;
   archive.releaseUpload(bundle.run.id,owner);
   sent++;
  }
  playLogStatus(`プレイログ ${sent}件を同期しました`+
   (incomplete?` · 欠損のあるログ ${incomplete}件`:''),incomplete?'error':'success');
 }catch(e){
  if(logAccount()?.owner===owner){
   try{if(!playLogEnabled(owner))return;}catch{}
   const details=e?.message?.startsWith('Play log transfer:')
    ? '保存データの整合性を確認できませんでした。' : errorMessage(e);
   playLogStatus('プレイログは送信待ちです。'+details,'error');
  }
 }finally{
  syncingPlayLogs=false;
  if(rerunPlayLogs){rerunPlayLogs=false;syncPlayLogs();}
 }
}
el('playLogAutoSync').onchange=()=>{
 const account=logAccount();
 if(!account)return;
 try{
  if(el('playLogAutoSync').checked)localStorage.setItem(PLAY_LOG_PREF+account.owner,'on');
  else localStorage.removeItem(PLAY_LOG_PREF+account.owner);
 }catch{
  refreshPlayLogPreference();
  playLogStatus('同期設定を保存できませんでした','error');
  return;
 }
 refreshPlayLogPreference();
 syncPlayLogs();
};
refreshPlayLogPreference();
window.addEventListener('play-log-started',reservePlayLog);
window.addEventListener('play-log-ended',()=>syncPlayLogs());
function rulesFor(uid){return `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function owner(userId) {
      return request.auth != null
        && request.auth.uid == ${JSON.stringify(uid)}
        && request.auth.uid == userId;
    }
    match /users/{userId}/records/{recordId} {
      allow read: if owner(userId);
      allow create, update: if owner(userId)
        && request.resource.data.keys().hasOnly(['id','mode','rules','seed','score','elapsed','maxExponent','moves','status','endedAt','startedAt'])
        && request.resource.data.id == recordId
        && request.resource.data.rules in ['overdrive-2', 'overdrive-3', 'overdrive-4']
        && request.resource.data.score is string
        && request.resource.data.score.matches('^[0-9]{1,1000}$')
        && request.resource.data.elapsed is number
        && request.resource.data.elapsed >= 0;
      allow delete: if owner(userId);
    }
    match /users/{userId}/playLogRuns/{runId} {
      allow read: if owner(userId);
      allow create: if owner(userId) && validManifest(request.resource.data);
      function validManifest(data) {
        let fields = ['id','schemaVersion','seed','mode','rules','startedAt','boardRows',
          'boardColumns','firstSeq','lastSeq','eventCount','chunkCount','ended','status'];
        return data.keys().hasAll(fields) && data.keys().hasOnly(fields)
          && data.id == runId && data.schemaVersion == 1
          && data.seed is string && data.seed.size() <= 40
          && data.mode in ['normal','rogue','score60','score600','tile11','tile20','tile50','tile100']
          && data.rules == 'overdrive-4'
          && (data.startedAt == null || (data.startedAt is string && data.startedAt.size() <= 40))
          && data.boardRows == 7 && data.boardColumns == 5
          && data.firstSeq == 1 && data.lastSeq is int && data.eventCount == data.lastSeq
          && data.chunkCount is int && data.chunkCount >= 1 && data.chunkCount <= data.eventCount
          && data.ended == true && data.status == 'complete';
      }
      match /chunks/{chunkId} {
        allow read: if owner(userId);
        allow create: if owner(userId)
          && !exists(/databases/$(database)/documents/users/$(userId)/playLogRuns/$(runId))
          && validChunk(request.resource.data);
        function validChunk(data) {
          let fields = ['id','runId','schemaVersion','firstSeq','lastSeq','eventCount','byteLength','json'];
          return data.keys().hasAll(fields) && data.keys().hasOnly(fields)
            && data.id == chunkId && chunkId.matches('^chunk-[0-9]{8}-[0-9]{8}$')
            && data.runId == runId && data.schemaVersion == 1
            && data.firstSeq is int && data.firstSeq >= 1
            && data.lastSeq is int && data.lastSeq >= data.firstSeq
            && data.eventCount == data.lastSeq - data.firstSeq + 1
            && data.byteLength is int && data.byteLength > 0 && data.byteLength <= 49152
            && data.json is string && data.json.size() > 0 && data.json.size() <= 49152;
        }
      }
    }
  }
}`;}
function errorMessage(e){const code=e?.code||'';if(code.includes('permission-denied'))return '同期にはFirestoreのルール設定が必要です。「同期設定」から専用ルールをコピーしてください';if(code.includes('unauthorized-domain'))return 'Firebase Authenticationの承認済みドメインに、このサイトのドメインを追加してください';if(code.includes('operation-not-allowed')||code.includes('configuration-not-found'))return 'Firebase AuthenticationでGoogleログインを有効にしてください';if(code.includes('popup-blocked'))return 'ポップアップがブロックされました。ブラウザで許可して再試行してください';if(code.includes('popup-closed')||code.includes('cancelled-popup'))return 'ログインをキャンセルしました。記録は端末内に保存されています';return '同期できませんでした。接続とFirestoreの作成・設定を確認してください（'+(code||'通信エラー')+'）';}
async function setup(){if(sdk)return sdk;if(!firebaseConfig)throw new Error('Firebase未設定');sdk=Promise.all([import('https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js'),import('https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js'),import('https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js')]).then(([app,a,f])=>{auth=a.getAuth(app.initializeApp(firebaseConfig));db=f.getFirestore();a.onAuthStateChanged(auth,u=>{user=u;refreshPlayLogPreference();uploaded.clear();el('cloudLogin').textContent=u?'同期設定':'Googleログイン';if(u){el('cloudAccount').textContent=(u.email||'ログイン済み')+'\nUID: '+u.uid;sync();syncPlayLogs();}else status('記録はこの端末に保存 · ログインで端末間同期');});return {a,f};}).catch(e=>{sdk=null;throw e;});return sdk;}
async function sync(){
 if(!user){status('Googleログイン後に同期できます');return;}
 if(syncing){rerun=true;return;}
 syncing=true;const uid=user.uid;const button=el('manualSync');button.disabled=true;button.textContent='同期中…';button.setAttribute('aria-busy','true');
 status('同期中：クラウドの記録を確認しています…','busy');
 const slowTimer=setTimeout(()=>status('接続に時間がかかっています。ネット接続を確認してください。同期処理は継続中です。','busy'),12000);
 try{
  const {f}=await setup();const ref=f.collection(db,'users',uid,'records');
  // Require a server response so an offline cache cannot look like a successful sync.
  const remote=await f.getDocsFromServer(ref);if(user?.uid!==uid)return;
  const incoming=remote.docs.map(d=>d.data());window.recordStore.merge(incoming);
  for(const r of incoming)uploaded.add(r.id);
  let sent=0;const pending=window.recordStore.get().filter(r=>!uploaded.has(r.id));
  for(const r of pending){
   if(user?.uid!==uid)return;
   status(`同期中：記録を送信しています（${sent+1} / ${pending.length}件）…`,'busy');
   await f.setDoc(f.doc(db,'users',uid,'records',r.id),r);uploaded.add(r.id);sent++;
  }
  const total=incoming.length+sent;
  status(`同期完了：クラウド ${total}件 / 今回送信 ${sent}件 · ${new Date().toLocaleTimeString('ja-JP')}`+(total===0?'。まだ競技の記録がありません。スコアタかタイルTAを遊ぶと記録されます。':''),'success');
 }catch(e){status('同期失敗：'+errorMessage(e)+(e?.code?' ['+e.code+']':''),'error');}
 finally{clearTimeout(slowTimer);syncing=false;button.disabled=false;button.textContent='もう一度同期する';button.setAttribute('aria-busy','false');if(rerun){rerun=false;sync();}}
}
el('cloudLogin').onclick=async()=>{try{const {a}=await setup();if(user)dialog.showModal();else await a.signInWithPopup(auth,new a.GoogleAuthProvider());}catch(e){status(errorMessage(e));}};
el('manualSync').onclick=()=>{sync();syncPlayLogs();};el('logoutCloud').onclick=async()=>{const {a}=await setup();await a.signOut(auth);dialog.close();};el('copyRules').onclick=async()=>{if(!user)return;try{await navigator.clipboard.writeText(rulesFor(user.uid));status('自分専用のルールをコピーしました。Firestoreの「ルール」に貼り付けて公開してください');}catch{const pre=document.createElement('textarea');pre.value=rulesFor(user.uid);pre.style.cssText='width:100%;height:200px';dialog.append(pre);pre.select();}};
window.addEventListener('record-added',sync);window.addEventListener('records-imported',sync);window.addEventListener('online',()=>{if(user){sync();syncPlayLogs();}});
async function initializeCloud(readConfig=async()=>{
 const response=await fetch('./firebase-config.json',{cache:'no-store'});
 if(response.status===404)return null;
 if(!response.ok)throw new Error('設定ファイルの読み込みに失敗');
 return response.json();
},startSDK=setup){
 const button=el('cloudLogin');button.disabled=true;
 try{
  const config=await readConfig();
  if(config===null){status('ローカル保存モード · クラウド同期は未設定');button.textContent='クラウド同期 未設定';return;}
  const required=['apiKey','authDomain','projectId','appId'];
  if(!config||typeof config!=='object'||required.some(k=>typeof config[k]!=='string'||!config[k].trim()||config[k].startsWith('YOUR_')))throw new Error('apiKey・authDomain・projectId・appIdを設定してください');
  firebaseConfig=config;
  await startSDK();button.disabled=false;button.textContent=user?'同期設定':'Googleログイン';
 }catch(e){firebaseConfig=null;status('ローカル保存モード · Firebase設定エラー：'+e.message,'error');button.textContent='クラウド同期 設定エラー';}
}
el('cloudLogin').disabled=true;
initializeCloud();
